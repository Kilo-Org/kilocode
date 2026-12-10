import { Environment } from "@opencode/core/environment/index"
import { Permission } from "@opencode/core/permission"
import type { Context } from "@opencode/plugin/effect/plugin"
import type { SessionID } from "@opencode/schema/session-id"
import { Cause, Effect, Option } from "effect"
import path from "node:path"
import { evaluate, organizationPolicySnapshot } from "../gateway/organization-policy"

/** Background discovery only proceeds on an existing, non-interactive allow. */
export interface CallerDiscoveryAccess {
  readonly canSearch: (pattern: string) => Effect.Effect<boolean>
  readonly canRead: (relativeFile: string, canonicalRoot: string) => Effect.Effect<boolean>
}

const DENY_ALL: CallerDiscoveryAccess = {
  canSearch: () => Effect.succeed(false),
  canRead: () => Effect.succeed(false),
}

const SECRET_FILE_GUARD: Permission.Ruleset = [
  { action: "read", resource: "*.env", effect: "deny" },
  { action: "read", resource: "*.env.*", effect: "deny" },
  { action: "read", resource: "*.env.example", effect: "allow" },
]

function callerAccess(
  directory: string,
  allows: (action: "grep" | "read", resources: string[]) => Effect.Effect<boolean>,
  workingDirectory = directory,
): CallerDiscoveryAccess {
  const secretGuard = Permission.Policy.fromRules(
    [{ action: "read", resource: "*", effect: "allow" }],
    SECRET_FILE_GUARD,
  )
  return {
    canSearch: (pattern) => allows("grep", [pattern]),
    canRead: (relativeFile, canonicalRoot) => {
      const absolute = path.resolve(directory, relativeFile)
      const resources = [
        ...new Set([
          relativeFile,
          path.relative(workingDirectory, absolute).split(path.sep).join("/"),
          absolute.split(path.sep).join("/"),
          path.resolve(canonicalRoot, relativeFile).split(path.sep).join("/"),
        ]),
      ]
      if (
        Permission.Policy.evaluateAll(
          secretGuard,
          "read",
          resources.map((resource) => resource.toLowerCase()),
        ) !== "allow"
      )
        return Effect.succeed(false)
      return allows("read", resources)
    },
  }
}

/** Explicit rules for standalone callers with no session. Hosted review must use the live service. */
export function createCallerDiscoveryAccess(rules: Permission.Ruleset, directory: string): CallerDiscoveryAccess {
  const policy = Permission.Policy.fromRules(rules)
  return callerAccess(directory, (action, resources) =>
    Effect.succeed(Permission.Policy.evaluateAll(policy, action, resources) === "allow"),
  )
}

export const resolveCallerDiscoveryAccess = Effect.fn("KiloReview.resolveCallerDiscoveryAccess")(function* (
  ctx: Pick<Context, "location">,
  sessionID: SessionID,
  directory: string,
): Effect.fn.Return<CallerDiscoveryAccess> {
  const permission = yield* Effect.serviceOption(Permission.Service)
  const cwd = yield* Environment.CurrentWorkingDirectory
  if (Option.isNone(permission) || (cwd && !cwd.environment.local)) return DENY_ALL

  return callerAccess(
    directory,
    (action, resources) => {
      const request = { action, resources, sessionID, metadata: { root: directory } }
      return permission.value.allows(request).pipe(
        // Do not inherit automation grants or turn a require-approval decision into an auto-approval.
        Effect.provideService(Permission.Unattended, []),
        Effect.map((allowed) => {
          if (!allowed) return false
          // Activation is asynchronous. An unpublished/expired managed policy must not default to allow.
          const event = { ...request, effect: "allow" as typeof Permission.Effect.Type, unattended: [] }
          evaluate(organizationPolicySnapshot(ctx.location.directory), event)
          return event.effect === "allow"
        }),
        Effect.catchCause((cause) => (Cause.hasInterrupts(cause) ? Effect.interrupt : Effect.succeed(false))),
      )
    },
    cwd?.absolute ?? ctx.location.directory,
  )
})
