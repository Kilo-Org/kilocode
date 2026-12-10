export * as KiloPermissionPolicy from "./permission-policy.js"

import { Option, Schema } from "effect"
import { createHash } from "node:crypto"
import { readBoundedJson } from "./bounded-json.js"

// Port of v1 `packages/kilo-gateway/src/permission-policy.ts`, adapted to Effect Schema (this package has no Zod
// dependency) with identical wire, strictness, evaluator, caching, and single-flight semantics.
// Cloud b5f22944f226443780a767f9222efc38f8fe6124:
// packages/web-shared/src/lib/organizations/group-policies/permission-policy/{named-policy,permission-policy}.schema.ts
// apps/web/src/app/api/organizations/[id]/policy/permission/route.ts
const AGE = 300
const BYTES = 256 * 1024
const LAYERS = 100 + 1 // Organization groups plus the default layer.
const utf8 = new TextEncoder()
const size = (value: unknown) => utf8.encode(JSON.stringify(value)).length

const GUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/


const action = Schema.Literals(["allow", "ask", "deny"])
const pattern = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(512),
  Schema.makeFilter((value: string) => (/\S/.test(value) && !/\p{Cc}/u.test(value)) || "Invalid pattern"),
)
const rules = Schema.Array(Schema.Struct({ pattern, action })).check(Schema.isMaxLength(100))
const shellProfile = Schema.Struct({ fallback: Schema.Literals(["ask", "deny"]), rules })
const tools = Schema.Record(
  Schema.String,
  Schema.Union([action, Schema.Struct({ rules, fallback: Schema.optionalKey(action) })]),
).check(
  Schema.makeFilter(
    (value: Readonly<Record<string, unknown>>) =>
      (Object.keys(value).length <= 100 &&
        Object.keys(value).every((key) => key.length >= 1 && key.length <= 128 && !/[^A-Za-z0-9_.*:-]/.test(key)) &&
        (value.bash === undefined || typeof value.bash === "string")) ||
      "Invalid tools",
  ),
)
const permissions = Schema.Struct({
  schema_version: Schema.Literal(1),
  unrestricted_mode: Schema.optionalKey(Schema.Literals(["allow", "deny"])),
  tools: Schema.optionalKey(tools),
  shell: Schema.optionalKey(
    Schema.Struct({
      bash: Schema.optionalKey(shellProfile),
      powershell: Schema.optionalKey(shellProfile),
    }),
  ),
}).check(Schema.makeFilter((value: unknown) => size(value) <= 32 * 1024 || "Policy layer too large"))

const configuration = Schema.Struct({
  disable_auto_approve: Schema.optionalKey(Schema.Literal(true)),
  disable_telemetry: Schema.optionalKey(Schema.Literal(true)),
  hide_session_dollar_values: Schema.optionalKey(Schema.Literal(true)),
  disable_client_byok: Schema.optionalKey(Schema.Literal(true)),
})
const os = Schema.Literals(["linux", "macos", "windows", "other"])
const organization = Schema.String.check(Schema.isPattern(GUID))
const envelope = {
  schema_version: Schema.Literal(1),
  organization_id: organization,
  revision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  max_age_seconds: Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(AGE)),
} as const

export const MemberPolicySchema = Schema.Union([
  // `Struct({})` alone passes excess keys through, so the emptiness of a disabled policy is checked explicitly.
  Schema.Struct({
    ...envelope,
    managed: Schema.Literal(false),
    policy: Schema.Struct({}).check(
      Schema.makeFilter((value: object) => Object.keys(value).length === 0 || "Disabled policy must be empty"),
    ),
  }),
  Schema.Struct({
    ...envelope,
    managed: Schema.Literal(true),
    policy: Schema.Struct({
      agent_permissions: Schema.optionalKey(
        Schema.Struct({
          layers: Schema.Array(permissions).check(Schema.isMinLength(1), Schema.isMaxLength(LAYERS)),
        }),
      ),
      client_configuration: Schema.optionalKey(configuration),
    }),
  }),
]).check(Schema.makeFilter((value: unknown) => size(value) <= BYTES || "Policy too large"))

export type MemberPolicy = typeof MemberPolicySchema.Type
export type PolicyAction = typeof action.Type
export interface PolicyShell {
  readonly kind: "bash" | "powershell" | "unsupported"
  readonly commands: readonly string[]
  readonly uncertain: boolean
}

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

function powershell(input: string, value: string, match: PolicyMatch) {
  // Cmdlet lookup is case-insensitive even on Unix. Do not fold paths or arguments.
  const name = input.match(/^\S+/)?.at(0)
  if (!name || /[\\/:.]/.test(name)) return match(input, value)
  return match(
    name.toLowerCase() + input.slice(name.length),
    value.replace(/^\S+/, (part) => part.toLowerCase()),
  )
}

type Layer = typeof permissions.Type

function toolDecision(
  layer: Layer,
  input: { tool: string; resources?: readonly string[]; shell?: PolicyShell },
  resources: readonly string[],
  match: PolicyMatch,
  decision: PolicyAction | undefined,
) {
  const tool = layer.tools && Object.hasOwn(layer.tools, input.tool) ? layer.tools[input.tool] : undefined
  if (typeof tool === "string") return restrict(decision, tool)
  if (typeof tool !== "object") return decision
  if (!resources.length) decision = restrict(decision, tool.fallback)
  for (const path of resources) decision = restrict(decision, evaluate(tool.rules, path, match, tool.fallback))
  return decision
}

