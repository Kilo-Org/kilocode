export * as KiloPermissionPolicy from "./permission-policy.js"

import { Option, Schema } from "effect"
import { createHash } from "node:crypto"
import { readBoundedJson } from "./bounded-json.js"
import { type Edition, invocation, spellings } from "./powershell.js"

export { spellings }

// Cloud c791e5778d2ae7785270b6276838ac4fff356682:
// packages/web-shared/src/lib/organizations/group-policies/permission-policy/{named-policy,permission-policy}.schema.ts
// packages/web-shared/src/lib/organizations/group-policies/permission-policy/policy-v2.md
const VERSION = 2
const AGE = 300
const BYTES = 256 * 1024
const LAYERS = 202 // All OS plus the matching OS for each group or default policy.
const utf8 = new TextEncoder()
const size = (value: unknown) => utf8.encode(JSON.stringify(value)).length

const GUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/

const action = Schema.Literals(["allow", "ask", "deny"])
const pattern = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(512),
  Schema.makeFilter((value: string) => (/\S/.test(value) && !/\p{Cc}/u.test(value)) || "Invalid pattern"),
)
const rule = Schema.Struct({ pattern, action })
const rules = Schema.Array(rule).check(Schema.isMaxLength(100))
const remote = pattern.check(
  Schema.makeFilter((value: string) => {
    const parts = /^(https?:\/\/[^/?#@*\\\s]+)(\/[A-Za-z0-9._~!$&'()*+,;=:@/%-]*)?$/i.exec(value)
    const origin = parts?.at(1)
    const path = parts?.at(2) ?? "/"
    if (!origin || origin.endsWith(":") || /%(?![\da-f]{2})/i.test(value) || /\/(?:\.|%2e){1,2}(?=\/|$)/i.test(path)) {
      return "Invalid remote URL pattern"
    }
    const url = URL.parse(origin)
    return (!!url && !url.hostname.includes("*")) || "Invalid remote URL pattern"
  }),
)
const tools = Schema.Record(
  Schema.String,
  Schema.Union([action, Schema.Struct({ rules, fallback: Schema.optionalKey(action) })]),
).check(
  Schema.makeFilter((value: Readonly<Record<string, unknown>>) => {
    const keys = Object.keys(value)
    return (
      (keys.length <= 100 &&
        keys.every((key) => key.length >= 1 && key.length <= 128 && !/[^A-Za-z0-9_.*:-]/.test(key)) &&
        !Object.hasOwn(value, "__proto__") &&
        (value.bash === undefined || typeof value.bash === "string")) ||
      "Invalid tools"
    )
  }),
)
const shell = Schema.Struct({
  allowed_shells: Schema.Array(Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]{0,31}$/))).check(
    Schema.isMaxLength(16),
    Schema.makeFilter((ids: readonly string[]) => new Set(ids).size === ids.length || "Duplicate shell identifier"),
  ),
  fallback: action,
  rules,
})
const mcpTools = Schema.Struct({
  fallback: action,
  rules: Schema.Array(
    Schema.Struct({ pattern, action, server: Schema.optionalKey(Schema.Struct({ url: remote })) }),
  ).check(Schema.isMaxLength(100)),
})
const customTools = Schema.Struct({
  fallback: action,
  rules: Schema.Array(
    Schema.Struct({ pattern, action, source: Schema.optionalKey(Schema.Literals(["plugin", "project"])) }),
  ).check(Schema.isMaxLength(100)),
})
const layer = Schema.Struct({
  schema_version: Schema.Literal(VERSION),
  unrestricted_mode: Schema.optionalKey(Schema.Literals(["allow", "deny"])),
  tools: Schema.optionalKey(tools),
  shell: Schema.optionalKey(shell),
  mcp_tools: Schema.optionalKey(mcpTools),
  custom_tools: Schema.optionalKey(customTools),
}).check(Schema.makeFilter((value: unknown) => size(value) <= 32 * 1024 || "Policy layer too large"))

