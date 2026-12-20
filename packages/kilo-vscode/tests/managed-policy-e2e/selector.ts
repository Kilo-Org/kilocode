export type Selectable = { id: string; group: string }

export function parseSelector(raw: string | undefined): string[] {
  if (raw === undefined || raw === "") return []
  const tokens = raw.split(",").map((token) => token.trim())
  if (tokens.some((token) => !token)) throw new Error("Scenario selector contains an empty token")
  return [...new Set(tokens)]
}

function matchesToken(token: string, item: Selectable) {
  return token === item.id || token === item.group || (token.endsWith("-") && item.id.startsWith(token))
}

export function validateSelector(tokens: string[], known: Selectable[]) {
  if (!tokens.length) return
  for (const token of tokens) {
    if (known.some((item) => matchesToken(token, item))) continue
    const groups = [...new Set(known.map((item) => item.group))].sort()
    throw new Error(
      `Unknown scenario selector "${token}". Use an exact scenario ID, a group (${groups.join(", ")}), or an ID prefix ending in "-".`,
    )
  }
}

export function filterScenarios<T extends Selectable>(items: T[], tokens: string[]): T[] {
  if (!tokens.length) return items
  return items.filter((item) => tokens.some((token) => matchesToken(token, item)))
}

export function selectScenarios<T extends Selectable>(items: T[], tokens: string[], known: Selectable[] = items): T[] {
  validateSelector(tokens, known)
  const selected = filterScenarios(items, tokens)
  if (!selected.length) throw new Error(`Scenario selector matched no scenarios: ${tokens.join(", ")}`)
  return selected
}
