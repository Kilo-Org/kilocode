// This window's confirmed organization, persisted per workspace. The shared managed store keeps one signed-in
// identity for the machine; which organization this window uses is this workspace's choice alone, passed to the
// window's own `kilo2 serve` as `KILO_ORGANIZATION_SCOPE=window` plus `KILO_ORGANIZATION_ID`.
import { KiloGatewayRpc } from "@opencode/schema/kilocode/gateway"
import { Option, Schema } from "effect"
import { StatusBarAlignment, window, type Memento, type StatusBarItem } from "vscode"
import type { AgentManagerConnection } from "./agent-manager/connection"

/** One key holds the ID and its name together, so a crash between two writes can never pair them wrongly. */
export const WORKSPACE_ORGANIZATION_KEY = "kilo.v2.workspaceOrganization"
/** Earlier builds stored the ID and the name under two keys: still read, and removed on the next write. */
export const LEGACY_WORKSPACE_ORGANIZATION_KEY = "kilo.v2.workspaceOrganizationId"
export const LEGACY_WORKSPACE_ORGANIZATION_NAME_KEY = "kilo.v2.workspaceOrganizationName"

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const GATEWAY_ORG_EVENT = `rpc.${KiloGatewayRpc.Definition.id}.organization`
const decodeStatus = Schema.decodeUnknownOption(KiloGatewayRpc.AuthStatus)
const decodeSaved = Schema.decodeUnknownOption(
  Schema.Struct({ id: Schema.String, name: Schema.optional(Schema.String) }),
)

type State = Pick<Memento, "update"> & { get(key: string): unknown }

/** This workspace's saved selection (`"personal"` or an organization UUID, with its name), or `undefined`. */
export function savedWorkspaceOrganization(state: Pick<State, "get">): { id: string; name?: string } | undefined {
  const saved = Option.getOrUndefined(decodeSaved(state.get(WORKSPACE_ORGANIZATION_KEY)))
  if (saved) return validWorkspaceOrganization(saved.id) ? saved : undefined
  const legacy = state.get(LEGACY_WORKSPACE_ORGANIZATION_KEY)
  if (typeof legacy !== "string" || !validWorkspaceOrganization(legacy)) return undefined
  const name = state.get(LEGACY_WORKSPACE_ORGANIZATION_NAME_KEY)
  return typeof name === "string" ? { id: legacy, name } : { id: legacy }
}

/** A saved selection: `"personal"` or an organization UUID. Anything else is not a choice this window made. */
export function validWorkspaceOrganization(saved: string | undefined): saved is string {
  return saved === "personal" || (saved !== undefined && UUID.test(saved))
}

/**
 * The server environment for this window's organization. Window scope is always set; IDs only when valid. On a
 * remote host (Remote-SSH, Dev Containers, Codespaces) `KILO_VSCODE_REMOTE=1` makes the server authorize an SSO
 * organization with the device flow, whose code the webview opens in the user's own browser.
 */
export function workspaceOrganizationEnv(
  saved: string | undefined,
  windowID?: string,
  remote = false,
): Record<string, string> {
  return {
    KILO_ORGANIZATION_SCOPE: "window",
    ...(remote ? { KILO_VSCODE_REMOTE: "1" } : {}),
    ...(validWorkspaceOrganization(saved) ? { KILO_ORGANIZATION_ID: saved } : {}),
    ...(windowID !== undefined && UUID.test(windowID) ? { KILO_ORGANIZATION_WINDOW: windowID.toLowerCase() } : {}),
  }
}

let indicator: StatusBarItem | undefined

/** The one compact badge naming the organization this window bills: Personal, or the selected organization's name. */
function showWorkspaceOrganization(organizationID: string | null, name?: string) {
  indicator ??= window.createStatusBarItem(StatusBarAlignment.Right, 90)
  const label = organizationID === null ? "Personal" : name?.trim() || "Organization"
  indicator.text = `$(organization) Kilo: ${label}`
  indicator.tooltip =
    organizationID === null
      ? "This window uses your personal Kilo account"
      : `This window uses ${label === "Organization" ? "the selected organization" : label}`
  indicator.command = "kilo-code.v2.profile"
  indicator.show()
}

