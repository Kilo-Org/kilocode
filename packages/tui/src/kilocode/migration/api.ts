// The TUI's client of the `kilocode.migration` RPC, and the startup check that tells a server refusing everything but
// the move (the gate, packages/kilo-cli/src/migration/gate.ts) from a server that is down. The server runs the move; the
// TUI only shows it.
export * as MigrationApi from "./api"

import { ClientError, OpenCode, isServiceUnavailableError, type OpenCodeClient } from "@opencode/client"
import { Service, type Endpoint } from "@opencode/client/effect/service"
import { KiloMigrationRpc } from "@opencode/schema/kilocode/migration"

export type Api = {
  readonly status: () => Promise<KiloMigrationRpc.Status>
  readonly inspect: (input: { readonly since?: string }) => Promise<KiloMigrationRpc.Inventory>
  readonly start: (input: { readonly choices: KiloMigrationRpc.Choices }) => Promise<KiloMigrationRpc.Status>
  /** `backup` is the user's choice after a failed backup check; without one the server checks again. */
  readonly resume: (input?: { readonly backup?: KiloMigrationRpc.BackupChoice }) => Promise<KiloMigrationRpc.Status>
  readonly report: () => Promise<KiloMigrationRpc.Report>
}

/** The API through the client the TUI holds now: a managed service can hand it a new one after a reconnect. */
export function make(client: () => OpenCodeClient, directory: string): Api {
  const rpc = () => client().rpc(KiloMigrationRpc.Definition)
  const options = { location: { directory } }
  return {
    status: () => rpc().status({}, options),
    inspect: (input) => rpc().inspect(input, options),
    start: (input) => rpc().start({ choices: input.choices, client: "tui" }, options),
    resume: (input = {}) => rpc().resume(input, options),
    report: () => rpc().report({}, options),
  }
}

/** An error of the contract, as the RPC client throws it. */
export type Refusal = { readonly type: string; readonly message: string; readonly data?: unknown }

export function refusal(error: unknown): Refusal | undefined {
  if (typeof error !== "object" || error === null || !("type" in error) || typeof error.type !== "string") return
  const message = "message" in error && typeof error.message === "string" ? error.message : error.type
  return { type: error.type, message, data: "data" in error ? error.data : undefined }
}

/**
 * Whether to ask again: the server is away (it starts again on `kilo.db` during the move), not ready, or hasn't loaded
 * the migration plugin of this Location yet. Plugins load asynchronously, so the client waits, never the server.
 */
export function retryable(error: unknown) {
  if (error instanceof ClientError || isServiceUnavailableError(error)) return true
  return refusal(error)?.type === "rpc.unavailable"
}

/** States in which the server serves only the move. */
const gated = new Set<KiloMigrationRpc.State>([
  "pending",
  "backing_up",
  "restarting",
  "converting",
  "cleaning",
  "failed",
])

/**
 * After the TUI's first call failed: whether it failed because the machine still has to move to Kilo v2. Only a 503
 * can be the gate; the migration status then says so. Anything else, or a server that never answers the status, is
 * the startup failure it was.
 */
export async function required(input: {
  readonly error: unknown
  readonly endpoint: Endpoint
  readonly directory: string
  readonly patience?: number
}) {
  if (!unavailable(input.error)) return false
  const api = make(
    () => OpenCode.make({ baseUrl: input.endpoint.url, headers: Service.headers(input.endpoint) }),
    input.directory,
  )
  const deadline = Date.now() + (input.patience ?? 60_000)
  while (true) {
    const status = await api.status().catch((error: unknown) => (retryable(error) ? undefined : null))
    if (status === null) return false
    if (status) return gated.has(status.state)
    if (Date.now() > deadline) return false
    await Bun.sleep(250)
  }
}

/** Whether `error`, or an error it wraps, is an HTTP 503 answer. */
function unavailable(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false
  if (error instanceof ClientError && error.reason === "UnexpectedStatus") {
    const cause = error.cause
    if (typeof cause === "object" && cause !== null && "status" in cause && cause.status === 503) return true
  }
  return "cause" in error && error.cause !== error && unavailable(error.cause)
}