const configuration = Schema.Struct({
  disable_auto_approve: Schema.optionalKey(Schema.Literal(true)),
  disable_telemetry: Schema.optionalKey(Schema.Literal(true)),
  hide_session_dollar_values: Schema.optionalKey(Schema.Literal(true)),
  disable_client_byok: Schema.optionalKey(Schema.Literal(true)),
}).check(
  Schema.makeFilter(
    (value: Readonly<Record<string, unknown>>) => Object.values(value).includes(true) || "Expected at least one true flag",
  ),
)
const os = Schema.Literals(["linux", "macos", "windows", "other"])
const organization = Schema.String.check(Schema.isPattern(GUID))
const envelope = {
  organization_id: organization,
  revision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  max_age_seconds: Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(AGE)),
} as const

export const MemberPolicySchema = Schema.Union([
  // `Struct({})` alone passes excess keys through, so the emptiness of a disabled policy is checked explicitly.
  Schema.Struct({
    ...envelope,
    schema_version: Schema.Literal(1),
    managed: Schema.Literal(false),
    policy: Schema.Struct({}).check(
      Schema.makeFilter((value: object) => Object.keys(value).length === 0 || "Disabled policy must be empty"),
    ),
  }),
  Schema.Struct({
    ...envelope,
    schema_version: Schema.Literal(VERSION),
    managed: Schema.Literal(true),
    policy: Schema.Struct({
      agent_permissions: Schema.optionalKey(
        Schema.Struct({
          layers: Schema.Array(layer).check(Schema.isMinLength(1), Schema.isMaxLength(LAYERS)),
        }),
      ),
      client_configuration: Schema.optionalKey(configuration),
    }),
  }),
]).check(Schema.makeFilter((value: unknown) => size(value) <= BYTES || "Policy too large"))

export type MemberPolicy = typeof MemberPolicySchema.Type
export type PolicyAction = typeof action.Type
export type PolicyLayer = typeof layer.Type
export type ClientConfiguration = typeof configuration.Type
// `bash`, `zsh`, `sh`, `dash` and `ksh` keep their own identifier so a policy listing one never matches another.
// PowerShell carries the edition whose stock alias table the evaluation may resolve through.
export type PolicyShell = {
  readonly commands: readonly string[]
  readonly uncertain: boolean
  readonly name?: string
} & ({ readonly kind: "bash" | "zsh" | "sh" | "dash" | "ksh" | "unsupported" } | { readonly kind: "powershell"; readonly edition: Edition })

const strict = { onExcessProperty: "error" } as const
const decodePolicy = Schema.decodeUnknownOption(MemberPolicySchema, strict)
const decodeOrganization = Schema.decodeUnknownOption(organization)
const decodeOs = Schema.decodeUnknownOption(os)

/** Strictly parse a member policy document; `undefined` rejects unknown keys, future versions, and oversize input. */
export function parse(value: unknown): MemberPolicy | undefined {
  return Option.getOrUndefined(decodePolicy(value))
}

export type PolicyMatch = (input: string, pattern: string) => boolean
type Rule = (typeof rules.Type)[number]

function restrict(a: PolicyAction | undefined, b: PolicyAction | undefined): PolicyAction | undefined {
  if (a === "deny" || b === "deny") return "deny"
  if (a === "ask" || b === "ask") return "ask"
  return a ?? b
}

function evaluate(list: readonly Rule[], input: string, match: PolicyMatch, fallback?: PolicyAction) {
  return list.findLast((rule) => match(input, rule.pattern))?.action ?? fallback
}

