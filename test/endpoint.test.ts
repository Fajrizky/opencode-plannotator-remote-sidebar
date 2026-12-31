import { describe, expect, test } from "bun:test"
import { safeStoredEndpoint, validateEndpoint } from "../src/endpoint"

describe("validateEndpoint", () => {
  test("accepts only well-formed HTTPS URLs", () => {
    expect(validateEndpoint("https://reviews.example.com/review/1")).toEqual({
      ok: true,
      url: "https://reviews.example.com/review/1",
    })
    expect(validateEndpoint("https://reviews.example.com")).toEqual({
      ok: true,
      url: "https://reviews.example.com/",
    })
  })

  test("rejects HTTP, malformed, credential-bearing, query, and fragment URLs", () => {
    for (const value of [
      "http://reviews.example.com",
      "not a URL",
      "https://u:p@reviews.example.com",
      "https://reviews.example.com/?token=secret",
      "https://reviews.example.com/#secret",
    ]) {
      expect(validateEndpoint(value).ok).toBe(false)
    }
  })

  test("rejects empty values and clears invalid persisted values", () => {
    expect(validateEndpoint("")).toEqual({
      ok: false,
      message: "Add your HTTPS Plannotator address to begin.",
    })
    expect(validateEndpoint("   ")).toEqual({
      ok: false,
      message: "Add your HTTPS Plannotator address to begin.",
    })
    expect(validateEndpoint("https://").ok).toBe(false)
    expect(validateEndpoint("javascript:alert(1)").ok).toBe(false)
    expect(validateEndpoint("  https://reviews.example.com:8443/review  ")).toEqual({
      ok: true,
      url: "https://reviews.example.com:8443/review",
    })
    expect(safeStoredEndpoint("http://bad.example")).toBe("")
    expect(safeStoredEndpoint(null)).toBe("")
    expect(safeStoredEndpoint("https://ok.example/")).toBe("https://ok.example/")
  })
})
