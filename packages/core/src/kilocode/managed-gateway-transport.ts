import { Context, type Effect } from "effect"
import type { Model } from "@opencode/schema/model"

/**
 * The settings key that binds a managed Gateway model to the account version it was published for. It travels with
 * the selected model so a turn prepared under one account can never be sent with another account's bearer.
 */
export const ACCOUNT_VERSION_SETTING = "kiloManagedAccountVersion"

export function accountVersion(settings: Readonly<Record<string, unknown>> | undefined) {
  const value = settings?.[ACCOUNT_VERSION_SETTING]
  return typeof value === "string" && value.length > 0 ? value : undefined
}

/** A Location is the directory and the workspace, exactly as `Location.Ref` carries them. */
export interface Ref {
  readonly directory: string
  readonly workspaceID?: string
}

export interface PrepareInput {
  /** The catalog identity the picker selected. Alias resolution has already happened by the send boundary. */
  readonly ref: Model.Ref
  /** The provider API id that will receive the prompt (an alias may resolve to another catalog model). */
  readonly outboundModelID: string
  readonly media?: "image" | "decision" | "video"
  /** The exact account version the model was published under, when the selection carried it. */
  readonly accountVersion?: string
  /** The agent of a session request; the Gateway routes per-mode models by it. Stateless generation has none. */
  readonly agent?: string
  /** The session whose history a stateless generation carries. A session request names it in its headers. */
  readonly sessionID?: string
}

export type Outbound = {
  request: Request
  headers: Headers
  /** Exact body bytes materialized before the account fence. */
  readonly body?: Uint8Array<ArrayBuffer>
  normalizeStream?: (response: Response) => Response
  /** Rewrites a >=400 Gateway failure into its typed Kilo error before the client classifies it. */
  normalizeError?: (response: Response) => Promise<Response>
  /** Runs once when the response headers arrive; fails if the account changed meanwhile. */
  accept?: Effect.Effect<void>
  /** A 401/403 from the Gateway; evicts the exact minted bearer that authorized this request. */
  refused?: (status: number) => Effect.Effect<void>
}
export type Prepare = (input: PrepareInput, request: Request) => Effect.Effect<Outbound, Error>

// A Location can be registered more than once (a reload builds a new instance before the old one disposes). Keep the
// registrations in order and remove exactly the one that closes, so closing the newer instance restores the older
// sender instead of leaving the Location with none. The key carries the workspace, so two worktrees at one directory
// never share a sender.
type Registration = { prepare: Prepare; discover?: Effect.Effect<void> }
const senders = new Map<string, Registration[]>()

// Managed routing is a host capability, not a provider rule. It is a default-off reference that a Kilo host provides
// for the layers it runs: the CLI host decorates its own App layer, so this host's `SessionModelRequest` and
// `Generate` read `true` at construction. Every other embedder keeps `false` and its configured `kilo` transport,
// including a second host in the same process, because the capability travels through the layer graph, not a shared
// registry.
export const Routing = Context.Reference<boolean>("@opencode/Kilo/ManagedGatewayRouting", {
  defaultValue: () => false,
})

export function key(location: Ref) {
  return JSON.stringify([location.directory, location.workspaceID ?? null])
}

export function register(location: Ref, prepare: Prepare, discover?: Effect.Effect<void>): () => void {
  const id = key(location)
  const list = senders.get(id) ?? []
  const registration = { prepare, discover }
  list.push(registration)
  senders.set(id, list)
  return () => {
    const current = senders.get(id)
    if (!current) return
    const index = current.indexOf(registration)
    if (index !== -1) current.splice(index, 1)
    if (current.length === 0) senders.delete(id)
  }
}

export function lookup(location: Ref, providerID: string): Prepare | undefined {
  if (providerID !== "kilo") return undefined
  return senders.get(key(location))?.at(-1)?.prepare
}

export function discover(location: Ref): Effect.Effect<void> | undefined {
  return senders.get(key(location))?.at(-1)?.discover
}
