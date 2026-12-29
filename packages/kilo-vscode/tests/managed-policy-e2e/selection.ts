import {
  buildChatScenarios,
  buildUiScenarios,
  cloudHistoryCatalog,
  cloudHistoryScenarios,
  managedPolicyCatalog,
  reload,
  type ChatScenario,
  type CloudHistoryScenario,
  type ManagedPolicyCatalogEntry,
  type UiScenario,
} from "@kilocode/kilo-e2e/managed-policy/scenarios"
import { filterScenarios, selectScenarios, validateSelector } from "@kilocode/kilo-e2e/managed-policy/selector"
import { UsageError } from "./errors"

const placeholder = {
  base: "http://127.0.0.1:1",
  catalogUrl: "http://127.0.0.1:1/mcp/catalog",
  otherUrl: "http://127.0.0.1:1/mcp/other",
}

const uiEntries = buildUiScenarios().map((scenario) => ({ id: scenario.id, group: "CFG", scenario }))
const chatScenarios = buildChatScenarios(placeholder)
const reloadEntries = reload.map((scenario) => ({ id: scenario.id, group: "RELOAD", scenario }))
const catalog = [...managedPolicyCatalog(), ...cloudHistoryCatalog()]

export type Selection = {
  tokens: string[]
  ui: UiScenario[]
  chat: ChatScenario[]
  chatIds: Set<string>
  reload: Set<string>
  history: CloudHistoryScenario[]
}

export function listScenarios(tokens: string[] = []): ManagedPolicyCatalogEntry[] {
  try {
    return selectScenarios(catalog, tokens, catalog)
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error))
  }
}

export function formatList(rows: readonly ManagedPolicyCatalogEntry[]): string {
  return rows.map((row) => `${row.id}\t${row.group}\t${row.title}`).join("\n")
}

export function resolveSelection(tokens: string[] = []): Selection {
  try {
    validateSelector(tokens, catalog)
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error))
  }
  const matched = filterScenarios(catalog, tokens)
  if (!matched.length) {
    throw new UsageError(`Scenario selector matched no scenarios: ${tokens.join(", ") || "(empty)"}`)
  }
  const ids = new Set(matched.map((row) => row.id))
  const ui = uiEntries.filter((entry) => ids.has(entry.id)).map((entry) => entry.scenario)
  const chat = chatScenarios.filter((scenario) => ids.has(scenario.id))
  const reloadIds = new Set(reloadEntries.filter((entry) => ids.has(entry.id)).map((entry) => entry.id))
  const history = cloudHistoryScenarios.filter((scenario) => ids.has(scenario.id))
  return {
    tokens: [...tokens],
    ui,
    chat,
    chatIds: new Set(chat.map((scenario) => scenario.id)),
    reload: reloadIds,
    history,
  }
}
