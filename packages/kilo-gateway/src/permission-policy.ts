import { createHash } from "node:crypto"
import { z } from "zod"
import { readBoundedJson } from "./api/bounded-json.js"
import { type Edition, spellings } from "./powershell.js"

export { spellings }

// Cloud c791e5778d2ae7785270b6276838ac4fff356682: packages/web-shared/src/lib/organizations/group-policies/permission-policy/policy-v2.md
const VERSION = 2
const AGE = 300
const BYTES = 256 * 1024
const LAYERS = 202 // All OS plus the matching OS for each group or default policy.
const utf8 = new TextEncoder()
const size = (value: unknown) => utf8.encode(JSON.stringify(value)).length

const action = z.enum(["allow", "ask", "deny"])
const pattern = z
  .string()
  .min(1)
  .max(512)
  .regex(/\S/)
  .refine((value) => !/\p{Cc}/u.test(value))
const rule = z.strictObject({ pattern, action })
const rules = z.array(rule).max(100)
const remote = pattern.refine((value) => {
  const parts = /^(https?:\/\/[^/?#@*\\\s]+)(\/[A-Za-z0-9._~!$&'()*+,;=:@/%-]*)?$/i.exec(value)
  const origin = parts?.at(1)
  const path = parts?.at(2) ?? "/"
  if (!origin || origin.endsWith(":") || /%(?![\da-f]{2})/i.test(value) || /\/(?:\.|%2e){1,2}(?=\/|$)/i.test(path)) {
    return false
  }
  const url = URL.parse(origin)
  return !!url && !url.hostname.includes("*")
})
const permissions = z
  .strictObject({
    schema_version: z.literal(VERSION),
    unrestricted_mode: z.enum(["allow", "deny"]).optional(),
    tools: z
      .unknown()
      // Zod's record parser drops this key; reject it before parsing instead.
      .refine((value) => typeof value !== "object" || value === null || !Object.hasOwn(value, "__proto__"))
      .pipe(
        z.record(
          z
            .string()
            .min(1)
            .max(128)
            .refine((key) => !/[^A-Za-z0-9_.*:-]/.test(key)),
          z.union([action, z.strictObject({ rules, fallback: action.optional() })]),
        ),
      )
      .refine((tools) => Object.keys(tools).length <= 100)
      .refine((tools) => !Object.hasOwn(tools, "bash") || typeof tools.bash === "string")
      .optional(),
    shell: z
      .strictObject({
        allowed_shells: z
          .array(z.string().regex(/^[a-z][a-z0-9-]{0,31}$/))
          .max(16)
          .refine((ids) => new Set(ids).size === ids.length),
        fallback: action,
        rules,
      })
      .optional(),
    mcp_tools: z
      .strictObject({
        fallback: action,
        rules: z.array(rule.extend({ server: z.strictObject({ url: remote }).optional() })).max(100),
      })
      .optional(),
    custom_tools: z
      .strictObject({
        fallback: action,
        rules: z.array(rule.extend({ source: z.enum(["plugin", "project"]).optional() })).max(100),
      })
      .optional(),
  })
  .refine((data) => size(data) <= 32 * 1024)

const configuration = z
  .strictObject({
    disable_auto_approve: z.literal(true).optional(),
    disable_telemetry: z.literal(true).optional(),
    hide_session_dollar_values: z.literal(true).optional(),
    disable_client_byok: z.literal(true).optional(),
  })
  .refine((flags) => Object.values(flags).includes(true))
const os = z.enum(["linux", "macos", "windows", "other"])
const organization = z.guid()
const envelope = z.strictObject({
  organization_id: organization,
  revision: z.int().nonnegative(),
  max_age_seconds: z.int().positive().max(AGE),
})

export const MemberPolicySchema = z
  .discriminatedUnion("managed", [
    envelope.extend({ schema_version: z.literal(1), managed: z.literal(false), policy: z.strictObject({}) }),
    envelope.extend({
      schema_version: z.literal(VERSION),
      managed: z.literal(true),
      policy: z.strictObject({
        agent_permissions: z.strictObject({ layers: z.array(permissions).min(1).max(LAYERS) }).optional(),
        client_configuration: configuration.optional(),
      }),
    }),
  ])
  .refine((data) => size(data) <= BYTES)

export type MemberPolicy = z.infer<typeof MemberPolicySchema>
export type PolicyAction = z.infer<typeof action>
/** Private call-site identity. Resource tools supply one server-scoped key per target. */
export type PolicyTool =
  | { kind: "mcp"; key: string; url?: string }
  | { kind: "custom"; key: string; source?: "plugin" | "project" }
export type PolicyShell = {
  commands: readonly string[]
  uncertain: boolean
  name?: string
} & ({ kind: "bash" | "dash" | "ksh" | "sh" | "zsh" | "unsupported" } | { kind: "powershell"; edition: Edition })
export type PolicyDenial =
  | { reason: "rule" | "fallback"; subject: "command" | "tool" }
  | { reason: "shell"; subject: "shell" }
export type PolicyDecision = { action: PolicyAction | undefined; denial?: PolicyDenial }

type Match = (input: string, pattern: string) => boolean
type Rule = z.infer<typeof rules>[number]
type PolicyBlock = z.infer<typeof permissions>

function restrict(a: PolicyAction | undefined, b: PolicyAction | undefined): PolicyAction | undefined {
  if (a === "deny" || b === "deny") return "deny"
  if (a === "ask" || b === "ask") return "ask"
  return a ?? b
}

const rank = { fallback: 0, rule: 1, shell: 2 } as const

function mark(action: PolicyAction | undefined, denial?: PolicyDenial): PolicyDecision {
  return { action, ...(action === "deny" && denial ? { denial } : {}) }
}

function merge(a: PolicyDecision, b: PolicyDecision): PolicyDecision {
  const action = restrict(a.action, b.action)
  if (action !== "deny") return { action }
  const left = a.action === "deny" ? a.denial : undefined
  const right = b.action === "deny" ? b.denial : undefined
  const denial = !left || (right && rank[right.reason] > rank[left.reason]) ? right : left
  return { action, ...(denial ? { denial } : {}) }
}

function evaluate(
  rules: Rule[],
  input: string,
  match: Match,
  fallback: PolicyAction | undefined,
  subject: "command" | "tool",
) {
  const rule = rules.findLast((rule) => match(input, rule.pattern))
  return rule ? mark(rule.action, { reason: "rule", subject }) : mark(fallback, { reason: "fallback", subject })
}

function resource(tool: string, input: string) {
  if (tool !== "webfetch" || !/^https?:\/\//i.test(input)) return input
  const url = URL.parse(input)
  return url ? `${url.host}${url.pathname}${url.search}` : input
}

// Unlike resource globs, tool names, URL paths and shell arguments are case-sensitive even on Windows.
// A wildcard can cross the command boundary, so fold by input position, not pattern token.
function glob(input: string, pattern: string, fold?: number) {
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
    if (token === "?" || token === char || (i < (fold ?? 0) && token.toLowerCase() === char.toLowerCase())) {
      pos++
      i++
      continue
    }
    if (star < 0) return false
    pos = star + 1
    i = ++retry
  }
  // Kilo's final " *" also matches a command with no arguments.
  return (fold === undefined ? /^\**$/ : /^\**(?: \*)?$/).test(pattern.slice(pos))
}

function endpoint(value?: string) {
  // URL parsing alone can discard empty credentials, malformed separators or whitespace.
  if (!value || /[\\\s?#\p{Cc}]|%(?![\da-f]{2})/iu.test(value)) return null
  const authority = /^https?:\/\/([^/@*]+)(?:\/|$)/i.exec(value)?.at(1)
  if (!authority || authority.endsWith(":")) return null
  return URL.parse(value)
}

function category(layer: PolicyBlock, origin: PolicyTool) {
  if (origin.kind === "custom") {
    const block = layer.custom_tools
    if (!block) return mark(undefined)
    const rule = block.rules.findLast(
      (rule) => (!rule.source || rule.source === origin.source) && glob(origin.key, rule.pattern),
    )
    return rule
      ? mark(rule.action, { reason: "rule", subject: "tool" })
      : mark(block.fallback, { reason: "fallback", subject: "tool" })
  }
  const block = layer.mcp_tools
  if (!block) return mark(undefined)
  const url = endpoint(origin.url)
  const rule = block.rules.findLast((rule) => {
    if (!glob(origin.key, rule.pattern)) return false
    if (!rule.server) return true
    if (!url) return false
    const pattern = new URL(rule.server.url)
    return url.origin === pattern.origin && glob(url.pathname, pattern.pathname)
  })
  return rule
    ? mark(rule.action, { reason: "rule", subject: "tool" })
    : mark(block.fallback, { reason: "fallback", subject: "tool" })
}

function shellDecision(block: PolicyBlock["shell"], shell: PolicyShell | undefined): PolicyDecision {
  if (!block) return mark(undefined)
  if (!shell || shell.kind === "unsupported") return mark("deny", { reason: "shell", subject: "shell" })
  if (!block.allowed_shells.includes(shell.kind)) return mark("deny", { reason: "shell", subject: "shell" })
  const uncertain = shell.uncertain || !shell.commands.length
  const decisions = shell.commands.map((command) => {
    const input = command.replaceAll("\\", "/")
    const action = (text: string, fold: number) =>
      evaluate(
        block.rules,
        text,
        (value, pattern) => glob(value, pattern.replaceAll("\\", "/"), fold),
        undefined,
        "command",
      )
    const fallback = () => mark(block.fallback, { reason: "fallback", subject: "command" })
    if (shell.kind !== "powershell") {
      const result = action(input, 0)
      return result.action === undefined ? fallback() : result
    }
    const name = command.match(/^\S+/)?.at(0) ?? ""
    const names = spellings(name, shell.edition)
    if (names) {
      // Each spelling has its own last match. An unmatched sibling must not
      // introduce a fallback that overrides an explicit rule.
      const args = input.slice(name.length)
      const result = names.reduce<PolicyDecision>((value, key) => {
        // Native targets of one-way aliases (e.g. Unix md -> mkdir) are not indexed.
        const fold = spellings(key, shell.edition) ? key.length : 0
        return merge(value, action(key.replaceAll("\\", "/") + args, fold))
      }, mark(undefined))
      return result.action === undefined ? fallback() : result
    }
    const direct = action(input, 0)
    const literal = direct.action === undefined ? fallback() : direct
    if (!/^(?:\w[\w.-]*\\)?[a-z]\w*-\w+$/i.test(name)) return literal
    // An unknown Verb-Noun may be a case-sensitive native executable or a cmdlet.
    // Neither interpretation may grant access that the other would refuse.
    const folded = action(input, name.length)
    return merge(literal, folded.action === undefined ? fallback() : folded)
  })
  const result = decisions.reduce<PolicyDecision>((value, next) => merge(value, next), mark(undefined))
  if (!uncertain)
    return result.action === undefined ? mark(block.fallback, { reason: "fallback", subject: "command" }) : result
  if (result.action === "deny") return result
  if (block.fallback === "deny") return mark("deny", { reason: "fallback", subject: "command" })
  return mark("ask")
}

export function detail(
  policy: MemberPolicy,
  input: { tool: string; resources?: readonly string[]; shell?: PolicyShell; origins?: readonly PolicyTool[] },
  match: Match,
): PolicyDecision {
  if (!policy.managed) return mark(undefined)
  const resources = input.resources?.map((value) => resource(input.tool, value)) ?? []
  function exact(layer: PolicyBlock, key: string) {
    const tool = layer.tools && Object.hasOwn(layer.tools, key) ? layer.tools[key] : undefined
    if (typeof tool === "string") return mark(tool, { reason: "rule", subject: "tool" })
    if (typeof tool === "object") {
      if (!resources.length) return mark(tool.fallback, { reason: "fallback", subject: "tool" })
      return resources.reduce(
        (decision, path) => merge(decision, evaluate(tool.rules, path, match, tool.fallback, "tool")),
        mark(undefined),
      )
    }
    return mark(undefined)
  }
  return (policy.policy.agent_permissions?.layers ?? []).reduce((decision, layer) => {
    const tool = merge(decision, exact(layer, input.tool))
    const shell = input.tool === "bash" ? merge(tool, shellDecision(layer.shell, input.shell)) : tool
    return (input.origins ?? []).reduce((decision, origin) => {
      const result = merge(decision, category(layer, origin))
      // A custom registration can also have a grouped permission (e.g. write -> edit).
      return origin.kind === "custom" && origin.key !== input.tool ? merge(result, exact(layer, origin.key)) : result
    }, shell)
  }, mark(undefined))
}

export function decide(
  policy: MemberPolicy,
  input: { tool: string; resources?: readonly string[]; shell?: PolicyShell; origins?: readonly PolicyTool[] },
  match: Match,
): PolicyAction | undefined {
  return detail(policy, input, match).action
}

export function unrestricted(policy: MemberPolicy): boolean {
  return !policy.managed || !policy.policy.agent_permissions?.layers.some((layer) => layer.unrestricted_mode === "deny")
}

// A single strong quoted HTTP entity-tag. Treat the opaque value as uninterpreted.
const etag = z.string().regex(/^"[\x21\x23-\x7e\u0080-\u00ff]*"$/)
const entry = z.strictObject({ policy: MemberPolicySchema, etag, validatedAt: z.int().nonnegative() })
const cached = entry.extend({ stale: z.literal(true).optional() })

export type PolicyEntry = z.infer<typeof entry>
type Cached = z.infer<typeof cached>
/** The caller must prove that this exact bearer belongs to the selected account. */
export type PolicyScope = {
  origin: string
  organization: string
  account: string
  token: string
  os: z.infer<typeof os>
  /** A verified managed account version, stable across access token rotation. */
  grantVersion?: string
}
export type PolicyResult =
  | { status: "ok"; entry: PolicyEntry }
  | { status: "unavailable"; reason: "unsupported-version" | "authorization" | "invalid-response" | "transport" }

type Options = {
  /** Trusted persistence for opaque scope keys. Write each complete entry atomically. */
  storage?: { read(key: string): Promise<unknown>; write(key: string, entry: Cached): Promise<void> }
  fetch?: (url: URL, init: RequestInit) => Promise<Response>
  now?: () => number
  /** Optional lower freshness ceiling in milliseconds. */
  maxAge?: number
  timeout?: number
}

type Current = () => Promise<boolean>
type Flight = { refresh: boolean; checks: Set<Current>; result: Promise<PolicyResult> }
const unchecked = () => Promise.resolve(true)

const unavailable = (reason: Extract<PolicyResult, { status: "unavailable" }>["reason"]): PolicyResult => ({
  status: "unavailable",
  reason,
})

function incompatible(value: unknown, path: PropertyKey[], expected: number) {
  const version = path.reduce(
    (value, key) => (typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined),
    value,
  )
  return typeof version === "number" && Number.isInteger(version) && version !== expected
}

function parse(text: string): unknown {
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

export function createPolicyClient(opts: Options = {}) {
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

  async function load(
    key: string,
    org: string,
    url: URL,
    token: string,
    checks: Flight["checks"],
    persistent: boolean,
    refresh: boolean,
  ): Promise<PolicyResult> {
    const disk = async () => {
      if (!persistent) return undefined
      const value = await opts.storage?.read(key).catch(() => undefined)
      const parsed = cached.safeParse(value)
      return parsed.success && parsed.data.policy.organization_id.toLowerCase() === org ? parsed.data : undefined
    }
    try {
      const saved = cells.get(key) ?? (await disk())
      const time = now()
      const prior = saved && saved.validatedAt <= time ? saved : undefined
      if (prior) {
        if (refresh) {
          // Keep the validator but do not serve this representation again without revalidation.
          const stale = { ...prior, stale: true } as const
          remember(key, stale)
          if (persistent) await opts.storage?.write(key, stale).catch(() => undefined)
        } else if (!prior.stale && time - prior.validatedAt < Math.min(age, prior.policy.max_age_seconds * 1000)) {
          remember(key, prior)
          return { status: "ok", entry: prior }
        }
      }
      const headers = new Headers({
        authorization: `Bearer ${token}`,
        accept: "application/vnd.kilo.permission-policy+json, application/json",
      })
      if (prior) headers.set("if-none-match", prior.etag)
      const response = await fetcher(url, {
        method: "GET",
        headers,
        redirect: "manual",
        signal: AbortSignal.timeout(opts.timeout ?? 10_000),
      })
      const tag = response.headers.get("etag")
      if (response.redirected || (response.status !== 200 && response.status !== 304)) {
        void response.body?.cancel().catch(() => undefined)
        if (response.redirected) return unavailable("invalid-response")
        if (response.status === 401 || response.status === 403) return unavailable("authorization")
        return unavailable(response.status >= 500 ? "transport" : "invalid-response")
      }

      const policy = await (async () => {
        if (response.status === 304) {
          void response.body?.cancel().catch(() => undefined)
          return prior && tag === prior.etag && !response.body ? prior.policy : undefined
        }
        if (!etag.safeParse(tag).success) {
          void response.body?.cancel().catch(() => undefined)
          return undefined
        }
        const data = await readBoundedJson(response, BYTES, parse)
        const managed = data !== null && typeof data === "object" ? Reflect.get(data, "managed") : undefined
        if (typeof managed === "boolean" && incompatible(data, ["schema_version"], managed ? VERSION : 1)) {
          return "unsupported-version"
        }
        const parsed = MemberPolicySchema.safeParse(data)
        if (!parsed.success) {
          if (
            parsed.error.issues.some(
              ({ path }) => path.length > 1 && path.at(-1) === "schema_version" && incompatible(data, path, VERSION),
            )
          ) {
            return "unsupported-version"
          }
          return undefined
        }
        return parsed.data.organization_id.toLowerCase() === org ? parsed.data : undefined
      })()
      if (policy === "unsupported-version") return unavailable(policy)
      if (!policy || tag === null) return unavailable("invalid-response")
      const fresh = { policy, etag: tag, validatedAt: now() }
      // A refresh must still have a caller in the scope that requested it.
      if (!checks.has(unchecked)) {
        const valid = await Promise.all(Array.from(checks, (check) => check().catch(() => false)))
        if (!valid.some(Boolean)) return unavailable("transport")
      }
      remember(key, fresh)
      if (persistent) await opts.storage?.write(key, fresh).catch(() => undefined)
      return { status: "ok", entry: fresh }
    } catch {
      return unavailable("transport")
    }
  }

  return {
    /** `refresh` skips the TTL for this scope. `current` guards commits; callers must still recheck scope before use. */
    async get(scope: PolicyScope, current: Current = unchecked, refresh = false): Promise<PolicyResult> {
      const origin = URL.parse(scope.origin)
      if (
        !origin ||
        !["http:", "https:"].includes(origin.protocol) ||
        origin.username ||
        origin.password ||
        origin.pathname !== "/" ||
        origin.search ||
        origin.hash ||
        !organization.safeParse(scope.organization).success ||
        !os.safeParse(scope.os).success ||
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
