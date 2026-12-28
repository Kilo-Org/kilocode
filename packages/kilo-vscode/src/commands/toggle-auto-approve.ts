import * as vscode from "vscode"
import type { Event, KiloClient } from "@kilocode/sdk/v2/client"
import { replyOnce } from "../kilo-provider/handlers/permission-handler"
import { accountScope } from "../kilo-provider/account-generation"
import { policyScope, readPolicy } from "../kilo-provider/managed-policy"
import { permissionApproval } from "../shared/permission-approval"
import { retry } from "../services/cli-backend/retry"
import type { KiloConnectionService } from "../services/cli-backend/connection-service"

/**
 * Callback that resolves the working directory of a session the extension tracks.
 * Only tracked sessions resolve: the session map holds worktree and sub-agent overrides,
 * so a session that runs in the workspace root is absent from it. Such a session is
 * answered through its recorded permission route or the event's own directory instead.
 * The callback returns `undefined` when no directory is known, so the caller refuses
 * instead of guessing.
 */
export type DirectoryResolver = (sessionId?: string) => string | undefined

/**
 * Returns every unique directory the extension tracks
 * (workspace root + all registered worktree paths).
 */
export type AllDirectories = () => string[]
type Asked = Extract<Event, { type: "permission.asked" }>

export interface AutoApproveController {
  active(): boolean
  state(directory?: string | null): Promise<AutoApproveState>
  approve(event: Asked, directory?: string): Promise<boolean>
  toggle(directory?: string | null): Promise<boolean>
  onChange(listener: (active: boolean) => void): { dispose(): void }
}

export type AutoApproveState = {
  active: boolean
  blocked?: "managed" | "unavailable"
  unrestricted?: boolean
}

const CONFIG = "kilo-code.new.autoApprove"
const KEY = "enabled"

/**
 * Runtime auto-accept toggle for permissions.
 *
 * Instead of writing to the CLI config, the attention coordinator delegates
 * `permission.asked` events here and auto-replies "once". This avoids config-layer
 * issues (merged vs global, sparse defaults) and works even when the sidebar is closed.
 *
 * The setting is user scoped: the controller follows the user value, and the toggle is
 * written to the user setting. Enabling saves that setting first, so a save that fails
 * leaves auto-approve off and says so. Disabling takes effect in memory at once and
 * still reports a rejected write.
 */
