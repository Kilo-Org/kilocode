import { spawnSync } from "node:child_process"

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"])

export interface KiloDaemonStatus {
  connected: boolean
  binary?: string
  url?: string
  note: string
}

export async function probeKiloServer(env: Record<string, string | undefined>): Promise<KiloDaemonStatus> {
  const configured = env.KILO_SERVER_URL?.trim()
  if (configured) {
    return checkEndpoint("env", configured, env.KILO_SERVER_PASSWORD?.trim())
  }

  for (const bin of ["kilo2", "kilo"]) {
    const discovered = discoverService(bin)
    if (discovered) {
      return checkEndpoint(bin, discovered.url, discovered.password)
    }
  }

  return {
    connected: false,
    note: "Standalone mode active (install or start `kilo2` service to attach to a live Kilo server)",
  }
}

function discoverService(bin: string): { url: string; password?: string } | undefined {
  const status = spawnSync(bin, ["service", "status"], { encoding: "utf8", timeout: 2000 })
  if (status.status !== 0) return undefined
  const line = status.stdout.trim().split(/\r?\n/).at(0)?.trim() ?? ""
  if (!line || line === "stopped" || !line.startsWith("http://")) return undefined

  const pw = spawnSync(bin, ["service", "get", "password"], { encoding: "utf8", timeout: 2000 })
  const password = pw.status === 0 ? pw.stdout.trim() : undefined
  return { url: line, password: password || undefined }
}

async function checkEndpoint(bin: string, rawUrl: string, password?: string): Promise<KiloDaemonStatus> {
  if (!URL.canParse(rawUrl)) {
    return { connected: false, binary: bin, note: `Invalid Kilo server URL: ${rawUrl}` }
  }
  const parsed = new URL(rawUrl)
  if (parsed.protocol !== "http:" || !LOOPBACK.has(parsed.hostname)) {
    return { connected: false, binary: bin, note: `Refused non-loopback Kilo server URL: ${rawUrl}` }
  }

  const headers: Record<string, string> = {}
  if (password) {
    headers.authorization = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`
  }

  try {
    const res = await fetch(new URL("/api/info", parsed), {
      headers,
      signal: AbortSignal.timeout(1500),
    })
    if (res.ok) {
      return { connected: true, binary: bin, url: parsed.origin, note: `Connected to Kilo server at ${parsed.origin}` }
    }
    return { connected: false, binary: bin, url: parsed.origin, note: `Kilo server returned HTTP ${res.status}` }
  } catch {
    return { connected: false, binary: bin, url: parsed.origin, note: `Kilo server unreachable at ${parsed.origin}` }
  }
}
