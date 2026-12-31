import { expect, test } from "bun:test"
import { createSessionGuard, sameDocument, sameSession, type SessionDetail } from "../gui/session-state"

const review: SessionDetail = {
  pid: 123, port: 12345, mode: "plan", project: "demo", startedAt: "2026-01-01",
  label: "Plan", reviewId: "review-a", markdown: "Original", gate: true, approvalNotesSupported: true,
}

test("refresh retains feedback only for the unchanged review and document", () => {
  let draft = ""
  const guard = createSessionGuard(() => { draft = "" })
  guard.select(review)
  draft = "My note"
  guard.select({ ...review })
  expect(draft).toBe("My note")

  for (const change of [
    { reviewId: "review-b" }, { project: "other" }, { port: 12346 }, { pid: 124 },
    { startedAt: "2026-01-02" }, { mode: "annotate" }, { target: "other.md" },
    { markdown: "Revised" }, { gate: false }, { filePath: "other.md" },
  ]) {
    guard.select(review)
    draft = "Not for another review"
    guard.select({ ...review, ...change })
    expect(draft).toBe("")
  }
  draft = "Ended"
  guard.select(null)
  expect(draft).toBe("")
})

test("reused IDs cannot substitute another project or process for the selected review", () => {
  expect(sameSession(review, { ...review, project: "other" })).toBe(false)
  expect(sameSession(review, { ...review, pid: 999 })).toBe(false)
  expect(sameDocument(review, { ...review, markdown: "Revised" })).toBe(false)
  expect(sameDocument(review, null)).toBe(false)
})

test("switches and disconnects clear feedback and invalidate late responses even after returning", () => {
  for (const next of ["server-b/demo", "server-a/other", null]) {
    let draft = ""
    const guard = createSessionGuard(() => { draft = "" })
    const original = "server-a/demo"
    guard.sync(original)
    guard.select(review)
    const ticket = guard.begin()
    draft = "Private note"
    expect(guard.sync(original)).toBe(false)
    expect(draft).toBe("Private note")
    expect(guard.current(ticket, next)).toBe(false)
    guard.sync(next)
    expect(guard.owner()).toBeNull()
    expect(draft).toBe("")
    expect(guard.current(ticket, next)).toBe(false)
    if (!next) expect(guard.current(guard.revision(), null)).toBe(false)
    guard.sync(original)
    expect(guard.current(ticket, original)).toBe(false)
  }
})

test("callbacks rendered before or during a selection change cannot act on the new review", () => {
  const guard = createSessionGuard(() => {})
  guard.sync("server-a/demo")
  const before = guard.revision()
  const loading = guard.begin()
  expect(guard.current(before, "server-a/demo")).toBe(false)
  expect(guard.current(loading, "server-a/demo")).toBe(true)
  guard.select({ ...review, reviewId: "review-b" })
  expect(guard.current(loading, "server-a/demo")).toBe(false)
  expect(guard.current(guard.revision(), "server-a/demo")).toBe(true)
})
