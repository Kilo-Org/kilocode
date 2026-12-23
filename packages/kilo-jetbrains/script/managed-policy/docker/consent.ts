import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { basename, dirname, join } from "node:path"

export const CONSENT_SCHEMA = 1
export const CONSENT_USAGE_ID = "rsch.send.usage.stat"
// JBR encodes the Java Preferences node name for JetBrains.privacy_policy.
export const JBR_PRIVACY_NODE = `_!(!!cg"p!(}!}@"j!(k!|w"w!'8!b!"p!':!e@==`
export const EULA_VERSION_KEY = "eua_accepted_version"
export const FALLBACK_TIMEOUT = 30
export const EARLY_ACCESS_REGISTRY = [
  "i18n.locale",
  "",
  "ide.experimental.ui",
  "true",
  "switched.from.classic.to.islands",
  "true",
  "",
].join("\n")

export const ALLOWED_DECISIONS = [
  "accept-user-agreement",
  "decline-data-sharing",
  "skip-import-settings",
  "skip-welcome",
  "select-free-mode",
] as const
export type AllowedDecision = (typeof ALLOWED_DECISIONS)[number]

export const BLOCKED_DECISIONS = ["unsupported-license", "sign-in-required", "unknown-first-run"] as const
export type BlockedDecision = (typeof BLOCKED_DECISIONS)[number]

export type Decision = AllowedDecision | BlockedDecision
export type DecisionMethod = "seed" | "config" | "default" | "x11"

export type WindowAction =
  | { action: AllowedDecision; allowlisted: true; note: string }
  | { action: BlockedDecision; allowlisted: false; note: string }

export type ConsentDecision = {
  window: string
  action: AllowedDecision
  allowlisted: true
  method: DecisionMethod
  consentId?: string
  version?: string
}

export type IdeaIdentity = {
  version: string
  build: string
  sha: string
}

export type ConsentMarker = {
  schema: typeof CONSENT_SCHEMA
  idea: IdeaIdentity
  decisions: ConsentDecision[]
  acceptedAt: string
  screenshots: string[]
}

export type MarkerCheck = { valid: true; marker: ConsentMarker } | { valid: false; reason: string }

const FIRST_RUN = new RegExp(
  [
    "User Agreement",
    "Data Sharing",
    "Privacy Policy",
    "License Activation",
    "Activate License",
    "Non-Commercial Use",
    "Free Mode",
    "\\bCommunity\\b",
    "Import Settings",
    "Welcome to IntelliJ IDEA",
    "\\bLog In\\b",
    "\\bSign In\\b",
    "\\bTrial\\b",
  ].join("|"),
  "i",
)
const METHODS = new Set<string>(["seed", "config", "default", "x11"])
const ALLOWED = new Set<string>(ALLOWED_DECISIONS)
const REQUIRED = new Set<AllowedDecision>(["accept-user-agreement", "decline-data-sharing"])
const PROPERTY_COMPONENT = /<component\b(?=[^>]*\bname="PropertyService")(?![^>]*\/\s*>)[^>]*>[\s\S]*?<\/component>/
const EMPTY_PROPERTY_COMPONENT = /<component\b(?=[^>]*\bname="PropertyService")[^>]*\/\s*>/
const CDATA = /(<!\[CDATA\[)([\s\S]*?)(\]\]>)/

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
const text = (value: unknown): value is string => typeof value === "string" && value.length > 0

export function firstRunWindow(titles: string[]) {
  return titles.find((title) => FIRST_RUN.test(title))
}

