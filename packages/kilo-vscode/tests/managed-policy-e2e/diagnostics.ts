import { existsSync, statSync } from "node:fs"
import { createServer } from "node:net"
import { SetupError } from "./errors"
import type { CaseResult } from "./report"

type Env = Record<string, string | undefined>

type Row = { id: string; title: string; group: string }

function integer(value: string | undefined, label: string, min: number, max: number): number | undefined {
  if (value === undefined || value === "") return undefined
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new SetupError(`${label} must be an integer between ${min} and ${max}: ${value}`)
  }
  return parsed
}

function message(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error ?? "unknown")
}

export function errorText(error: unknown): string {
  if (error instanceof Error) return error.stack ?? error.message
  return String(error ?? "unknown")
}

export function tail(text: string, limit = 600): string {
  const value = text.trim()
  if (!value) return ""
  return value.length > limit ? `...${value.slice(-limit)}` : value
}

export function cdpConfig(env: Env = process.env): { port?: number; timeout: number } {
  return {
    port: integer(env.KILO_E2E_CDP_PORT, "KILO_E2E_CDP_PORT", 1, 65535),
    timeout: integer(env.KILO_E2E_CDP_TIMEOUT_MS, "KILO_E2E_CDP_TIMEOUT_MS", 100, 600_000) ?? 60_000,
  }
}

export function portBusy(port: number): string {
  return `CDP port ${port} is already in use in the container; stop the listener or unset KILO_E2E_CDP_PORT to allocate a free port`
}

export async function allocatePort(override?: number, host = "127.0.0.1"): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve, reject) => {
    server.once("error", (error: NodeJS.ErrnoException) => {
      reject(error.code === "EADDRINUSE" && override !== undefined ? new SetupError(portBusy(override)) : error)
    })
    server.listen(override ?? 0, host, () => resolve())
  })
  const address = server.address()
  if (!address || typeof address === "string") throw new SetupError("Could not allocate a VS Code debugging port")
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
  return address.port
}

export function launchFailure(input: {
  port: number
  exit: number | null
  signal?: string | null
  output?: string
  log?: string
}): string {
  const status = input.exit !== null ? `exit ${input.exit}` : input.signal ? `signal ${input.signal}` : "unknown exit"
  return `VS Code exited before CDP became available on port ${input.port} (${status}); log: ${input.log ?? "(unavailable)"}; output: ${tail(input.output ?? "") || "(empty)"}`
}

export function cdpTimeoutFailure(input: {
  port: number
  timeout: number
  error?: unknown
  output?: string
  log?: string
}): string {
  return `Timed out after ${input.timeout}ms connecting to VS Code CDP at http://127.0.0.1:${input.port} while the editor process was still running. This can indicate a debugging port conflict or an editor that did not open its workbench; log: ${input.log ?? "(unavailable)"}; output: ${tail(input.output ?? "") || "(empty)"}; last error: ${message(input.error)}`
}

export function displayPaths(display: string): { lock: string; socket: string } | undefined {
  const number = display.replace(/^:/, "").split(".")[0] ?? ""
  if (!/^\d+$/.test(number)) return undefined
  return { lock: `/tmp/.X${number}-lock`, socket: `/tmp/.X11-unix/X${number}` }
}

export function staleDisplayFailure(input: { display: string; lock: string; socket: string }): string {
  return `Stale Xvfb display lock ${input.lock} or socket ${input.socket} exists for DISPLAY=${input.display}; remove the stale lock/socket or start the driver in a fresh container`
}

export function processExitFailure(input: {
  name: string
  detail: string
  code: number | null
  output?: string
}): string {
  return `${input.name} exited before ${input.detail} (exit ${input.code ?? "unknown"}); output: ${tail(input.output ?? "") || "(empty)"}`
}

export function outcomeMessage(input: { failed: number; blocked: number; allowBlocked?: boolean }): string | undefined {
  if (input.failed > 0) return `Managed policy E2E failed: ${input.failed} scenario(s)`
  if (input.blocked > 0 && !input.allowBlocked) {
    return `Managed policy E2E blocked: ${input.blocked} scenario(s). Set KILO_MANAGED_POLICY_E2E_ALLOW_BLOCKED=1 to allow blocked cases.`
  }
  return undefined
}

export function cleanupMessage(input: { status: string; detail?: string }): string | undefined {
  if (input.status === "failed") return `Managed policy E2E cleanup failed: ${input.detail ?? "unknown error"}`
  return undefined
}

export function verifyFailure(file: string, error: unknown): string {
  const detail = message(error).replace(/\.+$/, "")
  return `VSIX verification failed for ${file}: ${detail}. Remove the cached VSIX or rerun without --no-build to rebuild it.`
}

export function ownershipFailure(file: string, expected: number, actual: number): string {
  return `Artifact ${file} is owned by uid ${actual}, expected the current host user uid ${expected}; use a rootless or userns-remapped Docker daemon, or remove stale root-owned artifacts before rerunning`
}

export function assertOwnership(paths: readonly string[], uid = process.getuid?.()): void {
  if (uid === undefined) return
  for (const path of paths) {
    if (!existsSync(path)) continue
    const actual = statSync(path).uid
    if (actual !== uid) throw new SetupError(ownershipFailure(path, uid, actual))
  }
}

export function fallbackResults(input: {
  rows: readonly Row[]
  seen: ReadonlySet<string>
  interrupted: boolean
  error?: unknown
}): CaseResult[] {
  return input.rows
    .filter((row) => !input.seen.has(row.id))
    .map((row) =>
      input.interrupted
        ? {
            id: row.id,
            title: row.title,
            group: row.group,
            result: "not_run" as const,
            attribution: "n/a (interrupted)",
            expected: "",
            screenshots: [],
            observed: "Interrupted before completion",
          }
        : {
            id: row.id,
            title: row.title,
            group: row.group,
            result: "failed" as const,
            attribution: "setup",
            expected: "",
            screenshots: [],
            observed: "Did not run because setup failed",
            error: errorText(input.error ?? "Setup failed"),
          },
    )
}

export function finalizeResults(input: {
  rows: readonly Row[]
  results: CaseResult[]
  interrupted: boolean
  error?: unknown
}): CaseResult[] {
  const seen = new Set(input.results.map((row) => row.id))
  input.results.push(
    ...fallbackResults({
      rows: input.rows,
      seen,
      interrupted: input.interrupted,
      error: input.error,
    }),
  )
  return input.results
}