/** Removes the badge for good (extension deactivation). */
export function disposeWorkspaceOrganization() {
  indicator?.dispose()
  indicator = undefined
}

/**
 * Persists a confirmed switch from the webview. The message is untrusted input: only `null` (Personal) or an
 * organization UUID is saved, with a trimmed non-empty name; anything else is refused before any write.
 */
export async function persistWorkspaceOrganization(state: State, organizationID: unknown, organizationName: unknown) {
  if (organizationID !== null && (typeof organizationID !== "string" || !UUID.test(organizationID)))
    throw new Error("Invalid workspace organization")
  const id = organizationID === null ? null : organizationID.toLowerCase()
  const name =
    id !== null && typeof organizationName === "string" && organizationName.trim() !== ""
      ? organizationName.trim()
      : undefined
  // The combined key first: once it exists it wins over any legacy pair, so dropping the pair after is crash-safe.
  await state.update(WORKSPACE_ORGANIZATION_KEY, name === undefined ? { id: id ?? "personal" } : { id, name })
  showWorkspaceOrganization(id, name)
  await dropLegacy(state)
}

async function dropLegacy(state: State) {
  await Promise.all([
    state.update(LEGACY_WORKSPACE_ORGANIZATION_KEY, undefined),
    state.update(LEGACY_WORKSPACE_ORGANIZATION_NAME_KEY, undefined),
  ])
}

/** True when the server reports an unmigrated legacy login with no active managed grant. */
function legacyAccountNeedsSignIn(status: KiloGatewayRpc.AuthStatus) {
  if (status.legacyAccount !== true || !status.uts) return false
  if (status.uts.state === "signed_out") return status.uts.version === null
  return status.uts.state === "failed" && status.uts.reason === "inactive"
}

/**
 * Drives the badge from the server's reported account state, never from the saved choice alone: hidden until the
 * server reports a signed-in account, then naming the organization the server actually uses. A confirmed sign-out
 * hides it and clears this workspace's saved organization, so a later account never inherits the previous one's.
 */
export function watchWorkspaceOrganization(input: {
  state: State
  connection: Pick<AgentManagerConnection, "onEvent" | "onState" | "state">
  status: () => Promise<unknown>
  log: (message: string) => void
  onLegacyAccount?: () => void
}) {
  let latest = 0
  let disposed = false
  let notifiedLegacy = false

  async function reconcile() {
    const run = ++latest
    const status = Option.getOrUndefined(decodeStatus(await input.status()))
    if (disposed || run !== latest || !status) return
    if (!notifiedLegacy && legacyAccountNeedsSignIn(status)) {
      notifiedLegacy = true
      input.onLegacyAccount?.()
    }
    const signedOut = status.uts ? status.uts.state === "signed_out" : !status.authenticated
    if (signedOut) {
      indicator?.hide()
      // The legacy pair first: clearing the combined key last never lets an older pair resurface after a crash.
      await dropLegacy(input.state)
      if (disposed || run !== latest) return
      await input.state.update(WORKSPACE_ORGANIZATION_KEY, undefined)
      return
    }
    // Pending, failed (an unresolved window organization fails closed) or unknown: no confirmed organization to show.
    if (!status.authenticated || (status.uts && status.uts.state !== "signed_in")) return indicator?.hide()
    const saved = savedWorkspaceOrganization(input.state)
    const name = status.organizationID !== null && saved?.id === status.organizationID ? saved.name : undefined
    showWorkspaceOrganization(status.organizationID, name)
  }

  const refresh = () => {
    if (input.connection.state() !== "connected") return
    void reconcile().catch((error: unknown) => input.log(`Workspace organization: ${String(error)}`))
  }
  const unsubEvent = input.connection.onEvent((event) => {
    if (event.type === GATEWAY_ORG_EVENT || event.type === "provider.updated") return refresh()
    if (event.type !== "credential.switched") return
    const id =
      "integrationID" in event.data && typeof event.data.integrationID === "string"
        ? event.data.integrationID
        : undefined
    if (id === undefined || id === "kilo") refresh()
  })
  const unsubState = input.connection.onState((state) => {
    if (state === "connected") refresh()
  })
  refresh()
  return {
    dispose() {
      disposed = true
      unsubEvent()
      unsubState()
    },
  }
}
