import plugin from "@opencode/plugin"
import * as ui from "@opencode/ui"
import { safeStoredEndpoint, validateEndpoint } from "./endpoint"
import { createSessionGuard, sameDocument, sameSession, type SessionDetail, type SessionSummary } from "./session-state"

const RPC_ID = "plannotator-remote-sidebar"

interface ListSessionsResponse {
  sessions?: SessionSummary[]
}

interface GetSessionResponse {
  session?: SessionDetail | null
}

interface DecisionResponse {
  ok?: boolean
  status?: number
  message?: string
}

interface PanelState {
  loading: boolean
  submitting: boolean
  sessions: SessionSummary[]
  active: SessionDetail | null
  selectedId: string
  statusText: string
  statusKind: "neutral" | "success" | "danger"
  showExternal: boolean
}

const INITIAL_STATE: PanelState = {
  loading: false,
  submitting: false,
  sessions: [],
  active: null,
  selectedId: "",
  statusText: "",
  statusKind: "neutral",
  showExternal: false,
}

function readState(raw: unknown): PanelState {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return INITIAL_STATE
  const obj = raw as Partial<PanelState>
  return {
    loading: obj.loading === true,
    submitting: obj.submitting === true,
    sessions: Array.isArray(obj.sessions) ? obj.sessions : [],
    active: obj.active && typeof obj.active === "object" ? obj.active : null,
    selectedId: typeof obj.selectedId === "string" ? obj.selectedId : "",
    statusText: typeof obj.statusText === "string" ? obj.statusText : "",
    statusKind:
      obj.statusKind === "danger" || obj.statusKind === "success" ? obj.statusKind : "neutral",
    showExternal: obj.showExternal === true,
  }
}

function unwrapRpcOutput<T>(raw: unknown): T | null {
  if (!raw || typeof raw !== "object") return null
  const obj = raw as Record<string, unknown>
  if ("output" in obj && obj.output && typeof obj.output === "object") {
    return obj.output as T
  }
  return raw as T
}

function rpcErrorText(status: number, error?: string): string {
  if (status === 404 || status === 501) {
    return "Plannotator RPC bridge is not active on this server. Restart OpenCode server to load the plugin."
  }
  if (status === 401 || status === 403) {
    return "Server RPC permission is required. Approve server-rpc for Plannotator Remote Sidebar in Settings."
  }
  if (error && error.trim()) return error.trim()
  return "Could not reach the OpenCode server RPC bridge."
}