function resource(tool: string, input: string) {
  if (tool !== "webfetch" || !/^https?:\/\//i.test(input)) return input
  const url = URL.parse(input)
  return url ? `${url.host}${url.pathname}${url.search}` : input
}

function enforceable(policy: MemberPolicy) {
  // Shell rules are enforced here; the tool-category evaluators ship later.
  return (
    !policy.managed || !policy.policy.agent_permissions?.layers.some((layer) => layer.mcp_tools || layer.custom_tools)
  )
}

// Unlike resource globs, shell arguments are case-sensitive even on Windows.
// A wildcard can cross the command boundary, so fold by input position, not pattern token.
function glob(input: string, pattern: string, fold: number) {
  let pos = 0
  let star = -1
  let retry = 0
  for (let i = 0; i < input.length; ) {
    const token = pattern.charAt(pos)
    if (token === "*") {
      star = pos++
      retry = i
      continue
    }
    const char = input.charAt(i)
    if (token === "?" || token === char || (i < fold && token.toLowerCase() === char.toLowerCase())) {
      pos++
      i++
      continue
    }
    if (star < 0) return false
    pos = star + 1
    i = ++retry
  }
  // Kilo's final " *" also matches a command with no arguments.
  return /^\**(?: \*)?$/.test(pattern.slice(pos))
}

type Word = { readonly start: number; readonly end: number; readonly raw: string; readonly value: string }

// Reads the next shell word for command recognition only: quotes and escapes decode into one word.
function word(input: string, from: number): Word | undefined {
  let index = from
  while (index < input.length && /\s/.test(input[index]!)) index++
  if (index >= input.length) return undefined
  const start = index
  let value = ""
  while (index < input.length && !/\s/.test(input[index]!)) {
    const char = input[index]!
    if (char === "\\" && index + 1 < input.length) {
      value += input[index + 1]
      index += 2
      continue
    }
    if (char === "'") {
      const close = input.indexOf("'", index + 1)
      if (close < 0) {
        const end = input.length
        return { start, end, raw: input.slice(start, end), value: value + input.slice(index + 1) }
      }
      value += input.slice(index + 1, close)
      index = close + 1
      continue
    }
    if (char === '"') {
      index++
      while (index < input.length && input[index] !== '"') {
        const escaped = input[index] === "\\" ? input[index + 1] : undefined
        if (escaped !== undefined && '"\\$`\n'.includes(escaped)) {
          value += escaped
          index += 2
          continue
        }
        value += input[index]
        index++
      }
      if (index < input.length) index++
      continue
    }
    value += char
    index++
  }
  return { start, end: index, raw: input.slice(start, index), value }
}

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*(?:\[[^\]]*\])?\+?=/
const PREFACE = new Set(["!", "-", "command", "builtin", "exec", "time", "env", "coproc", "noglob", "nocorrect"])
const REDIRECT = /^(?:\d+)?(?:&>>|&>|>>|>\||<<<|<<|<>|>&|<&|>|<)/
const REDIRECT_ONLY = /^(?:\d+)?(?:&>>|&>|>>|>\||<<<|<<|<>|>&|<&|>|<)$/

type Step = "next" | "operand" | false

// Reads option words after a precommand wrapper. `next` keeps reading options, `operand` also consumes the
// following word, and `false` stops unwrapping because the wrapper's behavior is not understood.
function options(input: string, from: number, handle: (option: Word) => Step): number | undefined {
  let index = from
  while (true) {
    const option = word(input, index)
    if (!option || !option.value.startsWith("-") || option.value === "-") return index
    index = option.end
    if (option.value === "--") return index
    const step = handle(option)
    if (step === false) return undefined
    if (step !== "operand") continue
    const operand = word(input, index)
    if (!operand) return undefined
    index = operand.end
  }
}

function execOption(option: string): Step {
  for (let cursor = 1; cursor < option.length; cursor++) {
    const flag = option[cursor]!
    if (flag === "c" || flag === "l") continue
    if (flag === "a") return cursor === option.length - 1 ? "operand" : "next"
    return false
  }
  return "next"
}

const OPTIONS: Readonly<Record<string, (input: string, from: number) => number | undefined>> = {
  command: (input, from) =>
    options(input, from, (option) => (/^-[pvV]+$/.test(option.value) && !/[vV]/.test(option.value) ? "next" : false)),
  exec: (input, from) => options(input, from, (option) => execOption(option.value)),
  time: (input, from) => options(input, from, (option) => (/^-p+$/.test(option.value) ? "next" : false)),
}

type EnvOptions = { readonly index: number; readonly split?: string }

function nextValue(input: string, index: number) {
  const next = word(input, index)
  return next ? { value: next.value, end: next.end } : undefined
}

function envLong(input: string, option: string, index: number): EnvOptions | undefined {
  if (option === "--ignore-environment" || option === "--null" || option === "--debug") return { index }
  if (/^--(?:chdir|unset)=/.test(option)) return { index }
  if (option === "--chdir" || option === "--unset") {
    const next = nextValue(input, index)
    return next ? { index: next.end } : undefined
  }
  if (option === "--split-string") {
    const next = nextValue(input, index)
    return next ? { index: next.end, split: next.value } : undefined
  }
  if (option.startsWith("--split-string=")) return { index, split: option.slice("--split-string=".length) }
  return undefined
}