export function classifyWindow(title: string): WindowAction | undefined {
  if (!FIRST_RUN.test(title)) return undefined
  if (/\btrial\b/i.test(title)) {
    return { action: "unsupported-license", allowlisted: false, note: "Never start a trial automatically." }
  }
  if (/License Activation|Activate License/i.test(title)) {
    return {
      action: "unsupported-license",
      allowlisted: false,
      note: "Licence activation is not allowlisted; never accept an unknown licence dialog.",
    }
  }
  if (/\bLog In\b|\bSign In\b/i.test(title)) {
    return { action: "sign-in-required", allowlisted: false, note: "Never sign in automatically." }
  }
  if (/User Agreement/i.test(title)) {
    return { action: "accept-user-agreement", allowlisted: true, note: "Accept the User Agreement." }
  }
  if (/Data Sharing/i.test(title)) {
    return { action: "decline-data-sharing", allowlisted: true, note: "Set Data Sharing to Don't Send." }
  }
  if (/Import Settings/i.test(title)) {
    return { action: "skip-import-settings", allowlisted: true, note: "Skip Import Settings." }
  }
  if (/Welcome to IntelliJ IDEA/i.test(title)) {
    return { action: "skip-welcome", allowlisted: true, note: "Skip the Welcome screen." }
  }
  if (/Non-Commercial Use|Free Mode|\bCommunity\b/i.test(title)) {
    return {
      action: "select-free-mode",
      allowlisted: true,
      note: "Choose free/Community mode only when offered; never trial or sign-in.",
    }
  }
  return { action: "unknown-first-run", allowlisted: false, note: "Unclear first-run screen; stop for inspection." }
}

export function parseAgreementVersion(html: string) {
  const version = /<!--\s*(\d+(?:\.\d+)*)\s*-->/.exec(html)?.[1]
  if (!version) throw new Error("Unable to determine the bundled User Agreement version")
  return version
}

export function parseUsageConsentVersion(json: string) {
  const rows = JSON.parse(json) as unknown
  if (!Array.isArray(rows)) throw new Error("Unexpected consents.json layout")
  const row = rows.filter(record).find((entry) => entry.consentId === CONSENT_USAGE_ID)
  if (!row || !text(row.version)) throw new Error("Bundled consents.json is missing the usage statistics consent")
  return row.version
}

export function renderConsentOptions(
  existing: string | undefined,
  input: { version: string; timestamp: number; accepted?: boolean },
) {
  const entry = `${CONSENT_USAGE_ID}:${input.version}:${input.accepted ? 1 : 0}:${input.timestamp}`
  const kept = (existing ?? "")
    .split(";")
    .map((item) => item.trim())
    .filter((item) => item && !item.startsWith(`${CONSENT_USAGE_ID}:`))
  return [...kept, entry].join(";")
}

export function renderEulaPrefs(existing: string | undefined, version: string) {
  const value = version.replace(
    /[&<>"]/g,
    (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char] ?? char,
  )
  const entry = `<entry key="${EULA_VERSION_KEY}" value="${value}"/>`
  if (existing && existing.includes("</map>")) {
    const pattern = new RegExp(`<entry\\s+key="${EULA_VERSION_KEY}"\\s+value="[^"]*"\\s*/>`)
    return pattern.test(existing) ? existing.replace(pattern, entry) : existing.replace("</map>", `  ${entry}\n</map>`)
  }
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="no"?>',
    '<!DOCTYPE map SYSTEM "http://java.sun.com/dtd/preferences.dtd">',
    '<map MAP_XML_VERSION="1.0">',
    `  ${entry}`,
    "</map>",
    "",
  ].join("\n")
}

export function consentPaths(home: string) {
  return {
    options: join(home, ".local/share/JetBrains/consentOptions/accepted"),
    eula: join(home, ".java/.userPrefs/jetbrains", JBR_PRIVACY_NODE, "prefs.xml"),
  }
}

type PropertyData = {
  keyToString?: Record<string, string>
  [key: string]: unknown
}

const optionKeys = (build: string) => ({
  "experimental.ui.on.first.startup": "true",
  "experimental.ui.onboarding.proposed.version": build,
  "experimental.ui.used.version": build,
  "experimental.ui.switch": "false",
  "show.new.ui.onboarding.on.start": "false",
})

function propertyData(existing: string | undefined): PropertyData {
  if (!existing) return {}
  const component = PROPERTY_COMPONENT.exec(existing)
  const cdata = component ? CDATA.exec(component[0]) : null
  const raw = cdata?.[2]?.trim()
  if (!raw) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    return record(parsed) ? { ...parsed } : {}
  } catch {
    return {}
  }
}

