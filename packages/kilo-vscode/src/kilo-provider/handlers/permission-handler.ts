/**
 * Permission handlers — extracted from KiloProvider.
 *
 * Manages permission responses (once/always/reject) and recovery of
 * pending permissions after SSE reconnections. No vscode dependency.
 */

import type { KiloClient, PermissionRequest } from "@kilocode/sdk/v2/client"
import { permissionSettled, respondToPermission } from "@kilocode/sdk/permission"
import { mapPermission } from "../../kilo-provider-utils"
import { retry } from "../../services/cli-backend/retry"
import { isNotFoundError } from "./not-found"
import { SESSION_ROUTE_UNRESOLVED } from "../../shared/session-route-error"

export type RecoverablePermission = PermissionRequest
export type PermissionResponse = "once" | "always" | "reject"
export type PermissionResponseResult =
  | { kind: "resolved"; sessionID: string; response: PermissionResponse }
  | { kind: "refused" }
  | { kind: "stale" }
  | { kind: "error" }

const CANCELLED = "permission reply cancelled"

export interface PermissionContext {
  readonly client: KiloClient | null
  readonly currentSessionId: string | undefined
  readonly trackedSessionIds: Set<string>
  readonly sessionDirectories: ReadonlyMap<string, string>
  readonly extraDirectories?: () => string[]
  postMessage(msg: unknown): void
  getWorkspaceDirectory(sessionId?: string): string
  recordPermissionDirectory(requestID: string, directory: string, sessionID?: string): void
  getPermissionDirectory(requestID: string): string | undefined
  getPermissionSession?(requestID: string): string | undefined
  clearPermissionDirectory(requestID: string): void
  getPermissionRevision(): number
  prunePermissionDirectories(active: Set<string>, dirs?: Set<string>): void
  runPermissionResponse?: (
    requestID: string,
    sessionID: string,
    action: () => Promise<PermissionResponseResult>,
  ) => Promise<PermissionResponseResult>
  isPermissionResponseClaimed?: (requestID: string) => boolean
  clearPermissionResponse?: (requestID: string) => void
  /** Whether a raw session id has no single project directory (Agent Manager). */
  isSessionAmbiguous?(sessionId: string): boolean
}

export function recoveryDirs(workspace: string, dirs: ReadonlyMap<string, string>, extra: string[] = []) {
  return [...new Set([workspace, ...dirs.values(), ...extra])]
}

/**
 * Reply "once" to a permission request, retrying transient transport drops.
 * A dropped pooled socket must not strand the request while the agent waits.
 * When shouldContinue returns false the reply stops before the next attempt, so
 * disabling auto-approve cancels an in-flight retry. Its message is not
 * transient on purpose, so the retry helper stops instead of looping.
 *
 * Returns true only when the directory's instance no longer holds the request.
 * A successful reply call is not itself the answer: one bounded `permission.list`
 * on the same directory confirms it, so the prompt still reaches the user whenever
 * the reply did not take effect. A not-found reply reports false for the same reason:
 * a directory without that request answers with the same empty list a settled
 * request produces, so it cannot confirm one.
 */
export async function replyOnce(
  client: KiloClient,
  requestID: string,
  directory: string,
  shouldContinue?: () => boolean,
): Promise<boolean> {
  try {
    const result = await retry(() => {
      if (shouldContinue && !shouldContinue()) throw new Error(CANCELLED)
      return client.permission.reply({ requestID, directory, reply: "once" }, { throwOnError: true })
    })
    if (result?.data === false) return false
  } catch (error) {
    if (error instanceof Error && error.message === CANCELLED) return false
    if (isNotFoundError(error)) return false
    console.error("[Kilo New] permission-handler: failed to reply once:", error)
  }
  try {
    return await permissionSettled(client, directory, requestID)
  } catch (error) {
    console.error("[Kilo New] permission-handler: failed to confirm the reply:", error)
    return false
  }
}

export function recoverablePermissions(
  perms: RecoverablePermission[],
  tracked: Set<string>,
  seen: Set<string>,
  claimed: (requestID: string) => boolean = () => false,
) {
  return perms.filter((perm) => {
    if (seen.has(perm.id)) return false
    seen.add(perm.id)
    if (claimed(perm.id)) return false
    return tracked.has(perm.sessionID)
  })
}

/**
 * Resolve the session and directory a permission response must target, or
 * undefined when the route is unknown and the response must be refused.
 *
 * A recorded directory came from a directory-scoped permission.list, so it is
 * exact and stays authoritative. Without one, an id that maps to more than one
 * project has no single directory, so the response is reported back instead.
 * That includes an already claimed response: its recorded directory may have
 * been pruned or the route may have changed since, so claim state does not
 * change this decision.
 */
function permissionRoute(
  ctx: PermissionContext,
  permissionId: string,
  sessionID: string,
): { target: string; dir: string | undefined } | undefined {
  const owner = ctx.getPermissionSession?.(permissionId)
  const target = owner ?? sessionID
  const recorded = ctx.getPermissionDirectory(permissionId)
  if (!recorded && target && ctx.isSessionAmbiguous?.(target)) {
    console.error("[Kilo New] KiloProvider: Permission route has no single owning project:", target)
    ctx.postMessage({ type: "permissionError", permissionID: permissionId, message: SESSION_ROUTE_UNRESOLVED })
    return
  }
  const dir = recorded ?? (target ? ctx.getWorkspaceDirectory(target) : undefined)
  if (!target || !dir || (owner && target !== sessionID)) {
    console.error("[Kilo New] KiloProvider: Unknown permission route")
    ctx.postMessage({ type: "permissionError", permissionID: permissionId })
    return
  }
  return { target, dir }
}

