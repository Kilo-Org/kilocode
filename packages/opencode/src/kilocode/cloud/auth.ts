import { Auth } from "@/auth"
import { HostedOrganizationSelected, serveAccount, type HostedAccount } from "@/kilocode/account/serve"
import { AccountError, environment, type HostedScope } from "@/kilocode/account/uts"
import { DEFAULT_CLOUD_AGENT_ORIGIN, parseServiceOrigin } from "./origin"
import { Effect, Redacted, Schema } from "effect"
import z from "zod"
import { usesManagedKiloAccount } from "@opencode-ai/core/kilocode/managed-account-mode"

export namespace CloudAuth {
  export type Environment = Readonly<Record<string, string | undefined>>

  export interface Input {
    readonly orgID?: string
    readonly env?: Environment
  }

  export interface Resolved {
    readonly token: Redacted.Redacted
    readonly organizationID?: string
  }

  export class ResolutionError extends Schema.TaggedErrorClass<ResolutionError>()("CloudAuthResolutionError", {
    kind: Schema.Literals(["missing", "organization", "unavailable", "rejected"]),
    message: Schema.String,
  }) {}

  const Uuid = z.uuid()

  /** `personal` marks an explicitly personal action, which a stored organization selection does not refuse. */
  export type LoadHostedAccount = (options?: { personal?: boolean }) => Promise<HostedAccount>
  /** `organizationID` belongs to an organization-bound sign-in, which `hosted` does not produce yet. */
  export type Hosted = { account: HostedAccount; organizationID?: string }

  export function hostedFailure(error: unknown) {
    if (error instanceof HostedOrganizationSelected) {
      return new ResolutionError({ kind: "organization", message: ORGANIZATION_SIGN_IN_REQUIRED })
    }
    if (error instanceof AccountError) {
      switch (error.reason) {
        case "inactive":
        case "expired":
          return new ResolutionError({ kind: "missing", message: "Sign in to Kilo to use hosted sessions" })
        case "reconnect_required":
          return new ResolutionError({ kind: "missing", message: error.message })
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

  /** The one refusal for an organization-selected hosted action; it names the remedy. */
  export const ORGANIZATION_SIGN_IN_REQUIRED =
    "Organization hosted sessions need an organization sign-in, which this version does not support yet. Clear the selected organization to use your personal hosted sessions."

  /**
   * The managed account for a hosted action. The CLI's grant is personal, so an action with an organization selected
   * (by the request, KILO_ORG_ID, or the account's stored selection) is refused before any account validation, mint or
   * Cloud request.
   */
  export const hosted = Effect.fn("CloudAuth.hosted")(function* (
    input: Input & { readonly personal?: boolean } = {},
    load: LoadHostedAccount = serveAccount.hostedAccount,
  ) {
    const org = input.personal ? undefined : (input.orgID ?? input.env?.KILO_ORG_ID?.trim()) || undefined
    if (org !== undefined) {
      return yield* new ResolutionError({ kind: "organization", message: ORGANIZATION_SIGN_IN_REQUIRED })
    }
    const account = yield* Effect.tryPromise({ try: () => load({ personal: input.personal }), catch: hostedFailure })
    const hosted: Hosted = { account }
    return hosted
  })

  /**
   * Mints a hosted credential. The account stays watched while the mint is in flight, so an account change in
   * another process retires a stalled mint promptly for every caller, discovery and dispatch alike.
   */
  export const hostedBearer = (auth: Hosted, scope: HostedScope) =>
    Effect.acquireUseRelease(
      Effect.sync(() => auth.account.hold()),
      () =>
        Effect.tryPromise({
          try: (signal) => auth.account.credential(scope, signal),
          catch: hostedFailure,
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

  const credentials = Effect.fn("CloudAuth.credentials")(function* (env: Environment) {
    if (usesManagedKiloAccount()) {
      return yield* new ResolutionError({ kind: "unavailable", message: "not_available_in_this_mode" })
    }
    const service = yield* Auth.Service
    const info = yield* service.get("kilo").pipe(
      Effect.mapError(
        () =>
          new ResolutionError({
            kind: "unavailable",
            message: "Kilo credentials could not be read",
          }),
      ),
    )
    const stored = info?.type === "api" ? info.key.trim() : info?.type === "oauth" ? info.access.trim() : undefined
    const fallback = env.KILO_API_KEY?.trim()
    const value = stored || fallback
    if (!value) {
      return yield* Effect.fail(
        new ResolutionError({
          kind: "missing",
          message: "Kilo credentials are required; run `kilo auth login`",
        }),
      )
    }
    return { token: Redacted.make(value), accountID: info?.type === "oauth" ? info.accountId : undefined }
  })

  export const token = Effect.fn("CloudAuth.token")(function* (env: Environment = process.env) {
    return (yield* credentials(env)).token
  })

  export const resolve = Effect.fn("CloudAuth.resolve")(function* (input: Input = {}) {
    const env = input.env ?? process.env
    const auth = yield* credentials(env)
    const explicit = input.orgID
    const setting = env.KILO_ORG_ID?.trim()
    const organizationID = explicit !== undefined ? explicit : setting || auth.accountID
    if (organizationID !== undefined && !Uuid.safeParse(organizationID).success) {
      return yield* Effect.fail(
        new ResolutionError({
          kind: "organization",
          message: "Kilo organization ID must be a valid UUID",
        }),
      )
    }

    return {
      token: auth.token,
      ...(organizationID ? { organizationID } : {}),
    } satisfies Resolved
  })
}