export function renderOptionsOther(existing: string | undefined, build: string) {
  const data = propertyData(existing)
  const current = record(data.keyToString) ? data.keyToString : {}
  data.keyToString = { ...current, ...optionKeys(build) }
  const json = JSON.stringify(data, null, 2)
  const component = existing ? PROPERTY_COMPONENT.exec(existing) : null
  if (existing && component?.index != null) {
    const cdata = CDATA.exec(component[0])
    const open = /^<component\b[^>]*>/.exec(component[0])?.[0] ?? '<component name="PropertyService">'
    const next = cdata
      ? component[0].replace(CDATA, () => `${cdata[1]}${json}${cdata[3]}`)
      : `${open}<![CDATA[${json}]]></component>`
    return existing.slice(0, component.index) + next + existing.slice(component.index + component[0].length)
  }
  if (existing) {
    const empty = EMPTY_PROPERTY_COMPONENT.exec(existing)
    if (empty?.index != null) {
      const open = empty[0].replace(/\s*\/\s*>$/, ">")
      const next = `${open}<![CDATA[${json}]]></component>`
      return existing.slice(0, empty.index) + next + existing.slice(empty.index + empty[0].length)
    }
  }
  const block = `<component name="PropertyService"><![CDATA[${json}]]></component>`
  if (existing?.includes("</application>")) {
    return existing.replace("</application>", () => `  ${block}\n</application>`)
  }
  return `<application>\n  ${block}\n</application>\n`
}

export function optionsReady(existing: string | undefined, build: string) {
  if (!existing) return false
  const data = propertyData(existing)
  if (!record(data.keyToString)) return false
  return Object.entries(optionKeys(build)).every(([key, value]) => data.keyToString?.[key] === value)
}

function registryEntries(existing: string) {
  const lines = existing.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n")
  const map = new Map<string, string>()
  for (let index = 0; index + 1 < lines.length; index += 2) {
    const key = lines[index]
    if (key) map.set(key, lines[index + 1] ?? "")
  }
  return map
}

export function renderEarlyAccessRegistry(existing?: string) {
  const map = existing ? registryEntries(existing) : new Map<string, string>()
  if (!map.size) map.set("i18n.locale", "")
  map.set("ide.experimental.ui", "true")
  map.set("switched.from.classic.to.islands", "true")
  return `${[...map.entries()].map(([key, value]) => `${key}\n${value}`).join("\n")}\n`
}

export function registryReady(existing: string | undefined) {
  if (!existing) return false
  const map = registryEntries(existing)
  return map.get("ide.experimental.ui") === "true" && map.get("switched.from.classic.to.islands") === "true"
}

export function seedConsent(
  home: string,
  config: string,
  input: { agreementVersion: string; consentVersion: string; build: string; timestamp: number },
) {
  const paths = consentPaths(home)
  const other = join(config, "options/other.xml")
  const registry = join(config, "early-access-registry.txt")
  mkdirSync(dirname(paths.options), { recursive: true })
  mkdirSync(dirname(paths.eula), { recursive: true })
  mkdirSync(dirname(other), { recursive: true })
  const existingOptions = existsSync(paths.options) ? readFileSync(paths.options, "utf8") : undefined
  const existingEula = existsSync(paths.eula) ? readFileSync(paths.eula, "utf8") : undefined
  const existingOther = existsSync(other) ? readFileSync(other, "utf8") : undefined
  const existingRegistry = existsSync(registry) ? readFileSync(registry, "utf8") : undefined
  writeFileSync(
    paths.options,
    renderConsentOptions(existingOptions, { version: input.consentVersion, timestamp: input.timestamp }),
  )
  writeFileSync(paths.eula, renderEulaPrefs(existingEula, input.agreementVersion))
  writeFileSync(other, renderOptionsOther(existingOther, input.build))
  writeFileSync(registry, renderEarlyAccessRegistry(existingRegistry))
  return { ...paths, other, registry }
}

export function consentStatePresent(home: string, config?: string, build?: string) {
  const paths = consentPaths(home)
  if (!existsSync(paths.options) || !existsSync(paths.eula)) return false
  if (!config) return true
  if (!build) return false
  const other = join(config, "options/other.xml")
  const registry = join(config, "early-access-registry.txt")
  if (!existsSync(other) || !existsSync(registry)) return false
  return optionsReady(readFileSync(other, "utf8"), build) && registryReady(readFileSync(registry, "utf8"))
}

