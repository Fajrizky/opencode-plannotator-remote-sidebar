export interface SessionSummary {
  pid: number
  port: number
  mode: string
  project: string
  startedAt: string
  label: string
  target?: string
  reviewId: string
}

export interface SessionDetail extends SessionSummary {
  markdown: string
  approvalNotesSupported: boolean
  filePath?: string
  gate: boolean
  origin?: string
}

export function isPlan(value: unknown): value is SessionSummary {
  if (!value || typeof value !== "object") return false
  const item = value as Partial<SessionSummary>
  return item.mode === "plan" && typeof item.reviewId === "string" && !!item.reviewId &&
    typeof item.port === "number" && Number.isInteger(item.port) &&
    typeof item.pid === "number" && typeof item.startedAt === "string" &&
    typeof item.label === "string" && typeof item.project === "string"
}

export function verifiedDetail(target: SessionSummary, value: unknown): SessionDetail | null {
  if (!isPlan(value) || !sameSession(target, value)) return null
  const detail = value as SessionDetail
  return typeof detail.markdown === "string" && typeof detail.approvalNotesSupported === "boolean"
    ? detail : null
}

export function sameSession(a: SessionSummary, b: SessionSummary): boolean {
  return !!a.reviewId && a.reviewId === b.reviewId && a.port === b.port &&
    a.pid === b.pid && a.startedAt === b.startedAt && a.project === b.project &&
    a.mode === b.mode && a.target === b.target
}

export function sameDocument(a: SessionDetail | null, b: SessionDetail | null): boolean {
  return !!a && !!b && sameSession(a, b) && a.markdown === b.markdown &&
    a.filePath === b.filePath && a.origin === b.origin && a.gate === b.gate
}

// A new request invalidates callbacks from the previous render, even after A → B → A.
export function createSessionGuard(clearDraft: () => void) {
  let scope: string | null = null
  let revision = 0
  // Keep the draft's owner separate from the visible, actionable session.
  let owner: SessionDetail | null = null
  return {
    sync(next: string | null) {
      if (scope === next) return false
      scope = next
      revision++
      owner = null
      clearDraft()
      return true
    },
    begin() {
      return ++revision
    },
    revision: () => revision,
    current: (ticket: number, liveScope: string | null) =>
      scope !== null && scope === liveScope && revision === ticket,
    owner: () => owner,
    select(next: SessionDetail | null) {
      revision++
      if (!sameDocument(owner, next)) clearDraft()
      owner = next
    },
  }
}
