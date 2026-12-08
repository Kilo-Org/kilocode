import { KiloPermissionPolicy } from "@kilocode/gateway-core"
import { Wildcard } from "@opencode/core/util/wildcard"
import { define } from "@opencode/plugin/effect/plugin"
import type { PermissionEvaluation } from "@opencode/plugin/effect/permission"
import type { ConfigPolicy } from "@opencode/schema/config/policy"
import { Effect, Option, Stream, type Scope } from "effect"
import { KiloGatewayAccounts } from "./accounts"
import { ManagedAccount } from "./managed"

// The organization permission policy of the managed account (v1 `managed-context.ts`): while an organization is
// selected, its member policy is read from `/api/organizations/<id>/policy/permission` with a
// `kilo-api:permission-policy.read` bearer the driver mints from the policy grant, and enforced at the
// permission boundary. This plugin is credentialless like the rest of the managed surface: it only ever holds
// the short-lived mint the driver hands it for one policy read.

export interface OrganizationPolicyFlags {
  readonly disableAutoApprove: boolean
  readonly disableTelemetry: boolean
  readonly hideSessionDollarValues: boolean
  readonly disableClientByok: boolean
}

/**
 * What one Location knows about its organization policy. `personal` imposes nothing. `unavailable` is an
 * organization whose policy could not be verified: work under it fails closed, exactly as on v1.
 */
export type OrganizationPolicySnapshot =
  | { readonly state: "personal" }
  | { readonly state: "unavailable"; readonly organizationID: string; readonly accountVersion: string }
  | {
      readonly state: "active" | "disabled"
      readonly organizationID: string
      readonly accountVersion: string
      readonly policy: KiloPermissionPolicy.MemberPolicy
      readonly flags: OrganizationPolicyFlags
      /** Whether unattended/auto-approve style work stays allowed (`unrestricted_mode` and `disable_auto_approve`). */
      readonly unrestricted: boolean
    }

const snapshots = new Map<string, OrganizationPolicySnapshot>()

/** The organization policy a Location last settled on; `personal` until an organization policy loads. */
export function organizationPolicySnapshot(directory: string): OrganizationPolicySnapshot {
  return snapshots.get(directory) ?? { state: "personal" }
}

export function flagsOf(policy: KiloPermissionPolicy.MemberPolicy): OrganizationPolicyFlags {
  const config = policy.managed ? policy.policy.client_configuration : undefined
  return {
    disableAutoApprove: config?.disable_auto_approve === true,
    disableTelemetry: config?.disable_telemetry === true,
    hideSessionDollarValues: config?.hide_session_dollar_values === true,
    disableClientByok: config?.disable_client_byok === true,
  }
}

/**
 * The member policy as v2 `ManagedPolicy` statements (`tool.use` deny rules), for consumers that speak that
 * seam. `ask` has no statement form, so only denies project here; the permission hook below applies the full
 * allow/ask/deny decision through `KiloPermissionPolicy.decide`.
 */
export function statements(policy: KiloPermissionPolicy.MemberPolicy): ConfigPolicy.Info[] {
  if (!policy.managed) return []
  const deny = (tool: string, resource: string): ConfigPolicy.Info => ({
    action: "tool.use",
    resource: `${tool}:${resource}`,
    effect: "deny",
  })
  return (policy.policy.agent_permissions?.layers ?? []).flatMap((layer) => {
    const tools = Object.entries(layer.tools ?? {}).flatMap(([tool, rule]) =>
      typeof rule === "string"
        ? rule === "deny"
          ? [deny(tool, "*")]
          : []
        : [
            ...rule.rules.filter((item) => item.action === "deny").map((item) => deny(tool, item.pattern)),
            ...(rule.fallback === "deny" ? [deny(tool, "*")] : []),
          ],
    )
    const shell = Object.values(layer.shell ?? {}).flatMap((profile) =>
      profile
        ? [
            ...profile.rules.filter((item) => item.action === "deny").map((item) => deny("bash", item.pattern)),
            ...(profile.fallback === "deny" ? [deny("bash", "*")] : []),
          ]
        : [],
    )
    return [...tools, ...shell]
  })
}

const deniedMessage = "Blocked by your organization's policy"
const unavailableMessage = "Your organization's policy could not be verified, so this action is blocked."

/** Apply one settled snapshot to a permission evaluation. Only ever restricts: a policy `allow` never widens a deny decided elsewhere. */
export function evaluate(snapshot: OrganizationPolicySnapshot, event: PermissionEvaluation) {
  if (snapshot.state === "personal") return
  if (snapshot.state === "unavailable") {
    event.effect = "deny"
    event.message = unavailableMessage
    return
  }
  if (snapshot.state === "disabled") return
  if (event.effect === "deny") return
  const decision = KiloPermissionPolicy.decide(
    snapshot.policy,
    {
      tool: event.action,
      resources: event.resources,
      ...(event.action === "bash"
        ? { shell: { kind: "bash" as const, commands: event.resources, uncertain: event.resources.length === 0 } }
        : {}),
    },
    Wildcard.match,
  )
  if (decision === "deny") {
    event.effect = "deny"
    event.message = deniedMessage
    return
  }
  if (decision === "ask") {
    event.effect = "ask"
    return
  }
  // No explicit allow from the policy: `disable_auto_approve` and a denied unrestricted mode turn an
  // auto-approved allow back into a question for a person, as on v1.
  if (decision === undefined && !snapshot.unrestricted && event.effect === "allow") event.effect = "ask"
}