export function seedDecisions(input: { agreementVersion: string; consentVersion: string }): ConsentDecision[] {
  return [
    {
      window: "IntelliJ IDEA User Agreement",
      action: "accept-user-agreement",
      allowlisted: true,
      method: "seed",
      version: input.agreementVersion,
    },
    {
      window: "Data Sharing",
      action: "decline-data-sharing",
      allowlisted: true,
      method: "seed",
      consentId: CONSENT_USAGE_ID,
      version: input.consentVersion,
    },
    { window: "Import Settings", action: "skip-import-settings", allowlisted: true, method: "config" },
    { window: "Welcome to IntelliJ IDEA", action: "skip-welcome", allowlisted: true, method: "config" },
    { window: "Free/Community mode", action: "select-free-mode", allowlisted: true, method: "default" },
  ]
}

function checkDecision(value: unknown): value is ConsentDecision {
  if (!record(value)) return false
  if (!text(value.window) || !text(value.action) || !ALLOWED.has(value.action)) return false
  if (value.allowlisted !== true || !text(value.method) || !METHODS.has(value.method)) return false
  return (
    (value.consentId === undefined || text(value.consentId)) && (value.version === undefined || text(value.version))
  )
}

const identity = (value: unknown): value is IdeaIdentity =>
  record(value) && text(value.version) && text(value.build) && text(value.sha)
const decisions = (value: unknown): value is ConsentDecision[] =>
  Array.isArray(value) && value.length > 0 && value.every(checkDecision)
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.length > 0 && value.every(text)

export function validateConsentMarker(raw: unknown, idea: IdeaIdentity): MarkerCheck {
  if (!record(raw)) return { valid: false, reason: "Consent marker is not an object" }
  if (raw.schema !== CONSENT_SCHEMA)
    return { valid: false, reason: `Unsupported consent marker schema: ${String(raw.schema)}` }
  if (!identity(raw.idea)) return { valid: false, reason: "Consent marker is missing IDEA identity" }
  if (raw.idea.version !== idea.version) {
    return { valid: false, reason: `IDEA version changed: marker ${raw.idea.version}, current ${idea.version}` }
  }
  if (raw.idea.build !== idea.build) {
    return { valid: false, reason: `IDEA build changed: marker ${raw.idea.build}, current ${idea.build}` }
  }
  if (raw.idea.sha !== idea.sha) {
    return { valid: false, reason: `IDEA sha changed: marker ${raw.idea.sha}, current ${idea.sha}` }
  }
  if (!decisions(raw.decisions)) {
    return { valid: false, reason: "Consent marker contains missing or non-allowlisted decisions" }
  }
  const actions = new Set(raw.decisions.map((entry) => entry.action))
  if ([...REQUIRED].some((action) => !actions.has(action))) {
    return { valid: false, reason: "Consent marker is missing required allowlisted decisions" }
  }
  const acceptedAt = raw.acceptedAt
  if (!text(acceptedAt) || Number.isNaN(Date.parse(acceptedAt))) {
    return { valid: false, reason: "Consent marker has an invalid timestamp" }
  }
  if (!strings(raw.screenshots)) {
    return { valid: false, reason: "Consent marker is missing evidence screenshots" }
  }
  return {
    valid: true,
    marker: {
      schema: CONSENT_SCHEMA,
      idea: raw.idea,
      decisions: raw.decisions,
      acceptedAt,
      screenshots: raw.screenshots,
    },
  }
}

export type ConsentAction = { action: "reuse" } | { action: "accept" } | { action: "block"; reason: string }

export function consentAction(input: { status: MarkerCheck; state: boolean; auto: boolean }): ConsentAction {
  if (input.status.valid && input.state) return { action: "reuse" }
  if (input.auto) return { action: "accept" }
  return {
    action: "block",
    reason: input.status.valid ? "Consent state files are missing" : input.status.reason,
  }
}

