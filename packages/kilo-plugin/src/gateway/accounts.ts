export * as KiloGatewayAccounts from "./accounts"

import { createHash } from "node:crypto"
import type { KiloAccount } from "@kilocode/gateway-core"
import { Effect } from "effect"

// The active Kilo account of each Location, for the other Kilo plugins in this process that call the Kilo API with
// the same credentials as the chat (codebase indexing embeds through the Gateway, Pages mints a resource token, the
// browser tools read the organization policy). The Gateway plugin registers one provider per Location; the account
// is read when needed, so it follows sign-in, sign-out and organization changes.
//
// A registrant is a provider, not a stored account: the registry holds no bearer. `read` answers the stable identity
// (server, base URL, organization) without minting anything, and a bearer is demand-minted through `mint` only at the
// moment a consumer is about to call the Kilo API. That split is what lets a managed (UTS) account register here: it
// has no static token to hand over, only short-lived tokens it mints on demand. The registry never caches a mint —
// the provider decides whether `mint` reuses a still-valid token of its own or mints a fresh one.

/** Why a consumer mints a bearer. The registrant maps a purpose to the audience or scope its token needs. */
export type Purpose = "gateway" | "pages" | "browser-policy"

/**
 * The stable identity of a signed-in account, without any bearer. `key` is an opaque value that is stable for one
 * credential and changes when the account (not merely the selected organization) changes, so consumers can key
 * caches by it without holding a token. It is never a bearer and never sent anywhere.
 */
export interface Identity {
  readonly server: string
  readonly baseURL: string
  readonly organizationID: string | null
  readonly key: string
  /**
   * True for a managed (UTS) account whose bearer demand-mints and whose Gateway transport is the account's own
   * pinned base URL. A legacy static credential omits it and keeps the legacy gateway URL rewriting.
   */
  readonly managed?: boolean
}

/**
 * What a Location knows about its account. `starting` is "no provider registered yet" — the Gateway plugin has not
 * loaded, so signed-in-ness is unknown — and must not be shown as a sign-out. `signed_out` is a registered provider
 * answering that there is no account.
 */
export type State =
  | { readonly state: "starting" }
  | { readonly state: "signed_out" }
  | { readonly state: "signed_in"; readonly account: Identity }

/** The identity a consumer already read, which a mint must still belong to when it lands. */
export interface Expected {
  readonly key: string
  readonly organizationID: string | null
}

/**
 * An account provider, registered per Location by the plugin that owns the credential. Both members must be total:
 * a failed or defecting `read`/`mint` is read by the registry as "no account" / "no bearer", never as an error a
 * consumer has to handle. `read` must not mint — consumers call it to learn the identity and organization cheaply.
 * `mint` receives the identity the consumer read (`expected`) when it has one and must answer `undefined` when the
 * account or organization no longer matches it, so a bearer is never paired with another identity's server or org.
 * `peek` is only for a provider that already holds a static credential (the legacy Gateway login); it backs the
 * synchronous `get` snapshot. A managed provider omits it, because it cannot mint synchronously.
 */
export interface Provider {
  readonly read: () => Effect.Effect<Identity | undefined>
  readonly mint: (purpose: Purpose, expected?: Expected) => Effect.Effect<string | undefined>
  readonly peek?: () => KiloAccount.Info | undefined
  /**
   * The provider is the managed (UTS) account host of the Location. Its presence, signed in or not, means the
   * Location has an organization-scoped policy, which stays unverified until the policy plugin settles it.
   */
  readonly managed?: boolean
}

interface Entry {
  readonly provider: Provider
}

const entries = new Map<string, Entry>()

/** The identity of a static `KiloAccount.Info`: its fields, with the token reduced to a one-way cache key. */
export function identity(account: KiloAccount.Info): Identity {
  return {
    server: account.server,
    baseURL: account.baseURL,
    organizationID: account.organizationID,
    key: createHash("sha256").update(account.token).digest("hex"),
  }
}

const matches = (account: Identity | undefined, expected?: Expected) =>
  expected === undefined ||
  (account !== undefined && account.key === expected.key && account.organizationID === expected.organizationID)

function adapt(read: () => KiloAccount.Info | undefined): Provider {
  return {
    read: () => Effect.sync(() => read()).pipe(Effect.map((account) => (account ? identity(account) : undefined))),
    mint: (_purpose, expected) =>
      Effect.sync(() => {
        const account = read()
        return account && matches(identity(account), expected) ? account.token : undefined
      }),
    peek: read,
  }
}

/**
 * Registers the account provider of a Location and returns its unregister. A plain `() => KiloAccount.Info`
 * reader is adapted into a static provider (its token mints for every purpose), for registrants that hold a
 * long-lived credential. Registering does not notify listeners; the registrant calls `changed` once its account
 * has settled, as for every later sign-in, sign-out and organization switch.
 */
