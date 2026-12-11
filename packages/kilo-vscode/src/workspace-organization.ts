// This window's confirmed organization, persisted per workspace. The shared managed store keeps one signed-in
// identity for the machine; which organization this window uses is this workspace's choice alone, passed to the
// window's own `kilo2 serve` as `KILO_ORGANIZATION_SCOPE=window` plus `KILO_ORGANIZATION_ID`.
import { StatusBarAlignment, window, type StatusBarItem } from "vscode"

export const WORKSPACE_ORGANIZATION_KEY = "kilo.v2.workspaceOrganizationId"
export const WORKSPACE_ORGANIZATION_NAME_KEY = "kilo.v2.workspaceOrganizationName"

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** A saved selection: `"personal"` or an organization UUID. Anything else is not a choice this window made. */
export function validWorkspaceOrganization(saved: string | undefined): saved is string {
  return saved === "personal" || (saved !== undefined && UUID.test(saved))
}

/** The server environment for this window's organization. Window scope is always set; the ID only when saved. */
export function workspaceOrganizationEnv(saved: string | undefined): Record<string, string> {
  return {
    KILO_ORGANIZATION_SCOPE: "window",
    ...(validWorkspaceOrganization(saved) ? { KILO_ORGANIZATION_ID: saved } : {}),
  }
}

let indicator: StatusBarItem | undefined

/** The one compact badge naming the organization this window bills: Personal, or the selected organization's name. */
export function showWorkspaceOrganization(organizationID: string | null, name?: string) {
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