function shellDecision(
  layer: Layer,
  input: { tool: string; shell?: PolicyShell },
  match: PolicyMatch,
  decision: PolicyAction | undefined,
): PolicyAction | undefined {
  if (input.tool !== "bash" || !layer.shell) return decision
  const shell = input.shell
  if (!shell || shell.kind === "unsupported") return "deny"
  const profile = layer.shell[shell.kind]
  if (!profile) return "deny"
  const matcher: PolicyMatch = shell.kind === "powershell" ? (value, item) => powershell(value, item, match) : match
  if (shell.uncertain || !shell.commands.length) decision = restrict(decision, profile.fallback)
  for (const cmd of shell.commands)
    decision = restrict(decision, evaluate(profile.rules, cmd, matcher, profile.fallback))
  return decision
}

export function decide(
  policy: MemberPolicy,
  input: { tool: string; resources?: readonly string[]; shell?: PolicyShell },
  match: PolicyMatch,
): PolicyAction | undefined {
  if (!policy.managed) return undefined
  const resources = input.resources?.map((value) => resource(input.tool, value)) ?? []
  let decision: PolicyAction | undefined
  for (const layer of policy.policy.agent_permissions?.layers ?? []) {
    decision = toolDecision(layer, input, resources, match, decision)
    decision = shellDecision(layer, input, match, decision)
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

function version(value: unknown): unknown {
  return field(value, "schema_version")
}

function future(value: unknown) {
  const top = version(value)
  if (typeof top === "number" && Number.isInteger(top) && top > 1) return true
  const layers = field(field(field(value, "policy"), "agent_permissions"), "layers")
  return (
    Array.isArray(layers) &&
    layers.some((layer) => {
      const item = version(layer)
      return typeof item === "number" && Number.isInteger(item) && item > 1
    })
  )
}

export function createPolicyClient(opts: PolicyClientOptions = {}): PolicyClient {
  const fetcher = opts.fetch ?? globalThis.fetch
  const now = opts.now ?? Date.now
  const age = Math.max(0, opts.maxAge ?? AGE * 1000)
  const cells = new Map<string, Cached>()
  const flights = new Map<string, Flight>()
  const settled = new Map<string, { order: number; result: PolicyResult }>()
  let seq = 0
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
    const data = await readBoundedJson(response, BYTES)
    if (future(data)) return "unsupported-version" as const
    const parsed = decodePolicy(data)
    if (Option.isNone(parsed)) return undefined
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

  function recordSettled(key: string, order: number, result: PolicyResult) {
    settled.delete(key)
    settled.set(key, { order, result })
    if (settled.size > 32) {
      const first = settled.keys().next()
      if (!first.done) settled.delete(first.value)
    }
  }

  function recordDenial(key: string, order: number, failure: PolicyResult) {
    if (failure.status === "unavailable" && failure.reason !== "transport" && (settled.get(key)?.order ?? 0) <= order) {
      const existing = cells.get(key)
      if (existing) remember(key, { ...existing, stale: true })
      recordSettled(key, order, failure)
    }
    return failure
  }

  function supersededResult(latest: PolicyResult): PolicyResult {
    if (latest.status === "unavailable") return latest
    const ttl = Math.min(age, latest.entry.policy.max_age_seconds * 1000)
    return now() - latest.entry.validatedAt < ttl ? latest : unavailable("transport")
  }

  function overlapDecision(
    key: string,
    fresh: Cached,
    order: number,
    latest: { order: number; result: PolicyResult },
  ): PolicyResult | undefined {
    if (order >= latest.order) return undefined
    if (latest.result.status === "unavailable") return latest.result
    if (fresh.etag === latest.result.entry.etag) return supersededResult(latest.result)
    const existing = cells.get(key)
    if (existing) remember(key, { ...existing, stale: true })
    return unavailable("transport")
  }

  async function commit(key: string, fresh: Cached, checks: Flight["checks"], persistent: boolean, order: number) {
    // A refresh must still have a caller in the scope that requested it.
    if (!(await checksPass(checks))) return unavailable("transport")
    const latest = settled.get(key)
    const resolved = latest ? overlapDecision(key, fresh, order, latest) : undefined
    if (resolved) return resolved
    const result = { status: "ok", entry: fresh } satisfies PolicyResult
    recordSettled(key, Math.max(order, latest?.order ?? 0), result)
    remember(key, fresh)
    if (persistent) await opts.storage?.write(key, fresh).catch(() => undefined)
    return result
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
      const order = ++seq
      const response = await fetcher(url, {
        method: "GET",
        headers: policyHeaders(token, prior),
        redirect: "manual",
        signal: AbortSignal.timeout(opts.timeout ?? 10_000),
      })
      const failure = responseFailure(response)
      if (failure) return recordDenial(key, order, failure)
      const tag = response.headers.get("etag")
      const policy = await responsePolicy(response, prior, tag, org)
      if (policy === "unsupported-version") return recordDenial(key, order, unavailable(policy))
      if (!policy || tag === null) return recordDenial(key, order, unavailable("invalid-response"))
      return commit(key, { policy, etag: tag, validatedAt: time }, checks, persistent, order)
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
      const flightKey = `${key}\0${scope.token}`
      while (true) {
        const pending = flights.get(flightKey)
        if (!pending) break
        if (!refresh || pending.refresh) {
          pending.checks.add(current)
          return pending.result
        }
        await pending.result
      }
      const checks = new Set([current])
      const result = load(key, org, url, scope.token, checks, persistent, refresh).finally(() =>
        flights.delete(flightKey),
      )
      flights.set(flightKey, { checks, result, refresh })
      return result
    },
  }
}
