import { createHash } from "node:crypto"
import { z } from "zod"
import { readBoundedJson } from "./api/bounded-json.js"

// Cloud b5f22944f226443780a767f9222efc38f8fe6124:
// packages/web-shared/src/lib/organizations/group-policies/permission-policy/{named-policy,permission-policy}.schema.ts
// apps/web/src/app/api/organizations/[id]/policy/permission/route.ts
const AGE = 300
const BYTES = 256 * 1024
const LAYERS = 100 + 1 // Organization groups plus the default layer.
const utf8 = new TextEncoder()
const size = (value: unknown) => utf8.encode(JSON.stringify(value)).length

const action = z.enum(["allow", "ask", "deny"])
const rules = z
  .array(
    z.strictObject({
      pattern: z
        .string()
        .min(1)
        .max(512)
        .regex(/\S/)
        .refine((pattern) => !/\p{Cc}/u.test(pattern)),
      action,
    }),
  )
  .max(100)
const profile = z.strictObject({ fallback: z.enum(["ask", "deny"]), rules })
const permissions = z
  .strictObject({
    schema_version: z.literal(1),
    unrestricted_mode: z.enum(["allow", "deny"]).optional(),
    tools: z
      .record(
        z
          .string()
          .min(1)
          .max(128)
          .refine((key) => !/[^A-Za-z0-9_.*:-]/.test(key)),
        z.union([action, z.strictObject({ rules, fallback: action.optional() })]),
      )
      .refine((tools) => Object.keys(tools).length <= 100)
      .refine((tools) => tools.bash === undefined || typeof tools.bash === "string")
      .optional(),
    shell: z.strictObject({ bash: profile.optional(), powershell: profile.optional() }).optional(),
  })
  .refine((data) => size(data) <= 32 * 1024)

const configuration = z.strictObject({
  disable_auto_approve: z.literal(true).optional(),
  disable_telemetry: z.literal(true).optional(),
  hide_session_dollar_values: z.literal(true).optional(),
  disable_client_byok: z.literal(true).optional(),
})
const os = z.enum(["linux", "macos", "windows", "other"])
const organization = z.guid()
const envelope = z.strictObject({
  schema_version: z.literal(1),
  organization_id: organization,
  revision: z.int().nonnegative(),
  max_age_seconds: z.int().positive().max(AGE),
})

export const MemberPolicySchema = z
  .discriminatedUnion("managed", [
    envelope.extend({ managed: z.literal(false), policy: z.strictObject({}) }),
    envelope.extend({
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
export type PolicyShell = {
  kind: "bash" | "powershell" | "unsupported"
  commands: readonly string[]
  uncertain: boolean
}

type Match = (input: string, pattern: string) => boolean
type Rule = z.infer<typeof rules>[number]

function restrict(a: PolicyAction | undefined, b: PolicyAction | undefined): PolicyAction | undefined {
  if (a === "deny" || b === "deny") return "deny"
  if (a === "ask" || b === "ask") return "ask"
  return a ?? b
}

function evaluate(rules: Rule[], input: string, match: Match, fallback?: PolicyAction) {
  return rules.findLast((rule) => match(input, rule.pattern))?.action ?? fallback
}

function resource(tool: string, input: string) {
  if (tool !== "webfetch" || !/^https?:\/\//i.test(input)) return input
  const url = URL.parse(input)
  return url ? `${url.host}${url.pathname}${url.search}` : input
}

function powershell(input: string, pattern: string, match: Match) {
  // Cmdlet lookup is case-insensitive even on Unix. Do not fold paths or arguments.
  const name = input.match(/^\S+/)?.at(0)
  if (!name || /[\\/:.]/.test(name)) return match(input, pattern)
  return match(
    name.toLowerCase() + input.slice(name.length),
    pattern.replace(/^\S+/, (name) => name.toLowerCase()),
  )
}

export function decide(
  policy: MemberPolicy,
  input: { tool: string; resources?: readonly string[]; shell?: PolicyShell },
  match: Match,
): PolicyAction | undefined {
  if (!policy.managed) return undefined
  const resources = input.resources?.map((value) => resource(input.tool, value)) ?? []
  let decision: PolicyAction | undefined
  for (const layer of policy.policy.agent_permissions?.layers ?? []) {
    const tool = layer.tools && Object.hasOwn(layer.tools, input.tool) ? layer.tools[input.tool] : undefined
    if (typeof tool === "string") decision = restrict(decision, tool)
    if (typeof tool === "object") {
      if (!resources.length) decision = restrict(decision, tool.fallback)
      for (const path of resources) decision = restrict(decision, evaluate(tool.rules, path, match, tool.fallback))
    }
    if (input.tool === "bash" && layer.shell) {
      const shell = input.shell
      if (!shell || shell.kind === "unsupported") return "deny"
      const profile = layer.shell[shell.kind]
      if (!profile) return "deny"
      const matcher: Match = shell.kind === "powershell" ? (input, pattern) => powershell(input, pattern, match) : match
      if (shell.uncertain || !shell.commands.length) decision = restrict(decision, profile.fallback)
      for (const cmd of shell.commands)
        decision = restrict(decision, evaluate(profile.rules, cmd, matcher, profile.fallback))
    }
    if (decision === "deny") return decision
  }
  return decision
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

function future(value: unknown, path: PropertyKey[]) {
  const version = path.reduce(
    (value, key) => (typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined),
    value,
  )
  return typeof version === "number" && Number.isInteger(version) && version > 1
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
        const data = await readBoundedJson(response, BYTES)
        if (future(data, ["schema_version"])) return "unsupported-version"
        const parsed = MemberPolicySchema.safeParse(data)
        if (!parsed.success) {
          if (parsed.error.issues.some(({ path }) => path.at(-1) === "schema_version" && future(data, path))) {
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
