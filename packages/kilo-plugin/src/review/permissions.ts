import { PermissionPolicy } from "@opencode/core/permission/policy"
import type { Context } from "@opencode/plugin/effect/plugin"
import type { Permission } from "@opencode/schema/permission"
import type { SessionID } from "@opencode/schema/session-id"
import { Cause, Effect } from "effect"
import path from "node:path"

/**
 * Non-interactive access predicate for background external-caller discovery (`rg` / `Ripgrep.Service` + Tree-sitter).
 * Only `"allow"` passes; `"deny"`, `"ask"`, or unresolved policies fail closed so unchanged files and snippets are
 * never read or surfaced without permission.
 */
export interface CallerDiscoveryAccess {
  readonly canSearch: (pattern: string) => boolean
  readonly canRead: (relativeFile: string) => boolean
}

const DENY_ALL: CallerDiscoveryAccess = {
  canSearch: () => false,
  canRead: () => false,
}

const SECRET_FILE_GUARD: Permission.Ruleset = [
  { action: "read", resource: "*.env", effect: "deny" },
  { action: "read", resource: "*.env.*", effect: "deny" },
  { action: "read", resource: "*.env.example", effect: "allow" },
]

/** Builds a `CallerDiscoveryAccess` checker directly from an ordered permission ruleset. */
export function createCallerDiscoveryAccess(
  rules: Permission.Ruleset,
  directory: string,
): CallerDiscoveryAccess {
  const policy = PermissionPolicy.fromRules(rules)
  const secretGuard = PermissionPolicy.fromRules(
    [{ action: "read", resource: "*", effect: "allow" }],
    SECRET_FILE_GUARD,
  )
  return {
    canSearch: (pattern) => PermissionPolicy.evaluate(policy, "grep", pattern).effect === "allow",
    canRead: (relativeFile) => {
      const normalized = path.posix.normalize(relativeFile.replaceAll("\\", "/")).replace(/^\.\//, "")
      if (!normalized || normalized === ".." || normalized.startsWith("../") || path.isAbsolute(normalized)) {
        return false
      }
      const absolute = path.resolve(directory, normalized)
      const candidates = [normalized, absolute]
      if (candidates.some((resource) => PermissionPolicy.evaluate(secretGuard, "read", resource).effect !== "allow")) {
        return false
      }
      return candidates.every((resource) => PermissionPolicy.evaluate(policy, "read", resource).effect === "allow")
    },
  }
}

/**
 * Resolves the initiating session's effective search and file-read rules (agent rules + session overrides).
 * Fails closed whenever the session or agent policy cannot be established.
 */
export const resolveCallerDiscoveryAccess = Effect.fn("KiloReview.resolveCallerDiscoveryAccess")(function* (
  ctx: Context,
  sessionID: SessionID,
  directory: string,
): Effect.fn.Return<CallerDiscoveryAccess> {
  if (typeof ctx.session.get !== "function" || !ctx.agent) return DENY_ALL
  const session = yield* ctx.session.get({ sessionID }).pipe(
    Effect.catchCause((cause) => (Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.succeed(undefined))),
  )
  if (!session) return DENY_ALL

  const agent = session.agent
    ? yield* ctx.agent.get({ agentID: session.agent }).pipe(
        Effect.map((result) => result.data),
        Effect.catchCause((cause) => (Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.succeed(undefined))),
      )
    : typeof ctx.agent.list === "function"
      ? yield* ctx.agent.list().pipe(
          Effect.map((result) => result.data.find((item) => item.mode !== "subagent" && !item.hidden)),
          Effect.catchCause((cause) => (Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.succeed(undefined))),
        )
      : undefined

  if (!agent) return DENY_ALL
  return createCallerDiscoveryAccess([...(agent.permissions ?? []), ...(session.permissions ?? [])], directory)
})