export function register(directory: string, provider: Provider): () => void
export function register(directory: string, read: () => KiloAccount.Info | undefined): () => void
export function register(directory: string, input: Provider | (() => KiloAccount.Info | undefined)) {
  const entry: Entry = { provider: typeof input === "function" ? adapt(input) : input }
  entries.set(directory, entry)
  return () => {
    if (entries.get(directory) === entry) entries.delete(directory)
  }
}

export function registered(directory: string) {
  return entries.has(directory)
}

/**
 * Whether the Location's registered account provider is a managed (UTS) host, signed in or not. Consumers read
 * this to tell "no policy plugin yet on a managed Location" (unverified) from "no managed account here at all".
 */
export function managed(directory: string) {
  return entries.get(directory)?.provider.managed === true
}

/** The account state of a Location. Mints nothing; a provider failure reads as `signed_out`. */
export function read(directory: string): Effect.Effect<State> {
  const entry = entries.get(directory)
  if (!entry) return Effect.succeed<State>({ state: "starting" })
  return Effect.suspend(() => entry.provider.read()).pipe(
    Effect.catchDefect(() => Effect.succeed<Identity | undefined>(undefined)),
    Effect.map((account): State => (account ? { state: "signed_in", account } : { state: "signed_out" })),
  )
}

/**
 * A bearer for one Kilo API call, demand-minted by the Location's provider and never cached here. `undefined`
 * when there is no provider, no account, or the provider cannot mint. With `expected`, the identity is verified
 * before and after the mint as well as inside the provider, so an account or organization change mid-mint drops
 * the bearer instead of pairing it with the identity the consumer read earlier.
 */
export function mint(
  directory: string,
  purpose: Purpose = "gateway",
  expected?: Expected,
): Effect.Effect<string | undefined> {
  const entry = entries.get(directory)
  if (!entry) return Effect.succeed<string | undefined>(undefined)
  const minted = Effect.suspend(() => entry.provider.mint(purpose, expected)).pipe(
    Effect.catchDefect(() => Effect.succeed<string | undefined>(undefined)),
  )
  if (!expected) return minted
  const still = (state: State) => state.state === "signed_in" && matches(state.account, expected)
  return read(directory).pipe(
    Effect.flatMap((before) =>
      still(before)
        ? minted.pipe(
            Effect.flatMap((token) =>
              token === undefined
                ? Effect.succeed<string | undefined>(undefined)
                : read(directory).pipe(Effect.map((after) => (still(after) ? token : undefined))),
            ),
          )
        : Effect.succeed<string | undefined>(undefined),
    ),
  )
}

/**
 * The legacy account shape, composed at call time: the identity plus a demand-minted bearer. The mint is bound
 * to the identity read here and the identity is re-read after it, so the tuple never mixes a new bearer with an
 * old organization or server.
 */
export function info(directory: string, purpose: Purpose = "gateway"): Effect.Effect<KiloAccount.Info | undefined> {
  return read(directory).pipe(
    Effect.flatMap((found) => {
      if (found.state !== "signed_in") return Effect.succeed<KiloAccount.Info | undefined>(undefined)
      const account = found.account
      const expected: Expected = { key: account.key, organizationID: account.organizationID }
      return mint(directory, purpose, expected).pipe(
        Effect.flatMap((token) => {
          if (token === undefined) return Effect.succeed<KiloAccount.Info | undefined>(undefined)
          return read(directory).pipe(
            Effect.map((after) =>
              after.state === "signed_in" && matches(after.account, expected)
                ? { token, server: account.server, baseURL: account.baseURL, organizationID: account.organizationID }
                : undefined,
            ),
          )
        }),
      )
    }),
  )
}

/**
 * The synchronous account snapshot of a static provider (the legacy Gateway login). A provider that mints on
 * demand cannot answer synchronously, so this is `undefined` for it; consumers that must work with such an
 * account use `read` and `mint` instead.
 */
export function get(directory: string) {
  return entries.get(directory)?.provider.peek?.()
}

// A Location's account is undefined for the whole reload window of every credential or organization switch, so a
// consumer that reacts to the raw credential events would see a false sign-out. The Gateway calls `changed` once per
// settled load instead, and listeners then read the state.
const listeners = new Map<string, Set<() => void>>()

export function subscribe(directory: string, listener: () => void) {
  const set = listeners.get(directory) ?? new Set()
  set.add(listener)
  listeners.set(directory, set)
  return () => {
    set.delete(listener)
    if (set.size === 0 && listeners.get(directory) === set) listeners.delete(directory)
  }
}

export function changed(directory: string) {
  listeners.get(directory)?.forEach((listener) => listener())
}