function envShort(input: string, option: string, index: number): EnvOptions | undefined {
  let cursor = 1
  while (cursor < option.length) {
    const flag = option[cursor]!
    if (flag === "i" || flag === "0" || flag === "v") {
      cursor++
      continue
    }
    if (flag === "S") {
      if (cursor < option.length - 1) return { index, split: option.slice(cursor + 1) }
      const next = nextValue(input, index)
      return next ? { index: next.end, split: next.value } : undefined
    }
    if (flag === "C" || flag === "u") {
      if (cursor < option.length - 1) return { index }
      const next = nextValue(input, index)
      return next ? { index: next.end } : undefined
    }
    return undefined
  }
  return { index }
}

function envOption(input: string, option: Word, index: number): EnvOptions | undefined {
  if (option.value.startsWith("--")) return envLong(input, option.value, index)
  return envShort(input, option.value, index)
}

function envAssignments(input: string, from: number) {
  let index = from
  while (true) {
    const next = word(input, index)
    if (!next || !ASSIGNMENT.test(next.value)) return index
    index = next.end
  }
}

function envPrefix(input: string, from: number): EnvOptions | undefined {
  let index = from
  let split: string | undefined
  while (true) {
    const option = word(input, index)
    if (!option || !option.value.startsWith("-") || option.value === "-") return { index, split }
    index = option.end
    if (option.value === "--") return { index, split }
    const parsed = envOption(input, option, index)
    if (parsed === undefined) return undefined
    index = parsed.index
    if (parsed.split !== undefined) split = parsed.split
  }
}

function decodeWords(input: string, from: number): string | undefined {
  const values: string[] = []
  let index = from
  while (true) {
    const next = word(input, index)
    if (!next) break
    values.push(next.value)
    index = next.end
  }
  return values.length > 0 ? values.join(" ") : undefined
}

/**
 * The decoded command text after leading assignments, redirections and precommand wrappers, or undefined when the
 * command cannot be determined safely. A `command -v`/`-V` lookup names a command without executing it, so it keeps
 * its wrapper.
 */
function effective(input: string, depth = 0): string | undefined {
  if (depth > 8) return undefined
  let index = 0
  while (true) {
    const next = word(input, index)
    if (!next) return undefined
    const redirecting = REDIRECT.test(next.raw)
    if (ASSIGNMENT.test(next.raw) || redirecting) {
      index = next.end
      if (redirecting && REDIRECT_ONLY.test(next.raw)) {
        const target = word(input, index)
        if (!target) return undefined
        index = target.end
      }
      continue
    }
    if (!PREFACE.has(next.value)) return decodeWords(input, next.start)
    index = next.end
    if (next.value === "env") {
      const env = envPrefix(input, index)
      if (!env) return undefined
      if (env.split !== undefined) return effective(`env ${env.split} ${input.slice(env.index)}`, depth + 1)
      index = envAssignments(input, env.index)
      continue
    }
    const handler = OPTIONS[next.value]
    if (!handler) continue
    const end = handler(input, index)
    if (end === undefined) return undefined
    index = end
  }
}