const policyOs =
  process.platform === "darwin"
    ? "macos"
    : process.platform === "win32"
      ? "windows"
      : process.platform === "linux"
        ? "linux"
        : "other"

const client = KiloPermissionPolicy.createPolicyClient()

export const KiloOrganizationPolicyPlugin = define<Scope.Scope>({
  id: "kilocode.gateway.organization-policy",
  effect: Effect.fn(function* (ctx) {
    const managed = yield* Effect.serviceOption(ManagedAccount)
    if (Option.isNone(managed)) return
    const account = managed.value
    const directory = ctx.location.directory
    const run = Effect.runForkWith(yield* Effect.context<never>())
    let current: OrganizationPolicySnapshot = organizationPolicySnapshot(directory)
    let loading: string | undefined

    const publish = (next: OrganizationPolicySnapshot) =>
      Effect.gen(function* () {
        const changed = JSON.stringify(current) !== JSON.stringify(next)
        current = next
        snapshots.set(directory, next)
        // A newly applied (or lifted) BYOK restriction reshapes the provider inventory.
        if (changed) yield* ctx.provider.reload()
      })

    const load = Effect.gen(function* () {
      const status = yield* Effect.tryPromise({
        try: (signal) => account.status(signal),
        catch: (error) => error,
      }).pipe(Effect.orElseSucceed(() => undefined))
      if (status?.state !== "signed_in" || status.version === undefined) return yield* publish({ state: "personal" })
      const accountVersion = status.version
      const organizationID = account.organization
        ? yield* Effect.tryPromise({ try: () => account.organization!(), catch: (error) => error }).pipe(
            Effect.orElseSucceed(() => null),
          )
        : null
      if (!organizationID) return yield* publish({ state: "personal" })
      if (
        current.state !== "personal" &&
        current.organizationID === organizationID &&
        current.accountVersion === accountVersion
      )
        return
      const key = `${organizationID}:${accountVersion}`
      if (loading === key) return
      loading = key
      // Fail closed from the moment the organization is known until its policy verifies.
      yield* publish({ state: "unavailable", organizationID, accountVersion })
      const mint = account.policyToken
      const token = mint
        ? yield* Effect.tryPromise({ try: (signal) => mint(signal), catch: (error) => error }).pipe(
            Effect.orElseSucceed(() => undefined),
          )
        : undefined
      const result = token
        ? yield* Effect.promise(() =>
            client.get(
              {
                origin: token.origin,
                organization: token.organization,
                account: token.accountVersion,
                token: token.access,
                os: policyOs,
                grantVersion: token.accountVersion,
              },
              () => Promise.resolve(loading === key),
              true,
            ),
          )
        : undefined
      if (loading !== key) return
      loading = undefined
      if (
        !result ||
        result.status !== "ok" ||
        Date.now() >= result.entry.validatedAt + result.entry.policy.max_age_seconds * 1000
      )
        return yield* publish({ state: "unavailable", organizationID, accountVersion })
      const policy = result.entry.policy
      const flags = flagsOf(policy)
      yield* publish({
        state: policy.managed ? "active" : "disabled",
        organizationID,
        accountVersion,
        policy,
        flags,
        unrestricted: KiloPermissionPolicy.unrestricted(policy) && !flags.disableAutoApprove,
      })
    }).pipe(Effect.catchCause(() => Effect.void))

    yield* load
    const unsubscribe = KiloGatewayAccounts.subscribe(directory, () => run(load))
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        unsubscribe()
        if (snapshots.get(directory) === current) snapshots.delete(directory)
      }),
    )
    yield* ctx.event.subscribe({ types: ["config.updated"] }).pipe(
      Stream.runForEach(() => load),
      Effect.ignore,
      Effect.forkScoped,
    )

    // `disable_client_byok`: only the Kilo Gateway may serve inference (v1 `managed-inference.ts`).
    yield* ctx.provider.transform((editor) => {
      if (current.state !== "active" || !current.flags.disableClientByok) return
      for (const record of editor.list()) {
        if (record.provider.id !== "kilo") editor.remove(record.provider.id)
      }
    })

    yield* ctx.permission.hook("evaluate", (event) =>
      Effect.gen(function* () {
        // Refresh a stale generation before deciding, so a switch that settled without a config event still
        // binds this evaluation to the organization now selected.
        yield* load
        evaluate(current, event)
      }),
    )
  }),
})