/**
 * Handle permission response from the webview.
 * Calls saveAlwaysRules first (if any), then reply — sequentially to avoid races.
 */
export async function handlePermissionResponse(
  ctx: PermissionContext,
  permissionId: string,
  sessionID: string,
  response: PermissionResponse,
  approvedAlways: string[],
  deniedAlways: string[],
  removedAlways: string[] = [],
  feedback?: string,
): Promise<void> {
  const client = ctx.client
  if (!client) {
    ctx.postMessage({ type: "permissionError", permissionID: permissionId })
    return
  }

  const route = permissionRoute(ctx, permissionId, sessionID)
  if (!route) return
  const { target, dir } = route

  const run =
    ctx.runPermissionResponse ??
    ((_requestID: string, _sessionID: string, action: () => Promise<PermissionResponseResult>) => action())
  const action = async (): Promise<PermissionResponseResult> => {
    if (!dir) return { kind: "error" }

    const { error, saved, refused } = await respondToPermission(client, {
      requestID: permissionId,
      directory: dir,
      reply: response,
      approvedAlways,
      deniedAlways,
      removedAlways,
      message: feedback,
    })
    if (refused) return { kind: "refused" }
    if (error) {
      if (isNotFoundError(error)) {
        ctx.clearPermissionDirectory(permissionId)
        void fetchAndSendPendingPermissions(ctx)
        return { kind: "stale" }
      }
      // An aborted rule save may still complete on the server. If the request
      // is no longer pending it was applied, so report stale instead of
      // letting the user retry with a decision that could conflict with it.
      if (saved && (await permissionSettled(client, dir, permissionId))) {
        ctx.clearPermissionDirectory(permissionId)
        void fetchAndSendPendingPermissions(ctx)
        return { kind: "stale" }
      }
      console.error("[Kilo New] KiloProvider: Failed to respond to permission:", error)
      return { kind: "error" }
    }
    ctx.clearPermissionDirectory(permissionId)
    return { kind: "resolved", sessionID: target, response }
  }

  const result = await run(permissionId, target, action).catch((error: unknown) => {
    console.error("[Kilo New] KiloProvider: Failed to process permission response:", error)
    return { kind: "error" } as const
  })
  if (result.kind === "error" || result.kind === "refused") {
    ctx.clearPermissionResponse?.(permissionId)
    if (result.kind === "refused" && dir) {
      await fetchAndSendPendingPermissions(ctx, { directory: dir, id: permissionId })
      return
    }
    ctx.postMessage({ type: "permissionError", permissionID: permissionId })
    return
  }
  if (result.kind === "stale") {
    ctx.postMessage({ type: "permissionError", permissionID: permissionId, stale: true })
    return
  }
  ctx.postMessage({
    type: "permissionResolved",
    permissionID: permissionId,
    sessionID: result.sessionID,
    response: result.response,
  })
}

/**
 * Fetch all pending permissions from the backend and forward any that belong
 * to tracked sessions to the webview. Called after SSE reconnects and after
 * loading messages for a session so that missed permission.asked events are
 * recovered instead of leaving the server blocked indefinitely.
 */
export async function fetchAndSendPendingPermissions(
  ctx: PermissionContext,
  refused?: { directory: string; id: string },
): Promise<void> {
  const report = (stale?: true) => {
    if (refused) ctx.postMessage({ type: "permissionError", permissionID: refused.id, ...(stale && { stale }) })
  }
  const client = ctx.client
  if (!client) return report()
  try {
    const dirs = refused
      ? [refused.directory]
      : recoveryDirs(ctx.getWorkspaceDirectory(), ctx.sessionDirectories, ctx.extraDirectories?.() ?? [])

    for (;;) {
      const revision = ctx.getPermissionRevision()
      const seen = new Set<string>()
      const valid = new Set<string>()
      const pending: Array<{ perm: RecoverablePermission; dir: string }> = []
      for (const dir of dirs) {
        let data: RecoverablePermission[] | undefined
        try {
          data = await retry(() => client.permission.list({ directory: dir }, { throwOnError: true })).then(
            (result) => result.data,
          )
        } catch (error) {
          console.error(`[Kilo New] KiloProvider: Failed to fetch pending permissions for ${dir}:`, error)
          continue
        }
        if (!data) continue
        valid.add(dir)
        for (const perm of recoverablePermissions(
          data,
          ctx.trackedSessionIds,
          seen,
          (id) => ctx.isPermissionResponseClaimed?.(id) ?? false,
        ))
          pending.push({ perm, dir })
      }
      if (ctx.client !== client) return report()
      if (ctx.getPermissionRevision() !== revision) continue
      report(refused && valid.has(refused.directory) && !seen.has(refused.id) ? true : undefined)
      for (const { perm, dir } of pending) {
        ctx.recordPermissionDirectory(perm.id, dir, perm.sessionID)
        ctx.postMessage(mapPermission(perm))
      }
      ctx.prunePermissionDirectories(seen, valid)
      return
    }
  } catch (error) {
    console.error("[Kilo New] KiloProvider: Failed to fetch pending permissions:", error)
    report()
  }
}