function shellDecision(block: PolicyLayer["shell"], shell: PolicyShell | undefined): PolicyAction | undefined {
  if (!block) return undefined
  if (!shell || shell.kind === "unsupported") return "deny"
  if (!block.allowed_shells.includes(shell.kind)) return "deny"
  const uncertain = shell.uncertain || !shell.commands.length
  const decisions = shell.commands.map((command) => {
    const action = (text: string, fold: number) =>
      evaluate(block.rules, text, (value, pattern) => glob(value, pattern.replaceAll("\\", "/"), fold))
    const raw = command.replaceAll("\\", "/")
    if (shell.kind !== "powershell") {
      const normalized = effective(command)?.replaceAll("\\", "/")
      const result =
        normalized === undefined || normalized === raw
          ? action(raw, 0)
          : restrict(action(raw, 0), action(normalized, 0))
      return result ?? block.fallback
    }
    const parsed = invocation(command)
    const text = parsed.text.replaceAll("\\", "/")
    const args = parsed.args.replaceAll("\\", "/")
    const names = spellings(parsed.name, shell.edition)
    if (names) {
      // Each spelling has its own last match. An unmatched sibling must not
      // introduce a fallback that overrides an explicit rule.
      const result = names.reduce<PolicyAction | undefined>(
        (value, key) => restrict(value, action(key.replaceAll("\\", "/") + args, key.length)),
        action(raw, 0),
      )
      return result ?? block.fallback
    }
    const literal = restrict(action(raw, 0), action(text, 0)) ?? block.fallback
    if (!/^(?:\w[\w.-]*\\)?[a-z]\w*-\w+$/i.test(parsed.name)) return literal
    // An unknown Verb-Noun may be a case-sensitive native executable or a cmdlet.
    // Neither interpretation may grant access that the other would refuse.
    return restrict(literal, action(text, parsed.name.length) ?? block.fallback)
  })
  if (uncertain) return decisions.includes("deny") || block.fallback === "deny" ? "deny" : "ask"
  return decisions.reduce<PolicyAction | undefined>((value, next) => restrict(value, next), undefined) ?? block.fallback
}

export function decide(
  policy: MemberPolicy,
  input: { tool: string; resources?: readonly string[]; shell?: PolicyShell },
  match: PolicyMatch,
): PolicyAction | undefined {
  if (!policy.managed) return undefined
  if (!enforceable(policy)) return "deny"
  const resources = input.resources?.map((value) => resource(input.tool, value)) ?? []
  const shellTool = input.tool === "bash" || input.tool === "shell"
  let decision: PolicyAction | undefined
  for (const layer of policy.policy.agent_permissions?.layers ?? []) {
    const value = layer.tools && Object.hasOwn(layer.tools, input.tool) ? layer.tools[input.tool] : undefined
    // `tools.bash` may carry a scalar shell decision but never resource rules.
    if (typeof value === "string") decision = restrict(decision, value)
    if (typeof value === "object" && !shellTool) {
      if (!resources.length) decision = restrict(decision, value.fallback)
      for (const path of resources) decision = restrict(decision, evaluate(value.rules, path, match, value.fallback))
    }
    if (shellTool) decision = restrict(decision, shellDecision(layer.shell, input.shell))
    if (decision === "deny") return decision
  }
  return decision
}

export function unrestricted(policy: MemberPolicy): boolean {
  return !policy.managed || !policy.policy.agent_permissions?.layers.some((layer) => layer.unrestricted_mode === "deny")
}

// A single strong quoted HTTP entity-tag. Treat the opaque value as uninterpreted.
const etag = Schema.String.check(Schema.isPattern(/^"[\x21\x23-\x7e\u0080-\u00ff]*"$/))
const entry = Schema.Struct({
  policy: MemberPolicySchema,
  etag,
  validatedAt: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
})
const cached = Schema.Struct({
  policy: MemberPolicySchema,
  etag,
  validatedAt: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  stale: Schema.optionalKey(Schema.Literal(true)),
})
const decodeEtag = Schema.decodeUnknownOption(etag)
const decodeCached = Schema.decodeUnknownOption(cached, strict)

export type PolicyEntry = typeof entry.Type
type Cached = typeof cached.Type
/** The caller must prove that this exact bearer belongs to the selected account. */
export interface PolicyScope {
  readonly origin: string
  readonly organization: string
  readonly account: string
  readonly token: string
  readonly os: typeof os.Type
  /** A verified managed account version, stable across access token rotation. */
  readonly grantVersion?: string
}
export type PolicyResult =
  | { status: "ok"; entry: PolicyEntry }
  | { status: "unavailable"; reason: "unsupported-version" | "authorization" | "invalid-response" | "transport" }

export interface PolicyClientOptions {
  /** Trusted persistence for opaque scope keys. Write each complete entry atomically. */
  readonly storage?: { read(key: string): Promise<unknown>; write(key: string, entry: Cached): Promise<void> }
  readonly fetch?: (url: URL, init: RequestInit) => Promise<Response>
  readonly now?: () => number
  /** Optional lower freshness ceiling in milliseconds. */
  readonly maxAge?: number
  readonly timeout?: number
}