export default plugin.defineWindow((ctx) => {
  const server = ctx.GetService("Server")
  const servers = ctx.GetService("Servers")
  const sessionsService = ctx.GetService("Sessions")
  const composer = ctx.GetService("Composer")
  const store = ctx.GetService("Store")
  const system = ctx.GetService("System")

  const endpoint = store.Value<unknown>("plannotator-https-url", "")
  const stateStore = store.Memory<unknown>("plannotator-rpc-state", INITIAL_STATE)
  const urlEditor = ctx.CreateEditor(safeStoredEndpoint(endpoint.Get()))
  const feedbackEditor = ctx.CreateEditor("")

  const patchState = (patch: Partial<PanelState>) => {
    const prev = readState(stateStore.Get())
    stateStore.Set({ ...prev, ...patch })
  }

  const guard = createSessionGuard(() => feedbackEditor.SetText(""))
  let disconnectedServer: string | null = null
  const context = () => {
    const key = servers.Current()
    const routed = sessionsService.Routed()
    if (!key || key === disconnectedServer || !server.IsLive() ||
        (routed && routed.serverId !== key) ||
        !servers.List().some((item) => item.key === key && item.state === "ready")) return null
    const directory = routed?.directory || composer.Directory()
    return {
      scope: JSON.stringify([key, directory, routed?.projectId]),
      options: { server: key, directory: directory || undefined },
    }
  }
  const currentRequest = (ticket: number) => guard.current(ticket, context()?.scope ?? null)
  const reset = (statusText: string, statusKind: PanelState["statusKind"] = "neutral") => {
    feedbackEditor.SetText("")
    patchState({ ...INITIAL_STATE, showExternal: readState(stateStore.Get()).showExternal, statusText, statusKind })
  }

  const loadSession = async (requested?: SessionSummary) => {
    const source = context()
    const current = readState(stateStore.Get())
    if (!source || !guard.current(guard.revision(), source.scope) || current.loading || current.submitting) return
    const ticket = guard.begin()
    const switching = requested && (!current.active || !sameSession(requested, current.active))
    if (switching) feedbackEditor.SetText("")
    patchState({
      loading: true,
      active: switching ? null : current.active,
      selectedId: requested?.reviewId ?? current.selectedId,
      statusText: "",
      statusKind: "neutral",
    })

    try {
      let sessions = current.sessions
      if (!requested) {
        const listRes = await server.RpcAsync<ListSessionsResponse>(RPC_ID, "listSessions", {}, source.options)
        if (!currentRequest(ticket)) return
        if (!listRes.ok) {
          reset(rpcErrorText(listRes.status, listRes.error), "danger")
          return
        }
        const listBody = unwrapRpcOutput<ListSessionsResponse>(listRes.json)
        sessions = Array.isArray(listBody?.sessions) ? listBody.sessions : []
      }

      if (sessions.length === 0) {
        reset("No active Plannotator session found on this server.")
        return
      }

      const target = requested ?? sessions.find((s) => current.active && sameSession(s, current.active)) ?? sessions[0]
      const targetId = target.reviewId

      const detailRes = await server.RpcAsync<GetSessionResponse>(RPC_ID, "getSession", {
        reviewId: targetId,
      }, source.options)
      if (!currentRequest(ticket)) return

      if (!detailRes.ok) {
        feedbackEditor.SetText("")
        patchState({
          loading: false,
          sessions,
          active: null,
          selectedId: "",
          statusText: rpcErrorText(detailRes.status, detailRes.error),
          statusKind: "danger",
        })
        return
      }

      const detailBody = unwrapRpcOutput<GetSessionResponse>(detailRes.json)
      const active = detailBody?.session && sameSession(target, detailBody.session) ? detailBody.session : null
      guard.select(current.active, active)
      patchState({
        loading: false,
        sessions,
        active,
        selectedId: active ? active.reviewId : "",
        statusText: active ? "" : "Selected Plannotator session ended. Click Refresh to check again.",
        statusKind: "neutral",
      })
    } catch {
      if (currentRequest(ticket)) reset("Failed to load Plannotator session over Server RPC.", "danger")
    }
  }

  const submitDecision = async (action: "approve" | "deny" | "feedback" | "done", rendered: number) => {
    const source = context()
    const state = readState(stateStore.Get())
    const active = state.active
    if (!source || !guard.current(rendered, source.scope) || !active ||
        state.selectedId !== active.reviewId || state.loading || state.submitting) return
    const feedback = feedbackEditor.Text().trim()
    if (action === "deny" && !feedback) {
      patchState({
        statusText: "Add feedback before requesting changes.",
        statusKind: "danger",
      })
      return
    }

    const ticket = guard.begin()
    patchState({ submitting: true, statusText: "", statusKind: "neutral" })
    try {
      const check = await server.RpcAsync<GetSessionResponse>(RPC_ID, "getSession", {
        reviewId: active.reviewId,
      }, source.options)
      if (!currentRequest(ticket)) return
      if (!check.ok || !sameDocument(active, unwrapRpcOutput<GetSessionResponse>(check.json)?.session ?? null)) {
        reset(check.ok ? "This review changed or ended. Refresh before submitting." : rpcErrorText(check.status, check.error), "danger")
        return
      }
      const res = await server.RpcAsync<DecisionResponse>(RPC_ID, "submitDecision", {
        port: active.port,
        reviewId: active.reviewId,
        action,
        feedback,
      }, source.options)
      if (!currentRequest(ticket)) return
      if (!res.ok) {
        reset(rpcErrorText(res.status, res.error), "danger")
        return
      }
      const body = unwrapRpcOutput<DecisionResponse>(res.json)
      if (!body?.ok) {
        reset(body?.message || "Plannotator rejected the decision.", "danger")
        return
      }
      feedbackEditor.SetText("")
      patchState({
        submitting: false,
        statusText: body.message || "Submitted to Plannotator.",
        statusKind: "success",
      })
      void loadSession()
    } catch {
      if (currentRequest(ticket)) reset("Failed to submit decision to Plannotator.", "danger")
    }
  }

  const syncContext = () => {
    const source = context()
    if (!guard.sync(source?.scope ?? null)) return
    reset(source ? "" : "Connect to an OpenCode server to review sessions.")
    if (source) void loadSession()
  }
  server.Connected.Connect((connected) => {
    disconnectedServer = connected ? null : servers.Current()
    syncContext()
  })
  servers.Changed.Connect(syncContext)
  sessionsService.RoutedChanged.Connect(syncContext)
  ctx.GetService("Tabs").Changed.Connect(syncContext)
  reset("Connect to an OpenCode server to review sessions.")
  syncContext()

  ctx.AddPanel({
    id: "plannotator",
    title: "Plannotator",
    description: "Review active Plannotator sessions directly in OpenCode",
    icon: "external-link",
    width: 380,
    mobile: { title: "Plannotator", order: 30, kind: "drawer", icon: "external-link" },
    render: (view) => {
      const rendered = guard.revision()
      const ready = currentRequest(rendered)
      const stored = readState(stateStore.Get())
      const state = ready ? stored : { ...INITIAL_STATE, showExternal: stored.showExternal, statusText: "Connect to an OpenCode server to review sessions." }
      const feedbackValue = feedbackEditor.Text().trim()
      const urlValue = urlEditor.Text()
      const urlCheck = validateEndpoint(urlValue)

      const openExternal = () => {
        const checked = validateEndpoint(urlEditor.Text())
        if (!checked.ok) return
        endpoint.Set(checked.url)
        system.OpenExternal(checked.url)
      }

      const statusColor =
        state.statusKind === "danger"
          ? "status-danger"
          : state.statusKind === "success"
            ? "status-success"
            : "text-weak"

      const key = `${stateStore.Version()}:${feedbackEditor.Version()}:${urlEditor.Version()}:${endpoint.Version()}:${ready}:${rendered}`

      return view.Memo("plannotator-instant-panel", key, () => {
        const sections: UiNode[] = []

        sections.push(
          ui.row({ gap: 8, align: "center", minW: 0 }, [
            ui.col({ gap: 2, grow: 1, minW: 0 }, [
              ui.text("Plannotator", { size: 17, weight: "bold", color: "text-strong" }),
              ui.text("Instant review · via OpenCode server", { size: 11, color: "text-weak" }),
            ]),
            ui.button({
              text: state.loading ? "Loading…" : "Refresh",
              variant: "outline",
              size: "small",
              disabled: !ready || state.loading || state.submitting,
              loading: state.loading,
              onPress: () => {
                if (currentRequest(rendered)) void loadSession()
              },
            }),
          ]),
        )

        if (state.statusText) {
          sections.push(
            ui.col({ pad: 10, fill: "surface-1", border: "border-weak", radius: 8 }, [
              ui.text(state.statusText, { size: 11, color: statusColor, wrap: true }),
            ]),
          )
        }

        if (state.sessions.length > 1) {
          sections.push(
            ui.col({ gap: 6, minW: 0 }, [
              ui.text(`Active sessions (${state.sessions.length})`, {
                size: 11,
                weight: "semibold",
                color: "text-strong",
              }),
              ...state.sessions.map((item) =>
                ui.button({
                  w: "full",
                  text: `${item.label}${item.project ? ` · ${item.project}` : ""}`,
                  variant: state.active && sameSession(item, state.active) ? "primary" : "outline",
                  size: "small",
                  disabled: state.loading || state.submitting,
                  onPress: () => {
                    if (currentRequest(rendered)) void loadSession(item)
                  },
                }),
              ),
            ]),
          )
        }

        if (state.active) {
          const active = state.active
          const isPlan = active.mode === "plan"

          sections.push(
            ui.col({ gap: 4, pad: 10, fill: "surface-1", border: "border-weak", radius: 8 }, [
              ui.text(active.label, { size: 13, weight: "semibold", color: "text-strong", wrap: true }),
              ui.text(
                [active.project, active.mode, active.reviewId].filter(Boolean).join(" · "),
                { size: 11, color: "text-weak", wrap: true },
              ),
            ]),
          )

          sections.push(
            ui.col(
              {
                pad: 12,
                fill: "surface-1",
                border: "border-weak",
                radius: 8,
                minW: 0,
              },
              [
                ui.markdown({
                  source: active.markdown || "_Empty document._",
                  size: "small",
                  selectable: true,
                }),
              ],
            ),
          )

          sections.push(
            ui.col({ gap: 8, minW: 0 }, [
              ui.text("Feedback / Notes", { size: 11, weight: "semibold", color: "text-strong" }),
              ui.field({
                editor: feedbackEditor,
                readOnly: state.submitting || state.loading,
                label: "Review feedback",
                placeholder: isPlan
                  ? "Optional approval note, or required changes..."
                  : "Add feedback for Plannotator...",
                size: "normal",
                dir: "ltr",
              }),
              isPlan
                ? ui.row({ gap: 8 }, [
                    ui.button({
                      text: state.submitting ? "Sending…" : "Approve",
                      variant: "primary",
                      disabled: state.submitting || state.loading,
                      loading: state.submitting,
                      onPress: () => {
                        void submitDecision("approve", rendered)
                      },
                    }),
                    ui.button({
                      text: "Request changes",
                      variant: "outline",
                      disabled: state.submitting || state.loading || !feedbackValue,
                      onPress: () => {
                        void submitDecision("deny", rendered)
                      },
                    }),
                  ])
                : ui.row({ gap: 8 }, [
                    ui.button({
                      text: state.submitting ? "Sending…" : "Send feedback",
                      variant: "primary",
                      disabled: state.submitting || state.loading,
                      loading: state.submitting,
                      onPress: () => {
                        void submitDecision("feedback", rendered)
                      },
                    }),
                    ui.button({
                      text: "Done",
                      variant: "outline",
                      disabled: state.submitting || state.loading,
                      onPress: () => {
                        void submitDecision("done", rendered)
                      },
                    }),
                  ]),
            ]),
          )
        } else if (!state.loading && !state.statusText) {
          sections.push(
            ui.col({ gap: 6, pad: 12, fill: "surface-1", border: "border-weak", radius: 8 }, [
              ui.text("Waiting for Plannotator", { size: 13, weight: "semibold", color: "text-strong" }),
              ui.text(
                "Start a Plannotator plan or annotation in your session, then click Refresh. No extra tunnel or URL copy is needed.",
                { size: 11, color: "text-weak", wrap: true },
              ),
            ]),
          )
        }

        sections.push(
          ui.col({ gap: 8, pt: 4, minW: 0 }, [
            ui.button({
              text: state.showExternal ? "Hide external HTTPS URL" : "External HTTPS URL (optional)",
              variant: "ghost",
              size: "small",
              onPress: () => {
                patchState({ showExternal: !state.showExternal })
              },
            }),
            ...(state.showExternal
              ? [
                  ui.field({
                    editor: urlEditor,
                    label: "Plannotator HTTPS URL",
                    placeholder: "https://plan.example.com",
                    size: "normal",
                    dir: "ltr",
                    invalid: urlValue.length > 0 && !urlCheck.ok,
                    onSubmit: openExternal,
                  }),
                  !urlCheck.ok
                    ? ui.text(urlValue ? urlCheck.message : "Optional: open a custom HTTPS proxy URL in your browser.", {
                        size: 11,
                        color: urlValue ? "status-danger" : "text-weak",
                        wrap: true,
                      })
                    : ui.button({
                        text: "Open in browser",
                        variant: "outline",
                        onPress: openExternal,
                      }),
                ]
              : []),
          ]),
        )

        return ui.col({ h: "full", fill: "bg-base", minW: 0 }, [
          ui.col({ grow: 1, scrollY: true, gap: 12, pad: 16, minW: 0 }, sections),
        ])
      })
    },
  })
})
