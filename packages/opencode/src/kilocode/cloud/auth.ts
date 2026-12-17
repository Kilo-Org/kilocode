import { serveAccount, type HostedAccount } from "@/kilocode/account/serve"
import { AccountError, environment, type HostedCredentialScope } from "@/kilocode/account/uts"
import { DEFAULT_CLOUD_AGENT_ORIGIN, parseServiceOrigin } from "./origin"
import { Effect, Schema } from "effect"

export namespace CloudAuth {
  export type Environment = Readonly<Record<string, string | undefined>>

  export class ResolutionError extends Schema.TaggedErrorClass<ResolutionError>()("CloudAuthResolutionError", {
    kind: Schema.Literals(["missing", "organization", "mismatch", "unavailable", "rejected"]),
    message: Schema.String,
  }) {}

  /** `personal` marks an explicitly personal action, which a stored organization selection does not refuse. */
  export type LoadHostedAccount = (options?: { personal?: boolean }) => Promise<HostedAccount>
  export type Hosted = { account: HostedAccount; organizationID?: string }

  export function hostedFailure(error: unknown, organizationID?: string) {
    if (error instanceof AccountError) {
      switch (error.reason) {
        case "inactive":
        case "expired":
          return new ResolutionError({ kind: "missing", message: "Sign in to Kilo to use hosted sessions" })
        case "reconnect_required":
          return new ResolutionError({ kind: organizationID ? "organization" : "missing", message: error.message })
        case "organization_access_blocked":
          return new ResolutionError({ kind: "organization", message: error.message })
        case "account_mismatch":
          return new ResolutionError({ kind: "mismatch", message: error.message })
        case "denied":
          return new ResolutionError({
            kind: "rejected",
            message: "Kilo refused hosted session access; check your account and organization permissions",
          })
      }
    }
    return new ResolutionError({
      kind: "unavailable",
      message: "Kilo hosted session authentication is temporarily unavailable; try again",
    })
  }

  /** The issuer could not authorize the selected organization for hosted access. */
  export const ORGANIZATION_SIGN_IN_REQUIRED =
    "Authorize the selected organization to use hosted sessions, then reconnect it if its authorization changed."

  /**
   * Resolves the managed account's authenticated tenant. Explicit Personal ignores
   * stored/configured organization selection; every other explicit organization must
   * match the selected account tenant before a credential can be minted.
   */
  export const hosted = Effect.fn("CloudAuth.hosted")(function* (
    input: { readonly orgID?: string; readonly env?: Environment; readonly personal?: boolean } = {},
    load: LoadHostedAccount = serveAccount.hostedAccount,
  ) {
    const org = input.personal ? undefined : (input.orgID ?? input.env?.KILO_ORG_ID?.trim())?.toLowerCase() || undefined
    const account = yield* Effect.tryPromise({
      try: () => load({ personal: input.personal }),
      catch: (error) => hostedFailure(error, org),
    })
    const selected = input.personal ? undefined : account.organizationID?.toLowerCase()
    if (org !== undefined && org !== selected) {
      const active = selected ? `selected organization ${selected}` : "Personal"
      return yield* new ResolutionError({
        kind: "mismatch",
        message: `Requested organization ${org} does not match ${active}`,
      })
    }
    const hosted: Hosted = { account, ...(selected ? { organizationID: selected } : {}) }
    return hosted
  })

  /**
   * Mints a hosted credential. The account stays watched while the mint is in flight, so an account change in
   * another process retires a stalled mint promptly for every caller, discovery and dispatch alike.
   */
  export const hostedBearer = (auth: Hosted, scope: HostedCredentialScope) =>
    Effect.acquireUseRelease(
      Effect.sync(() => auth.account.hold()),
      () =>
        Effect.tryPromise({
          try: (signal) => auth.account.credential(scope, signal),
          catch: (error) => hostedFailure(error, auth.organizationID),
        }),
      (release) => Effect.sync(release),
    )

  export function hostedOrigin(target: "worker" | "web", env: Environment) {
    const realm = environment(env.KILO_CLI_UTS_ENVIRONMENT)
    if (realm === "production") return target === "worker" ? DEFAULT_CLOUD_AGENT_ORIGIN : "https://app.kilo.ai"
    if (realm === "staging") throw new AccountError("Hosted sessions are unavailable in this environment", "denied")

    const base = parseServiceOrigin(
      target === "worker"
        ? env.CLOUD_AGENT_NEXT_BASE_URL ?? "http://localhost:8794"
        : env.KILO_WEB_APP_URL ?? "http://localhost:3000",
      { allowHttpLoopback: true },
    )
    if (!base.startsWith("http://")) throw new AccountError("Hosted development endpoints must use loopback", "denied")
    return base
  }
}
