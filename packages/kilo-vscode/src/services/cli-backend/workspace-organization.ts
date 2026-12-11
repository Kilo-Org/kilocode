/** The `workspaceState` key for the organization this workspace last selected: an organization id or `personal`. */
export const WORKSPACE_ORGANIZATION_KEY = "kilo.workspaceOrganizationId"

const remembered = /^(?:personal|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i

/**
 * Environment for a window's CLI: organization changes stay in that process instead of the shared account store, and
 * the workspace's last selection is restored. The CLI still enforces the account's organization lock and
 * personal-access rules over a remembered selection, and never opens a browser to restore one.
 */
export function organizationEnv(saved: unknown): Record<string, string> {
  const id = typeof saved === "string" && remembered.test(saved) ? saved : undefined
  return { KILO_ORGANIZATION_SCOPE: "window", ...(id ? { KILO_ORGANIZATION_ID: id } : {}) }
}
