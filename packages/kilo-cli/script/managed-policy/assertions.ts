export function decode(bytes: Uint8Array | ArrayBuffer | undefined) {
  if (!bytes) return ""
  return new TextDecoder().decode(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes))
}

export function normalize(text: string) {
  return text.replace(/\s+/g, " ").trim()
}

export function relevant(screen: string, prompt: string) {
  const text = normalize(screen)
  const index = text.lastIndexOf(normalize(prompt))
  return index >= 0 ? text.slice(index) : text
}

export function footer(screen: string) {
  return screen
    .split("\n")
    .map((line) => line.slice(0, 115))
    .filter((line) => line.trim().length > 0)
    .slice(-6)
    .join("\n")
}

export function hasDollar(text: string) {
  return /\$\s?\d/.test(text)
}

export function escapeRegex(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

export function finishedPattern(id: string) {
  return new RegExp(`Finished ${escapeRegex(id)}\\.`)
}

export function assertText(text: string, pattern: RegExp, label: string) {
  if (!pattern.test(text)) {
    throw new Error(`Expected ${pattern} for ${label}; text:\n${text.slice(-1200)}`)
  }
  return text
}

export function assertAbsent(text: string, pattern: RegExp | undefined, label: string) {
  if (pattern && pattern.test(text)) {
    throw new Error(`Unexpected ${pattern} for ${label}; text:\n${text.slice(-1200)}`)
  }
  return text
}

export function assertPermissionPrompt(text: string, label: string) {
  if (!/Allow once/i.test(text)) {
    throw new Error(`${label} did not offer Allow once; text:\n${text.slice(-1200)}`)
  }
  return text
}

export function deliberateFailure(text: string, pattern: RegExp, label = "deliberate failing assertion") {
  try {
    assertText(text, pattern, label)
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
  throw new Error(`${label} unexpectedly passed; pattern=${pattern}`)
}
