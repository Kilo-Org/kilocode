import {
  selectScenarios,
  v2CaseSupport,
  type ManagedPolicyManifest,
  type ManifestCase,
  type ManifestChatCase,
  type ManifestHistoryCase,
  type ManifestReloadCase,
  type ManifestUiCase,
} from "@kilocode/kilo-e2e/managed-policy"
import { UsageError } from "./errors"

export type CatalogRow = {
  id: string
  title: string
  group: string
  kind: "case" | "history"
  case?: ManifestCase
  history?: ManifestHistoryCase
}

export type Selection = {
  tokens: string[]
  rows: CatalogRow[]
  ui: ManifestUiCase[]
  chat: ManifestChatCase[]
  chatIds: Set<string>
  reload: Set<string>
  history: ManifestHistoryCase[]
  cases: ManifestCase[]
}

export function buildCatalog(manifest: ManagedPolicyManifest): CatalogRow[] {
  const cases: CatalogRow[] = manifest.cases.map((entry) => ({
    id: entry.id,
    title: entry.title,
    group: entry.group,
    kind: "case",
    case: entry,
  }))
  const history: CatalogRow[] = manifest.history.map((entry) => ({
    id: entry.id,
    title: entry.title,
    group: entry.group,
    kind: "history",
    history: entry,
  }))
  return [...cases, ...history]
}

export function catalogStatus(row: CatalogRow): string | undefined {
  if (row.kind !== "case") return undefined
  const support = v2CaseSupport(row.id)
  if (support.status !== "not_applicable") return undefined
  return support.reason ? `not_applicable: ${support.reason}` : "not_applicable"
}

export function listScenarios(manifest: ManagedPolicyManifest, tokens: string[] = []): CatalogRow[] {
  const catalog = buildCatalog(manifest)
  try {
    return selectScenarios(catalog, tokens, catalog)
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error))
  }
}

export function formatList(rows: readonly CatalogRow[]): string {
  return rows
    .map((row) => {
      const status = catalogStatus(row)
      return `${row.id}\t${row.group}\t${row.title}${status ? `\t${status}` : ""}`
    })
    .join("\n")
}

export function resolveSelection(manifest: ManagedPolicyManifest, tokens: string[] = []): Selection {
  const matched = listScenarios(manifest, tokens)
  const selectedCases = matched.flatMap((row) => (row.kind === "case" && row.case ? [row.case] : []))
  const ui = selectedCases.filter((entry): entry is ManifestUiCase => entry.kind === "ui")
  const chat = selectedCases.filter((entry): entry is ManifestChatCase => entry.kind === "chat")
  const reloadEntries = selectedCases.filter((entry): entry is ManifestReloadCase => entry.kind === "reload")
  const history = matched.flatMap((row) => (row.kind === "history" && row.history ? [row.history] : []))
  return {
    tokens: [...tokens],
    rows: matched,
    ui,
    chat,
    chatIds: new Set(chat.map((entry) => entry.id)),
    reload: new Set(reloadEntries.map((entry) => entry.id)),
    history,
    cases: selectedCases,
  }
}