export function registerToggleAutoApprove(
  context: vscode.ExtensionContext,
  connectionService: KiloConnectionService,
  resolve: DirectoryResolver,
  directories: AllDirectories,
): AutoApproveController {
  let active = readActive()
  // Invalidate in-flight drains and retries on a settings change or a new toggle.
  let generation = 0
  const listeners = new Set<(active: boolean) => void>()

  const notify = () => {
    for (const listener of listeners) listener(active)
  }

  const state = async (directory?: string | null): Promise<AutoApproveState> => {
    const { client, current } = policyScope(connectionService)
    const dir = directory === undefined ? directories().at(0) : directory
    if (!client || !current() || !dir) return { active: false, blocked: "unavailable" }
    const policy = await readPolicy(client, dir)
    if (!policy || policy.status === "unavailable" || !current()) return { active: false, blocked: "unavailable" }
    if (policy.status === "active" && policy.client_configuration?.disable_auto_approve)
      return { active: false, blocked: "managed", unrestricted: false }
    return { active, unrestricted: policy.status === "personal" || policy.unrestricted }
  }

  // The config-change listener can apply the same value after our own write lands.
  const apply = (next: boolean) => {
    if (next === active) return
    active = next
    generation++
    notify()
  }

  // One state transition at a time: a click during the settings write must see the
  // state that write leaves, not the value it replaced.
  let transitions: Promise<unknown> = Promise.resolve()
  const transition = <T>(run: () => Promise<T>): Promise<T> => {
    const next = transitions.then(run, run)
    transitions = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }

  const save = async (next: boolean): Promise<boolean> => {
    try {
      await vscode.workspace.getConfiguration(CONFIG).update(KEY, next, vscode.ConfigurationTarget.Global)
      return true
    } catch (error) {
      console.error("[Kilo New] toggleAutoApprove: failed to save the setting:", error)
      vscode.window.showErrorMessage(
        next
          ? "Kilo Code could not save the auto-approve setting, so auto-approve stays off."
          : "Kilo Code could not save the auto-approve setting. Auto-approve is off now and turns on again after a restart until that setting is saved.",
      )
      return false
    }
  }

  const setActive = async (next: boolean): Promise<boolean> => {
    if (next) {
      if (await save(true)) {
        apply(true)
        return true
      }
      // The setting still says off. Tell every listener the state it now holds.
      active = false
      generation++
      notify()
      return false
    }
    apply(false)
    return save(false)
  }

  const drain = async (snapshot: number, scope: number | undefined) => {
    // Drain any already-pending permission requests across all tracked directories
    const client = tryGetClient(connectionService)
    if (!client || scope === undefined) return
    const current = () =>
      generation === snapshot && accountScope() === scope && tryGetClient(connectionService) === client
    for (const dir of directories()) {
      if (!current()) break
      try {
        const { data: pending } = await retry(() => client.permission.list({ directory: dir }, { throwOnError: true }))
        for (const req of pending) {
          if (!current()) break
          if (
            !permissionApproval(req).capabilities.automatic ||
            req.metadata?.["sandboxEscalation"] === true ||
            req.metadata?.["skillShell"] === true
          )
            continue
          await replyOnce(client, req.id, dir, current)
        }
      } catch (err) {
        console.error("[Kilo New] toggleAutoApprove: failed to list pending permissions:", err)
      }
    }
  }

  const toggle = async (directory?: string | null) => {
    const intent = ++generation
    const turned = await transition(async () => {
      const scope = accountScope()
      const status = await state(directory)
      if (status.blocked) {
        void vscode.window.showInformationMessage(
          status.blocked === "managed"
            ? "Your organization has disabled auto-approve. Your saved preference is unchanged."
            : "Auto-approve is unavailable until the current permission policy can be verified.",
        )
        return
      }
      const next = !active
      const current = intent === generation
      const saved = await setActive(next)
      return { next, saved, snapshot: current ? generation : intent, scope }
    })
    if (!turned) return false
    if (!turned.saved) return active
    if (turned.next) {
      vscode.window.showInformationMessage("Auto-approve enabled. Sandbox escalation prompts are excluded.")
      await drain(turned.snapshot, turned.scope)
    } else {
      vscode.window.showInformationMessage("Auto-approve disabled")
    }
    return active
  }

  const approve = async (event: Asked, directory?: string) => {
    if (!active) return false
    const snapshot = generation
    const scope = accountScope()
    const client = tryGetClient(connectionService)
    if (!client || scope === undefined) return false
    if (
      !permissionApproval(event.properties).capabilities.automatic ||
      event.properties.metadata?.["sandboxEscalation"] === true ||
      event.properties.metadata?.["skillShell"] === true
    )
      return false
    // Answer only where the request is known to live: the event's own directory, the
    // recorded route, or a session this extension holds a directory for. Without one,
    // the request stays with the attention path.
    const dir =
      directory ?? connectionService.getPermissionDirectory(event.properties.id) ?? resolve(event.properties.sessionID)
    if (!dir) return false
    // The request belongs to its admitted operation, which may differ from the
    // selected context shown by state(). Core rechecks it on every reply.
    return replyOnce(
      client,
      event.properties.id,
      dir,
      () => generation === snapshot && accountScope() === scope && tryGetClient(connectionService) === client,
    )
  }

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (!event.affectsConfiguration(`${CONFIG}.${KEY}`)) return
      apply(readActive())
    }),
  )

  context.subscriptions.push(vscode.commands.registerCommand("kilo-code.new.toggleAutoApprove", () => toggle()))

  return {
    active: () => active,
    state,
    approve,
    toggle,
    onChange(listener) {
      listeners.add(listener)
      let disposed = false
      return {
        dispose() {
          if (disposed) return
          disposed = true
          listeners.delete(listener)
        },
      }
    },
  }
}

function readActive(): boolean {
  return vscode.workspace.getConfiguration(CONFIG).inspect<boolean>(KEY)?.globalValue === true
}

function tryGetClient(connectionService: KiloConnectionService): KiloClient | undefined {
  try {
    return connectionService.getClient()
  } catch {
    return undefined
  }
}