export type PolicyCurrent = () => Promise<boolean>
export interface PolicyClient {
  get(scope: PolicyScope, current?: PolicyCurrent, refresh?: boolean): Promise<PolicyResult>
}

type Flight = { refresh: boolean; checks: Set<PolicyCurrent>; result: Promise<PolicyResult> }
const unchecked = () => Promise.resolve(true)

const unavailable = (reason: Extract<PolicyResult, { status: "unavailable" }>["reason"]): PolicyResult => ({
  status: "unavailable",
  reason,
})

function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null && key in value
    ? (value as Record<string, unknown>)[key]
    : undefined
}

function incompatible(value: unknown, expected: number) {
  const version = field(value, "schema_version")
  return typeof version === "number" && Number.isInteger(version) && version !== expected
}

function incompatibleLayer(value: unknown) {
  const layers = field(field(field(value, "policy"), "agent_permissions"), "layers")
  return Array.isArray(layers) && layers.some((layer) => incompatible(layer, VERSION))
}

function parseBody(text: string): unknown {
  const data: unknown = JSON.parse(text)
  // JSON.parse validates syntax, but overwrites duplicates. Track keys per object in the original text.
  const objects: Set<string>[] = []
  for (const [token, property] of text.matchAll(/"(?:[^"\\]|\\.)*"(\s*:)?|[{}]/g)) {
    if (token === "{") objects.push(new Set())
    if (token === "}") objects.pop()
    if (!property) continue
    const keys = objects.at(-1)
    const key: unknown = JSON.parse(token.slice(0, -property.length))
    if (!keys || typeof key !== "string" || keys.has(key)) return undefined
    keys.add(key)
  }
  return data
}

