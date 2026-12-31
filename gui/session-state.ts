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
  filePath?: string
  gate: boolean
  origin?: string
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
  return {
    sync(next: string | null) {
      if (scope === next) return false
      scope = next
      revision++
      clearDraft()
      return true
    },
    begin() {
      return ++revision
    },
    revision: () => revision,
    current: (ticket: number, liveScope: string | null) =>
      scope !== null && scope === liveScope && revision === ticket,
    select(previous: SessionDetail | null, next: SessionDetail | null) {
      revision++
      if (!sameDocument(previous, next)) clearDraft()
    },
  }
}
