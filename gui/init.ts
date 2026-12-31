import plugin from "@opencode/plugin"
import * as ui from "@opencode/ui"
import { safeStoredEndpoint, validateEndpoint } from "./endpoint"
import { createSessionGuard, isPlan, sameDocument, sameSession, verifiedDetail, type SessionDetail, type SessionSummary } from "./session-state"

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
  outcome: "approved" | "denied" | "unknown" | null
  statusText: string
  statusKind: "neutral" | "danger"
  showExternal: boolean
}

const INITIAL_STATE: PanelState = {
  loading: false,
  submitting: false,
  sessions: [],
  active: null,
  outcome: null,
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
    outcome: obj.outcome === "approved" || obj.outcome === "denied" || obj.outcome === "unknown" ? obj.outcome : null,
    statusText: typeof obj.statusText === "string" ? obj.statusText : "",
    statusKind: obj.statusKind === "danger" ? "danger" : "neutral",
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

const UNSUPPORTED = "Only compatible plans appear here. Open other reviews in the original Plannotator."
const ENDED = "This plan changed or ended. Refresh to check again."
const NO_PLANS = "No compatible plans found in this project. Open other reviews in the original Plannotator."
const NOTES_BLOCKED = "Approval notes aren’t supported for this plan. Clear feedback to approve, or request changes."

function rpcErrorText(status: number, error?: string): string {
  if (status === 404 || status === 501) {
    return "Plannotator RPC bridge is not active on this server. Restart OpenCode server to load the plugin."
  }
  if (status === 401 || status === 403) {
    return "Server RPC permission is required. Approve server-rpc for Plannotator Remote Sidebar in Settings."
  }
  if (status === 408 || status === 504 || /time.?out|timed out/i.test(error ?? "")) {
    return "The server timed out. Refresh to try again."
  }
  return "Could not reach the OpenCode server RPC bridge. Refresh to try again."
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
  let decidedId: string | null = null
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
  const suspend = (statusText: string, sessions: SessionSummary[] = [], statusKind: PanelState["statusKind"] = "danger") => {
    guard.begin()
    const held = guard.owner() && feedbackEditor.Text()
    patchState({
      loading: false, submitting: false, active: null, sessions, statusKind,
      statusText: held ? `${statusText} Draft kept in memory for this plan only. Selecting another plan clears it.` : statusText,
    })
  }

  const loadSession = async (requested?: SessionSummary) => {
    const source = context()
    const current = readState(stateStore.Get())
    if (!source || !guard.current(guard.revision(), source.scope) || current.loading || current.submitting) return
    const owner = guard.owner()
    if (requested && owner && !sameSession(requested, owner)) guard.select(null)
    const ticket = guard.begin()
    patchState({
      loading: true,
      active: null,
      outcome: requested && !guard.owner() ? null : current.outcome,
      statusText: "",
      statusKind: "neutral",
    })

    try {
      let sessions = current.sessions
      if (!requested) {
        const listRes = await server.RpcAsync<ListSessionsResponse>(RPC_ID, "listSessions", {}, source.options)
        if (!currentRequest(ticket)) return
        if (!listRes.ok) {
          return suspend(rpcErrorText(listRes.status, listRes.error))
        }
        const listBody = unwrapRpcOutput<ListSessionsResponse>(listRes.json)
        if (!Array.isArray(listBody?.sessions)) return suspend(UNSUPPORTED)
        // The registry can still list a plan immediately after acknowledgement.
        sessions = listBody.sessions.filter(isPlan).filter(item => item.reviewId !== decidedId)
      }

      if (sessions.length === 0) {
        return suspend(NO_PLANS, [], "neutral")
      }

      const matching = owner && sessions.find((s) => sameSession(s, owner))
      if (!requested && current.outcome && !matching) {
        return suspend("Select a plan to continue.", sessions, "neutral")
      }
      if (!requested && owner && !matching && feedbackEditor.Text()) return suspend(ENDED, sessions)
      const target = requested ?? matching ?? sessions[0]
      const targetId = target.reviewId

      const detailRes = await server.RpcAsync<GetSessionResponse>(RPC_ID, "getSession", {
        reviewId: targetId,
      }, source.options)
      if (!currentRequest(ticket)) return

      if (!detailRes.ok) {
        return suspend(rpcErrorText(detailRes.status, detailRes.error))
      }

      const detailBody = unwrapRpcOutput<GetSessionResponse>(detailRes.json)
      const active = verifiedDetail(target, detailBody?.session)
      if (!active) return suspend(detailBody?.session === null ? ENDED : UNSUPPORTED, sessions)
      guard.select(active)
      patchState({
        loading: false,
        sessions,
        active,
        outcome: sameDocument(owner, active) ? current.outcome : null,
        statusText: "",
        statusKind: "neutral",
      })
    } catch (error) {
      if (currentRequest(ticket)) suspend(rpcErrorText(0, String(error)))
    }
  }

  const submitDecision = async (action: "approve" | "deny", rendered: number) => {
    const source = context()
    const state = readState(stateStore.Get())
    const active = state.active
    if (!source || !guard.current(rendered, source.scope) || !active ||
        !sameDocument(guard.owner(), active) || state.loading || state.submitting) return
    const feedback = feedbackEditor.Text().trim()
    if (action === "approve" && feedback && !active.approvalNotesSupported) return
    if (action === "deny" && !feedback) {
      patchState({
        statusText: "Add feedback before requesting changes.",
        statusKind: "danger",
      })
      return
    }

    const ticket = guard.begin()
    patchState({ submitting: true, outcome: null, statusText: "", statusKind: "neutral" })
    let sent = false
    const unknownOutcome = () => {
      patchState({ outcome: "unknown" })
      suspend("Refresh to check the plan.")
    }
    try {
      const check = await server.RpcAsync<GetSessionResponse>(RPC_ID, "getSession", {
        reviewId: active.reviewId,
      }, source.options)
      if (!currentRequest(ticket)) return
      if (!check.ok) return suspend(rpcErrorText(check.status, check.error))
      const confirmed = verifiedDetail(active, unwrapRpcOutput<GetSessionResponse>(check.json)?.session)
      if (!confirmed || !sameDocument(active, confirmed)) return suspend(ENDED)
      if (action === "approve" && feedback && !confirmed.approvalNotesSupported) return suspend(NOTES_BLOCKED)
      sent = true
      const res = await server.RpcAsync<DecisionResponse>(RPC_ID, "submitDecision", {
        port: active.port,
        reviewId: active.reviewId,
        action,
        feedback,
      }, source.options)
      if (!currentRequest(ticket)) return
      if (!res.ok) {
        if (res.status === 401 || res.status === 403) return suspend(rpcErrorText(res.status))
        return unknownOutcome()
      }
      const body = unwrapRpcOutput<DecisionResponse>(res.json)
      if (body?.ok === false) {
        if (body.status === 401 || body.status === 403) return suspend(rpcErrorText(body.status))
        if (body.status === 404) return suspend(ENDED)
        if (body.status === 409) return suspend("The plan changed or a decision was already sent. Check Plannotator before trying again.")
        if (body.status && body.status >= 400 && body.status < 500 && body.status !== 408) {
          return suspend("Plannotator rejected this decision. Refresh to review the plan.")
        }
      }
      if (body?.ok !== true || body.status !== 200) return unknownOutcome()
      decidedId = active.reviewId
      guard.select(null)
      patchState({
        submitting: false,
        active: null,
        outcome: action === "approve" ? "approved" : "denied",
      })
      void loadSession()
    } catch (error) {
      if (!currentRequest(ticket)) return
      if (sent) return unknownOutcome()
      suspend(rpcErrorText(0, String(error)))
    }
  }

  const syncContext = () => {
    const source = context()
    if (!guard.sync(source?.scope ?? null)) return
    decidedId = null
    patchState({ ...INITIAL_STATE, showExternal: readState(stateStore.Get()).showExternal })
    if (source) void loadSession()
  }
  server.Connected.Connect((connected) => {
    disconnectedServer = connected ? null : servers.Current()
    syncContext()
  })
  servers.Changed.Connect(syncContext)
  sessionsService.RoutedChanged.Connect(syncContext)
  ctx.GetService("Tabs").Changed.Connect(syncContext)
  patchState(INITIAL_STATE)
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

      const statusColor = state.statusKind === "danger" ? "status-danger" : "text-weak"

      const key = `${stateStore.Version()}:${feedbackEditor.Version()}:${urlEditor.Version()}:${endpoint.Version()}:${ready}:${rendered}`

      return view.Memo("plannotator-instant-panel", key, () => {
        const sections: UiNode[] = []

        sections.push(
          ui.row({ gap: 8, align: "center", minW: 0 }, [
            ui.col({ gap: 2, grow: 1, minW: 0 }, [
              ui.text("Plannotator", { size: 17, weight: "bold", color: "text-strong" }),
              ui.text("Plan review · via OpenCode server", { size: 11, color: "text-weak" }),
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

        if (state.outcome) {
          const unknown = state.outcome === "unknown"
          sections.push(ui.text(
            unknown ? "Decision outcome unknown. Check the original Plannotator before sending again."
              : state.outcome === "approved" ? "Plan approved." : "Changes requested.",
            { size: 12, color: unknown ? "status-danger" : "status-success", wrap: true },
          ))
        }

        if (state.statusText) {
          sections.push(
            ui.col({ pad: 10, fill: "surface-1", border: "border-weak", radius: 8 }, [
              ui.text(state.statusText, { size: 11, color: statusColor, wrap: true }),
            ]),
          )
        }

        if (state.sessions.length > 1 || (!state.active && state.sessions.length > 0 && !state.loading)) {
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
          const notesBlocked = !active.approvalNotesSupported && !!feedbackValue

          sections.push(
            ui.col({ gap: 4, pad: 10, fill: "surface-1", border: "border-weak", radius: 8 }, [
              ui.text(active.label, { size: 13, weight: "semibold", color: "text-strong", wrap: true }),
              ui.text(
                [active.project, active.mode].filter(Boolean).join(" · "),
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
                placeholder: active.approvalNotesSupported
                  ? "Optional approval note, or required changes..."
                  : "Describe the changes you want...",
                size: "normal",
                dir: "ltr",
              }),
              ...(notesBlocked ? [ui.text(NOTES_BLOCKED, {
                size: 11, color: "text-weak", wrap: true,
              })] : []),
              ui.row({ gap: 8 }, [
                ui.button({
                  text: state.submitting ? "Sending…" : "Approve",
                  variant: "primary",
                  disabled: state.submitting || state.loading || notesBlocked,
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
              ]),
            ]),
          )
        } else if (!state.loading && !state.statusText) {
          sections.push(
            ui.col({ gap: 6, pad: 12, fill: "surface-1", border: "border-weak", radius: 8 }, [
              ui.text("Waiting for Plannotator", { size: 13, weight: "semibold", color: "text-strong" }),
              ui.text(
                "Start a plan in Plannotator, then click Refresh.",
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
