export type EndpointResult =
  | { ok: true; url: string }
  | { ok: false; message: string }

const INVALID_MESSAGE = "Enter an HTTPS URL without credentials, query, or fragment."

function ipv4(host: string): boolean {
  const parts = host.split(".")
  return parts.length === 4 && parts.every(p => /^(0|[1-9]\d{0,2})$/.test(p) && Number(p) <= 255)
}

function ipv6(host: string): boolean {
  if (host.includes(".")) {
    const start = host.lastIndexOf(":") + 1
    if (!start || !ipv4(host.slice(start))) return false
    host = host.slice(0, start) + "0:0"
  }
  const halves = host.split("::")
  const groups = halves.flatMap(half => half ? half.split(":") : [])
  return (halves.length === 1 ? groups.length === 8 : halves.length === 2 && groups.length < 8)
    && groups.every(group => /^[0-9a-f]{1,4}$/.test(group))
}

function parseAuthority(authority: string): string | null {
  if (!authority || authority.endsWith(":") || authority.includes("@") || authority.includes("*")) return null

  let host = ""
  let portStr = ""

  if (authority.startsWith("[")) {
    const close = authority.indexOf("]")
    if (close <= 1) return null
    host = authority.slice(0, close + 1).toLowerCase()
    const rest = authority.slice(close + 1)
    if (rest) {
      if (!rest.startsWith(":")) return null
      portStr = rest.slice(1)
    }
    if (!ipv6(host.slice(1, -1))) return null
  } else {
    const colon = authority.indexOf(":")
    if (colon !== -1) {
      if (authority.indexOf(":", colon + 1) !== -1) return null
      host = authority.slice(0, colon).toLowerCase()
      portStr = authority.slice(colon + 1)
    } else {
      host = authority.toLowerCase()
    }
    if (!host || host.startsWith(".") || host.endsWith(".") || host.includes("..")) return null
    const labels = host.split(".")
    if (host.length > 253 || (/^(?:\d+|0x[0-9a-f]*)$/.test(labels[labels.length - 1]) && !ipv4(host))) return null
    for (const label of labels) {
      if (!label || label.length > 63) return null
      if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)) return null
    }
  }

  if (portStr) {
    if (!/^[0-9]{1,5}$/.test(portStr)) return null
    const port = Number(portStr)
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null
    return port === 443 ? host : `${host}:${port}`
  }

  return host
}

export function validateEndpoint(value: string): EndpointResult {
  const text = value.trim()
  if (!text) return { ok: false, message: "Add your HTTPS Plannotator address to begin." }
  if (/[\s\x00-\x1f\x7f\\?#]/.test(text)) {
    return { ok: false, message: INVALID_MESSAGE }
  }
  if (!/^https:\/\//i.test(text)) {
    return { ok: false, message: INVALID_MESSAGE }
  }
  const rest = text.slice(8)
  const slash = rest.indexOf("/")
  const rawAuthority = slash === -1 ? rest : rest.slice(0, slash)
  const pathname = slash === -1 ? "/" : rest.slice(slash)
  const authority = parseAuthority(rawAuthority)
  if (!authority) {
    return { ok: false, message: INVALID_MESSAGE }
  }
  return { ok: true, url: `https://${authority}${pathname}` }
}

export function safeStoredEndpoint(value: unknown): string {
  if (typeof value !== "string") return ""
  const result = validateEndpoint(value)
  return result.ok ? result.url : ""
}
