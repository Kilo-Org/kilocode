import type { CloudHistoryScenario, ManagedPolicyCatalogEntry } from "./types"

export const cloudHistoryScenarios: CloudHistoryScenario[] = [
  {
    id: "HIST-01-org-history-visibility",
    title: "Authorized organization Cloud history visibility in sidebar and editor",
    group: "HIST",
    expected:
      "Permitted org history shows a nonzero amount and tokens while restricted and denied states hide money; personal and neutral controls pass and raw responses stay unchanged",
    attribution: "org history — packaged sidebar/editor visibility states",
  },
  {
    id: "HIST-02-org-history-scope-reconnect-expiry",
    title: "Organization Cloud history visibility across scope, expiry, and reconnect",
    group: "HIST",
    expected:
      "Organization switching, short policy expiry, and reconnect re-evaluate visibility with no stale amounts and tokens remain visible",
    attribution: "org history — scope, expiry, and reconnect",
  },
  {
    id: "HIST-03-org-history-agent-manager-restore",
    title: "Organization Cloud history visibility in Agent Manager and restored VS Code",
    group: "HIST",
    expected:
      "Agent Manager and restored VS Code windows show only permitted amounts, keep tokens visible, and reevaluate policy without stale values",
    attribution: "org history — Agent Manager and restore",
  },
]

export function cloudHistoryCatalog(): ManagedPolicyCatalogEntry[] {
  return cloudHistoryScenarios.map(({ id, title, group }) => ({ id, title, group }))
}