export type ConsentStep = { step: "wait" } | { step: "ready"; project: string } | { step: "block"; reason: string }

export function consentStep(input: { auto: boolean; hit?: string; project?: string; reason?: string }): ConsentStep {
  if (input.hit) {
    const action = classifyWindow(input.hit)
    const detail = action ? ` (${action.action}: ${action.note})` : ""
    return {
      step: "block",
      reason: input.auto
        ? `First-run dialog "${input.hit}" remained after declarative seeding${detail}`
        : `JetBrains first-run dialog detected: "${input.hit}"${detail}`,
    }
  }
  if (!input.auto && input.project) {
    return {
      step: "block",
      reason: input.reason ?? "Explicit acceptance is required before reusing consent state",
    }
  }
  if (input.auto && input.project) return { step: "ready", project: input.project }
  return { step: "wait" }
}

export function createConsentMarker(input: {
  idea: IdeaIdentity
  agreementVersion: string
  consentVersion: string
  screenshots: string[]
  acceptedAt?: string
}): ConsentMarker {
  return {
    schema: CONSENT_SCHEMA,
    idea: input.idea,
    decisions: seedDecisions({ agreementVersion: input.agreementVersion, consentVersion: input.consentVersion }),
    acceptedAt: input.acceptedAt ?? new Date().toISOString(),
    screenshots: input.screenshots,
  }
}

export function readConsentMarker(path: string): { marker?: unknown; error?: string } {
  if (!existsSync(path)) return { error: `Consent marker is missing: ${path}` }
  try {
    return { marker: JSON.parse(readFileSync(path, "utf8")) }
  } catch (err) {
    return { error: `Consent marker is unreadable: ${err instanceof Error ? err.message : String(err)}` }
  }
}

export function consentStatus(path: string, idea: IdeaIdentity): MarkerCheck {
  const loaded = readConsentMarker(path)
  if (loaded.error) return { valid: false, reason: loaded.error }
  return validateConsentMarker(loaded.marker, idea)
}

export function writeConsentMarker(path: string, marker: ConsentMarker) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(marker, null, 2)}\n`)
}

export function readIdeaIdentity(ideaDir = "/opt/idea", shaFile = "/opt/idea.sha256"): IdeaIdentity {
  const product = JSON.parse(readFileSync(join(ideaDir, "product-info.json"), "utf8")) as unknown
  if (!record(product) || !text(product.version) || !text(product.buildNumber)) {
    throw new Error("Invalid IDEA product-info.json")
  }
  if (!existsSync(shaFile)) throw new Error(`Missing IDEA digest file: ${shaFile}`)
  const sha = readFileSync(shaFile, "utf8").trim()
  if (!sha) throw new Error(`Empty IDEA digest file: ${shaFile}`)
  return { version: product.version, build: product.buildNumber, sha }
}

function copy(source: string, target: string) {
  mkdirSync(dirname(target), { recursive: true })
  copyFileSync(source, target)
}

export function propagateConsent(home: string, session: { home: string; data?: string }) {
  const source = consentPaths(home)
  if (!existsSync(source.options) || !existsSync(source.eula)) {
    throw new Error("Consent state is missing; run consent --auto with explicit acceptance")
  }
  const target = consentPaths(session.home)
  const files = [target.options, target.eula]
  copy(source.options, target.options)
  copy(source.eula, target.eula)
  if (session.data) {
    const data = join(session.data, "JetBrains/consentOptions/accepted")
    copy(source.options, data)
    files.push(data)
  }
  return files
}

export function sessionVmOptions(home: string, source?: string) {
  const lines = source?.trimEnd() ? source.trimEnd().split(/\r?\n/) : []
  const updated = lines.map((line) => (line.startsWith("-Duser.home=") ? `-Duser.home=${home}` : line))
  if (!updated.some((line) => line.startsWith("-Duser.home="))) updated.push(`-Duser.home=${home}`)
  return `${updated.join("\n")}\n`
}

export function projectWindow(titles: string[], directory: string) {
  const name = basename(directory).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const pattern = new RegExp(`^${name}(?:$|\\s|[-–—:])`)
  return titles.find((title) => pattern.test(title.trim()))
}