export function createPolicyClient(opts: PolicyClientOptions = {}): PolicyClient {
  const fetcher = opts.fetch ?? globalThis.fetch
  const now = opts.now ?? Date.now
  const age = Math.max(0, opts.maxAge ?? AGE * 1000)
  const cells = new Map<string, Cached>()
  const flights = new Map<string, Flight>()

  function remember(key: string, value: Cached) {
    cells.delete(key)
    cells.set(key, value)
    if (cells.size > 32) {
      const first = cells.keys().next()
      if (!first.done) cells.delete(first.value)
    }
  }

  async function disk(key: string, org: string, persistent: boolean) {
    if (!persistent) return undefined
    const value = await opts.storage?.read(key).catch(() => undefined)
    const parsed = decodeCached(value)
    return Option.isSome(parsed) && parsed.value.policy.organization_id.toLowerCase() === org ? parsed.value : undefined
  }

  async function servePrior(
    key: string,
    prior: Cached,
    time: number,
    persistent: boolean,
    refresh: boolean,
  ): Promise<PolicyResult | undefined> {
    if (refresh) {
      // Keep the validator but do not serve this representation again without revalidation.
      const stale = { ...prior, stale: true } as const
      remember(key, stale)
      if (persistent) await opts.storage?.write(key, stale).catch(() => undefined)
      return undefined
    }
    if (prior.stale || time - prior.validatedAt >= Math.min(age, prior.policy.max_age_seconds * 1000)) return undefined
    remember(key, prior)
    return { status: "ok", entry: prior }
  }

  function responseFailure(response: Response): PolicyResult | undefined {
    if (!response.redirected && (response.status === 200 || response.status === 304)) return undefined
    void response.body?.cancel().catch(() => undefined)
    if (response.redirected) return unavailable("invalid-response")
    if (response.status === 401 || response.status === 403) return unavailable("authorization")
    return unavailable(response.status >= 500 ? "transport" : "invalid-response")
  }

  async function responsePolicy(response: Response, prior: Cached | undefined, tag: string | null, org: string) {
    if (response.status === 304) {
      void response.body?.cancel().catch(() => undefined)
      return prior && tag === prior.etag && !response.body ? prior.policy : undefined
    }
    if (Option.isNone(decodeEtag(tag))) {
      void response.body?.cancel().catch(() => undefined)
      return undefined
    }
    const data = await readBoundedJson(response, BYTES, parseBody)
    const managed = field(data, "managed")
    if (typeof managed === "boolean" && incompatible(data, managed ? VERSION : 1)) {
      return "unsupported-version" as const
    }
    const parsed = decodePolicy(data)
    if (Option.isNone(parsed)) {
      if (managed === true && incompatibleLayer(data)) return "unsupported-version" as const
      return undefined
    }
    return parsed.value.organization_id.toLowerCase() === org ? parsed.value : undefined
  }

  async function checksPass(checks: Flight["checks"]) {
    if (checks.has(unchecked)) return true
    const valid = await Promise.all(Array.from(checks, (check) => check().catch(() => false)))
    return valid.some(Boolean)
  }

  function policyHeaders(token: string, prior: Cached | undefined) {
    const headers = new Headers({
      authorization: `Bearer ${token}`,
      accept: "application/vnd.kilo.permission-policy+json, application/json",
    })
    if (prior) headers.set("if-none-match", prior.etag)
    return headers
  }

  async function commit(key: string, fresh: Cached, checks: Flight["checks"], persistent: boolean) {
    // A refresh must still have a caller in the scope that requested it.
    if (!(await checksPass(checks))) return unavailable("transport")
    remember(key, fresh)
    if (persistent) await opts.storage?.write(key, fresh).catch(() => undefined)
    return { status: "ok", entry: fresh } satisfies PolicyResult
  }

  async function load(
    key: string,
    org: string,
    url: URL,
    token: string,
    checks: Flight["checks"],
    persistent: boolean,
    refresh: boolean,
  ): Promise<PolicyResult> {
    try {
      const saved = cells.get(key) ?? (await disk(key, org, persistent))
      const time = now()
      const prior = saved && saved.validatedAt <= time ? saved : undefined
      if (prior) {
        const served = await servePrior(key, prior, time, persistent, refresh)
        if (served) return served
      }
      const response = await fetcher(url, {
        method: "GET",
        headers: policyHeaders(token, prior),
        redirect: "manual",
        signal: AbortSignal.timeout(opts.timeout ?? 10_000),
      })
      const failure = responseFailure(response)
      if (failure) return failure
      const tag = response.headers.get("etag")
      const policy = await responsePolicy(response, prior, tag, org)
      if (policy === "unsupported-version") return unavailable(policy)
      if (!policy || tag === null) return unavailable("invalid-response")
      return commit(key, { policy, etag: tag, validatedAt: now() }, checks, persistent)
    } catch {
      return unavailable("transport")
    }
  }

  return {
    /** `refresh` skips the TTL for this scope. `current` guards commits; callers must still recheck scope before use. */
    async get(scope: PolicyScope, current: PolicyCurrent = unchecked, refresh = false): Promise<PolicyResult> {
      const origin = URL.parse(scope.origin)
      if (
        !origin ||
        !["http:", "https:"].includes(origin.protocol) ||
        origin.username ||
        origin.password ||
        origin.pathname !== "/" ||
        origin.search ||
        origin.hash ||
        Option.isNone(decodeOrganization(scope.organization)) ||
        Option.isNone(decodeOs(scope.os)) ||
        !scope.account ||
        !scope.token ||
        scope.grantVersion === ""
      ) {
        return unavailable("invalid-response")
      }
      const org = scope.organization.toLowerCase()
      const url = new URL(`/api/organizations/${org}/policy/permission`, origin)
      url.searchParams.set("os", scope.os)
      // Managed selections use a bounded in-memory cache; account changes need no disk cleanup.
      const persistent = scope.grantVersion === undefined
      const key = createHash("sha256")
        .update(
          JSON.stringify(
            persistent
              ? [origin.origin, org, scope.account, scope.token, scope.os]
              : [origin.origin, org, scope.account, scope.grantVersion, scope.os, "managed"],
          ),
        )
        .digest("hex")
      while (true) {
        const pending = flights.get(key)
        if (!pending) break
        if (!refresh || pending.refresh) {
          pending.checks.add(current)
          return pending.result
        }
        await pending.result
      }
      const checks = new Set([current])
      const result = load(key, org, url, scope.token, checks, persistent, refresh).finally(() => flights.delete(key))
      flights.set(key, { checks, result, refresh })
      return result
    },
  }
}
