import { describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { brotliCompressSync } from "node:zlib"
import { KiloPermissionPolicy } from "../src/index.js"

const { createPolicyClient, decide, parse, unrestricted } = KiloPermissionPolicy
type MemberPolicy = KiloPermissionPolicy.MemberPolicy
type PolicyEntry = KiloPermissionPolicy.PolicyEntry
type PolicyScope = KiloPermissionPolicy.PolicyScope
type PolicyResult = KiloPermissionPolicy.PolicyResult

// Local copy of v1 `Wildcard.match` (packages/core/src/util/wildcard.ts), the matcher `decide` callers pass in.
function match(input: string, pattern: string) {
  const normalized = input.replaceAll("\\", "/")
  let escaped = pattern
    .replaceAll("\\", "/")
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".")
  if (escaped.endsWith(" .*")) escaped = escaped.slice(0, -3) + "( .*)?"
  return new RegExp("^" + escaped + "$", process.platform === "win32" ? "si" : "s").test(normalized)
}

function parsed(value: unknown): MemberPolicy {
  const result = parse(value)
  if (!result) throw new Error("Expected a valid member policy")
  return result
}

const valid = (value: unknown) => parse(value) !== undefined

// Pinned Cloud documents from v1 `packages/kilo-gateway/test/fixtures/permission-policy-v1.json`
// (Cloud b5f22944f226443780a767f9222efc38f8fe6124), inlined because this package owns no fixture file.
const fixtures = {
  responses: {
    windows: {
      schema_version: 1,
      organization_id: "9d278969-5453-4ae3-a51f-a8d2274a7b56",
      managed: true,
      revision: 14,
      max_age_seconds: 300,
      policy: {
        agent_permissions: {
          layers: [
            { schema_version: 1, tools: { browser_open: "ask" } },
            { schema_version: 1, tools: { browser_open: "deny" } },
          ],
        },
        client_configuration: { disable_telemetry: true },
      },
    },
    linux: {
      schema_version: 1,
      organization_id: "9d278969-5453-4ae3-a51f-a8d2274a7b56",
      managed: true,
      revision: 14,
      max_age_seconds: 300,
      policy: {
        agent_permissions: { layers: [{ schema_version: 1, tools: { browser_open: "ask" } }] },
        client_configuration: { disable_telemetry: true },
      },
    },
  },
  layered: {
    schema_version: 1,
    organization_id: "9d278969-5453-4ae3-a51f-a8d2274a7b56",
    managed: true,
    revision: 12,
    max_age_seconds: 300,
    policy: {
      agent_permissions: {
        layers: [
          {
            schema_version: 1,
            unrestricted_mode: "deny",
            tools: {
              edit: "allow",
              webfetch: {
                rules: [
                  { pattern: "*", action: "ask" },
                  { pattern: "docs.example.test/*", action: "allow" },
                ],
                fallback: "deny",
              },
            },
            shell: {
              bash: {
                fallback: "ask",
                rules: [
                  { pattern: "git *", action: "allow" },
                  { pattern: "git push *", action: "deny" },
                ],
              },
            },
          },
          {
            schema_version: 1,
            tools: {
              websearch: "deny",
              external_directory: { rules: [{ pattern: "/shared/reference/*", action: "ask" }] },
            },
          },
          {
            schema_version: 1,
            shell: {
              bash: { fallback: "deny", rules: [{ pattern: "git *", action: "allow" }] },
              powershell: { fallback: "ask", rules: [{ pattern: "Get-Location *", action: "allow" }] },
            },
          },
        ],
      },
    },
  },
  layered_expectations: {
    shell: [
      { kind: "bash", command: "git status --short", decision: "allow" },
      { kind: "bash", command: "git push origin main", decision: "deny" },
      { kind: "powershell", command: "Get-Location -Verbose", decision: "deny" },
    ],
    tools: [
      { tool: "websearch", decision: "deny" },
      { tool: "webfetch", resource: "docs.example.test/start", decision: "allow" },
      { tool: "external_directory", resource: "/other", decision: "inherit" },
    ],
  },
  enabled_empty: {
    schema_version: 1,
    organization_id: "9d278969-5453-4ae3-a51f-a8d2274a7b56",
    managed: true,
    revision: 0,
    max_age_seconds: 300,
    policy: {},
  },
  disabled: {
    schema_version: 1,
    organization_id: "9d278969-5453-4ae3-a51f-a8d2274a7b56",
    managed: false,
    revision: 0,
    max_age_seconds: 300,
    policy: {},
  },
  invalid_future_version: {
    schema_version: 2,
    organization_id: "9d278969-5453-4ae3-a51f-a8d2274a7b56",
    managed: true,
    revision: 12,
    max_age_seconds: 300,
    policy: {},
  },
  conditional: {
    etag: '"Gw4zDtySh0oLyDpXQVyLzK97jzc4w0q2r7jFVsPq6JQ"',
    same_authorized_representation: { status: 304, body: null },
  },
} as const

const layered = parsed(fixtures.layered)
const enabled = fixtures.enabled_empty
const tag = fixtures.conditional.etag
const org = enabled.organization_id
const other = "5d10f1cc-d595-41ee-8eb6-4a450d7c5ad3"

function policy(...layers: unknown[]): MemberPolicy {
  return parsed({ ...enabled, policy: { agent_permissions: { layers } } })
}

function serve(fetch: (req: Request) => Response | Promise<Response>) {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch })
  return {
    scope: {
      origin: server.url.origin,
      organization: org,
      account: "fixture-account",
      token: "fixture-token",
      os: "linux",
    } satisfies PolicyScope,
    [Symbol.dispose]: () => void server.stop(true),
  }
}

function ok(value: unknown = layered, etag: string = tag, status = 200) {
  return Response.json(value, { status, headers: { etag } })
}

function notModified(etag?: string) {
  const fixture = fixtures.conditional.same_authorized_representation
  return new Response(fixture.body, { status: fixture.status, headers: etag === undefined ? {} : { etag } })
}

describe("member policy schema and evaluator", () => {
  test("round-trips the pinned Cloud documents with absent fields preserved", () => {
    for (const fixture of [fixtures.layered, enabled, fixtures.disabled, ...Object.values(fixtures.responses)]) {
      expect(parsed(fixture)).toStrictEqual(fixture)
    }
    for (const fixture of [enabled, fixtures.disabled]) {
      const value = parsed(fixture)
      expect(decide(value, { tool: "bash" }, match)).toBeUndefined()
      expect(unrestricted(value)).toBe(true)
    }
  })

  test("matches layered decisions without changing local matcher input", () => {
    for (const row of fixtures.layered_expectations.shell) {
      if (row.kind !== "bash" && row.kind !== "powershell") throw new Error("Unknown shell in Cloud fixture")
      const shell = { kind: row.kind, commands: [row.command], uncertain: false } as const
      expect(decide(layered, { tool: "bash", shell }, match)).toBe(row.decision)
    }
    for (const row of fixtures.layered_expectations.tools) {
      const decision = decide(
        layered,
        { tool: row.tool, resources: "resource" in row && row.resource ? [row.resource] : undefined },
        match,
      )
      expect(decision).toBe(row.decision === "inherit" ? undefined : row.decision)
    }
    expect(decide(parsed(fixtures.responses.windows), { tool: "browser_open" }, match)).toBe("deny")
    expect(decide(parsed(fixtures.responses.linux), { tool: "browser_open" }, match)).toBe("ask")
    expect(unrestricted(layered)).toBe(false)
    expect(decide(layered, { tool: "webfetch", resources: ["https://DOCS.example.test/start"] }, match)).toBe("allow")
    expect(decide(layered, { tool: "webfetch", resources: ["https://other.example.test/start"] }, match)).toBe("ask")
  })

  test("matches exact tool keys and applies unmatched fallbacks independently for each resource and layer", () => {
    const value = policy(
      {
        schema_version: 1,
        unrestricted_mode: "allow",
        tools: {
          "*": "deny",
          mcp_read: { rules: [{ pattern: "/shared/*", action: "allow" }], fallback: "ask" },
          external_directory: { rules: [{ pattern: "/shared/*", action: "deny" }] },
        },
      },
      { schema_version: 1, unrestricted_mode: "deny", tools: { mcp_read: "allow", bash: "ask" } },
    )
    expect(decide(value, { tool: "mcp_read", resources: ["/shared/a"] }, match)).toBe("allow")
    expect(decide(value, { tool: "mcp_read", resources: ["/shared/a", "/other/b"] }, match)).toBe("ask")
    expect(decide(value, { tool: "mcp_read" }, match)).toBe("ask")
    expect(decide(value, { tool: "external_directory", resources: ["/shared/a"] }, match)).toBe("deny")
    expect(decide(value, { tool: "mcp_write", resources: ["/shared/a"] }, match)).toBeUndefined()
    expect(decide(value, { tool: "bash" }, match)).toBe("ask")
    expect(unrestricted(value)).toBe(false)
  })

  test("combines shell-tool actions, per-command decisions, missing profiles and uncertainty restrictively", () => {
    const bash = {
      fallback: "ask",
      rules: [
        { pattern: "git status *", action: "allow" },
        { pattern: "git push *", action: "deny" },
      ],
    }
    const powershell = {
      fallback: "ask",
      rules: [
        { pattern: "Get-Location *", action: "allow" },
        { pattern: "Set-Location *", action: "deny" },
      ],
    }
    const layer = { schema_version: 1, shell: { bash, powershell } }
    const value = policy(layer, { schema_version: 1, tools: { external_directory: "deny" } })
    const shell = { kind: "bash", commands: ["git status"], uncertain: false } as const
    expect(decide(value, { tool: "bash", shell }, match)).toBe("allow")
    expect(decide(value, { tool: "bash", shell: { ...shell, uncertain: true } }, match)).toBe("ask")
    expect(decide(value, { tool: "bash", shell: { ...shell, commands: [] } }, match)).toBe("ask")
    expect(decide(value, { tool: "bash", shell: { ...shell, commands: ["git status", "git show"] } }, match)).toBe(
      "ask",
    )
    expect(
      decide(
        value,
        { tool: "bash", shell: { ...shell, commands: ["git status", "git push"], uncertain: true } },
        match,
      ),
    ).toBe("deny")
    expect(decide(value, { tool: "bash", shell: { ...shell, kind: "unsupported" } }, match)).toBe("deny")
    expect(decide(value, { tool: "bash" }, match)).toBe("deny")
    expect(decide(value, { tool: "external_directory", resources: ["/shared/a"], shell }, match)).toBe("deny")
    const ps = { kind: "powershell", commands: ["get-location"], uncertain: false } as const
    expect(decide(value, { tool: "bash", shell: ps }, match)).toBe("allow")
    expect(decide(value, { tool: "bash", shell: { ...ps, commands: ["SET-LOCATION"] } }, match)).toBe("deny")
    expect(decide(policy(layer, { schema_version: 1, shell: {} }), { tool: "bash", shell }, match)).toBe("deny")
    expect(decide(policy(layer, { schema_version: 1, tools: { bash: "deny" } }), { tool: "bash", shell }, match)).toBe(
      "deny",
    )
  })

  test("accepts each true-only Client Configuration flag independently and in combination", () => {
    const flags = ["disable_auto_approve", "disable_telemetry", "hide_session_dollar_values", "disable_client_byok"]
    const document = (client_configuration: unknown) => ({ ...enabled, policy: { client_configuration } })
    for (const flag of flags) {
      const value = document({ [flag]: true })
      expect(parsed(value) as unknown).toStrictEqual(value)
      for (const item of [false, null, 1, "true"]) {
        expect(valid(document({ [flag]: item }))).toBe(false)
      }
    }
    const all = document(Object.fromEntries(flags.map((flag) => [flag, true])))
    expect(parsed(all) as unknown).toStrictEqual(all)
    expect(parsed(document({})) as unknown).toStrictEqual(document({}))
    for (const value of [null, [], { auto_approve: true }, { disableClientByok: true }, { layers: [] }]) {
      expect(valid(document(value))).toBe(false)
    }
    expect(valid({ ...all, managed: false })).toBe(false)
  })

  test("rejects unsupported and unbounded documents without dropping rules or layers", () => {
    const agent = (...layers: unknown[]) => ({ ...enabled, policy: { agent_permissions: { layers } } })
    const withTools = (value: unknown) => agent({ schema_version: 1, tools: value })
    const rules = Array.from({ length: 40 }, () => ({ pattern: "\u00e9".repeat(300), action: "allow" }))
    const bash = { fallback: "ask", rules }
    const layer = { schema_version: 1, shell: { bash } }
    const agents = Array.from({ length: 101 }, () => ({ schema_version: 1 }))
    expect(valid(agent(...agents))).toBe(true)
    expect(valid(agent(layer))).toBe(true)
    for (const data of [
      fixtures.invalid_future_version,
      { ...fixtures.layered, managed: false },
      { ...enabled, managed: null },
      { ...enabled, max_age_seconds: 0 },
      { ...enabled, max_age_seconds: 301 },
      { ...enabled, policy: { extra: {} } },
      { ...enabled, policy: { client_access: { layers: [{ schema_version: 1, mode: "blocklist", clients: [] }] } } },
      { ...enabled, policy: { model_catalog: {} } },
      { ...enabled, revision: 1.5 },
      agent(),
      agent(...agents, { schema_version: 1 }),
      agent(...Array.from({ length: 12 }, () => layer)),
      agent({ ...layer, shell: { bash, powershell: bash } }),
      agent({ schema_version: 1, by_os: { linux: {} } }),
      agent({ schema_version: 1, id: "policy", name: "Named policy" }),
      agent({ schema_version: 1, auto_approve: "deny" }),
      agent({ schema_version: 1, shell: { bash: { fallback: "allow", rules: [] } } }),
      agent({ schema_version: 1, shell: { bash: { rules: [] } } }),
      agent({ schema_version: 1, shell: { cmd: bash } }),
      withTools({ bash: { rules: [] } }),
      withTools({ "tool with space": "allow" }),
      withTools(Object.fromEntries(Array.from({ length: 101 }, (_, index) => [`tool${index}`, "allow"]))),
      withTools({ edit: { rules: Array.from({ length: 101 }, () => ({ pattern: "*", action: "allow" })) } }),
      withTools({ edit: { rules: [{ pattern: "a\u001fb", action: "allow" }] } }),
      withTools({ edit: { rules: [{ pattern: " ", action: "allow" }] } }),
      withTools({ edit: { rules: [{ pattern: "a".repeat(513), action: "allow" }] } }),
    ]) {
      expect(valid(data)).toBe(false)
    }
  })
})

describe("member policy fetch and cache", () => {
  test("accepts Brotli-encoded vendor JSON and reuses its exact strong validator", async () => {
    let clock = 1_000
    const hits: Array<string | null> = []
    using server = serve((req) => {
      expect(req.headers.get("accept-encoding")).toContain("br")
      const validator = req.headers.get("if-none-match")
      hits.push(validator)
      if (validator !== null) return notModified(tag)
      return new Response(new Uint8Array(brotliCompressSync(JSON.stringify(layered))), {
        headers: { etag: tag, "content-encoding": "br", "content-type": "application/vnd.kilo.permission-policy+json" },
      })
    })
    const client = createPolicyClient({ now: () => clock })
    expect(await client.get(server.scope)).toMatchObject({ status: "ok", entry: { etag: tag, policy: layered } })
    clock += layered.max_age_seconds * 1000
    expect(await client.get(server.scope)).toMatchObject({
      status: "ok",
      entry: { etag: tag, policy: layered, validatedAt: clock },
    })
    expect(hits).toEqual([null, tag])
  })

  test("reuses fresh disk entries after restart and renews only the exact opaque validator on 304", async () => {
    const seen: Array<string | null> = []
    using http = serve((req) => {
      expect(req.method).toBe("GET")
      expect(new URL(req.url).pathname).toBe(`/api/organizations/${org}/policy/permission`)
      expect(new URL(req.url).search).toBe("?os=linux")
      expect(req.headers.get("authorization")).toBe("Bearer fixture-token")
      const conditional = req.headers.get("if-none-match")
      seen.push(conditional)
      return conditional === tag ? notModified(tag) : ok()
    })
    const disk = new Map<string, PolicyEntry>()
    const storage = {
      async read(key: string) {
        return disk.get(key)
      },
      async write(key: string, entry: PolicyEntry) {
        expect(key).toMatch(/^[a-f0-9]{64}$/)
        disk.set(key, JSON.parse(JSON.stringify(entry)))
      },
    }
    let clock = 1_000
    const now = () => clock
    const first: PolicyResult = { status: "ok", entry: { policy: layered, etag: tag, validatedAt: clock } }
    expect(await createPolicyClient({ now, storage }).get(http.scope)).toEqual(first)
    clock += 299_999
    const restarted = createPolicyClient({ now, storage, maxAge: 600_000 })
    expect(await restarted.get(http.scope)).toEqual(first)
    expect(seen).toEqual([null])
    clock++
    const renewed: PolicyResult = { status: "ok", entry: { policy: layered, etag: tag, validatedAt: clock } }
    expect(await Promise.all([restarted.get(http.scope), restarted.get(http.scope)])).toEqual([renewed, renewed])
    expect(seen).toEqual([null, tag])
    expect([...disk.values()]).toEqual([renewed.entry])
    expect(await createPolicyClient({ now, storage }).get(http.scope)).toEqual(renewed)
    expect(seen).toEqual([null, tag])
  })

  test("reload revalidates a fresh policy and does not reuse it after Cloud rejects the refresh", async () => {
    const seen: (string | null)[] = []
    const replies = [
      () => ok(),
      () => ok(enabled, '"new"'),
      () => new Response(null, { status: 503 }),
      () => new Response(null, { status: 503 }),
      () => notModified('"new"'),
    ]
    using http = serve((req) => {
      seen.push(req.headers.get("if-none-match"))
      return replies.shift()?.() ?? new Response(null, { status: 500 })
    })
    const disk = new Map<string, PolicyEntry>()
    const create = () =>
      createPolicyClient({
        storage: {
          async read(key) {
            return disk.get(key)
          },
          async write(key, entry) {
            disk.set(key, entry)
          },
        },
      })
    const client = create()
    const first = await client.get(http.scope)
    expect(first).toMatchObject({ status: "ok", entry: { etag: tag } })
    expect(await client.get(http.scope)).toEqual(first)
    const revised = await client.get(http.scope, undefined, true)
    expect(revised).toMatchObject({ status: "ok", entry: { etag: '"new"', policy: enabled } })
    expect(await client.get(http.scope)).toEqual(revised)
    expect(await client.get(http.scope, undefined, true)).toMatchObject({ status: "unavailable" })
    expect(await create().get(http.scope)).toMatchObject({ status: "unavailable" })
    expect(await client.get(http.scope)).toMatchObject({ status: "ok", entry: { etag: '"new"' } })
    expect(seen).toEqual([null, tag, '"new"', '"new"', '"new"'])
  })

  test("reload cannot reuse a normal cache read already in flight", async () => {
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    using http = serve(() => ok(enabled, '"new"'))
    const client = createPolicyClient({
      storage: {
        async read() {
          entered.resolve()
          await release.promise
          return { policy: layered, etag: tag, validatedAt: Date.now() }
        },
        async write() {
          // The test covers publication in the shared in-memory cache.
        },
      },
    })
    const normal = client.get(http.scope)
    await entered.promise
    const reload = client.get(http.scope, undefined, true)
    const duplicate = client.get(http.scope, undefined, true)
    release.resolve()
    expect(await normal).toMatchObject({ status: "ok", entry: { etag: tag } })
    expect(await reload).toMatchObject({ status: "ok", entry: { etag: '"new"' } })
    expect(await duplicate).toEqual(await reload)
    expect(await client.get(http.scope)).toEqual(await reload)
  })

  test("revalidates across managed bearer rotation with bounded, version-isolated retention", async () => {
    const seen: Array<[string | null, string | null]> = []
    using http = serve((req) => {
      const conditional = req.headers.get("if-none-match")
      seen.push([req.headers.get("authorization"), conditional])
      return conditional === tag ? notModified(tag) : ok()
    })
    let clock = 1_000
    const disk = new Map<string, PolicyEntry>()
    const client = createPolicyClient({
      now: () => clock,
      maxAge: 10,
      storage: {
        async read(key) {
          return disk.get(key)
        },
        async write(key, entry) {
          disk.set(key, entry)
        },
      },
    })
    const original = { ...http.scope, grantVersion: "account-1" }
    const rotated = { ...original, token: "rotated-token" }
    expect((await client.get(original)).status).toBe("ok")
    expect((await client.get(rotated)).status).toBe("ok")
    expect(seen).toEqual([["Bearer fixture-token", null]])
    clock += 10
    expect((await client.get(rotated)).status).toBe("ok")
    expect(seen.at(-1)).toEqual(["Bearer rotated-token", tag])

    for (let i = 2; i <= 40; i++) {
      expect((await client.get({ ...rotated, grantVersion: `account-${i}` })).status).toBe("ok")
      expect(seen.at(-1)).toEqual(["Bearer rotated-token", null])
    }
    const before = seen.length
    expect((await client.get(rotated)).status).toBe("ok")
    expect(seen).toHaveLength(before + 1)
    expect(seen.at(-1)).toEqual(["Bearer rotated-token", null])
    expect(disk.size).toBe(0)
  })

  test("isolates same-revision policy and validators by OS, including persisted entries, and requires a valid OS", async () => {
    const seen: Array<[string, string | null]> = []
    using http = serve((req) => {
      const query = new URL(req.url).search
      const conditional = req.headers.get("if-none-match")
      seen.push([query, conditional])
      const value = `"${query}"`
      const valuePolicy = query === "?os=windows" ? fixtures.responses.windows : fixtures.responses.linux
      return conditional === value ? notModified(value) : ok(valuePolicy, value)
    })
    const { origin, account, organization, token } = http.scope
    const old = createHash("sha256")
      .update(JSON.stringify([origin, organization, account, token]))
      .digest("hex")
    const disk = new Map<string, PolicyEntry>([
      [old, { policy: parsed(fixtures.disabled), etag: '"legacy"', validatedAt: 0 }],
    ])
    const storage = {
      async read(key: string) {
        return disk.get(key)
      },
      async write(key: string, entry: PolicyEntry) {
        disk.set(key, entry)
      },
    }
    let clock = 0
    const create = () => createPolicyClient({ storage, now: () => clock, maxAge: 10 })
    const client = create()
    const variants = ["linux", "macos", "windows", "other"] as const
    for (const item of [undefined, "darwin", "Windows", "", "linux&os=windows"]) {
      const scope = Object.assign({ ...http.scope }, { os: item }) as PolicyScope
      expect(await client.get(scope)).toEqual({
        status: "unavailable",
        reason: "invalid-response",
      })
    }
    expect(seen).toEqual([])
    const results = await Promise.all(variants.map((item) => client.get({ ...http.scope, os: item })))
    for (const [index, item] of variants.entries()) {
      const valuePolicy = item === "windows" ? fixtures.responses.windows : fixtures.responses.linux
      expect(results.at(index)).toEqual({
        status: "ok",
        entry: { policy: valuePolicy, etag: `"?os=${item}"`, validatedAt: 0 },
      })
    }
    expect(seen).toHaveLength(4)
    for (const item of variants) expect(seen).toContainEqual([`?os=${item}`, null])
    expect(disk.size).toBe(5)
    const restarted = create()
    for (const [index, item] of variants.entries()) {
      expect(results.at(index)).toEqual(await restarted.get({ ...http.scope, os: item }))
    }
    expect(seen).toHaveLength(4)
    clock = 10
    for (const item of variants) expect((await restarted.get({ ...http.scope, os: item })).status).toBe("ok")
    expect(seen.slice(4)).toEqual(variants.map((item) => [`?os=${item}`, `"?os=${item}"`]))
  })

  test("shortens freshness and refuses mismatched or unsolicited 304, authorization errors, and expired offline reuse", async () => {
    const tags: Array<string | null> = []
    const responses = [
      () => ok(),
      () => notModified(),
      () => notModified('"other"'),
      () => new Response(null, { status: 401 }),
      () => new Response(null, { status: 403 }),
      () => new Response(null, { status: 503 }),
      () => notModified(tag),
    ]
    using http = serve((req) => {
      tags.push(req.headers.get("if-none-match"))
      return responses.shift()?.() ?? new Response(null, { status: 500 })
    })
    let clock = 0
    const client = createPolicyClient({ now: () => clock, maxAge: 20 })
    expect((await client.get(http.scope)).status).toBe("ok")
    clock = 19
    expect((await client.get(http.scope)).status).toBe("ok")
    expect(tags).toEqual([null])
    clock = 20
    for (const reason of [
      "invalid-response",
      "invalid-response",
      "authorization",
      "authorization",
      "transport",
    ] as const) {
      expect(await client.get(http.scope)).toEqual({ status: "unavailable", reason })
    }
    expect(await createPolicyClient().get(http.scope)).toEqual({ status: "unavailable", reason: "invalid-response" })
    expect(tags).toEqual([null, tag, tag, tag, tag, tag, null])
  })

  test("single-flights each scope and never shares a validator across credential, account, organization or origin", async () => {
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const seen: Array<string | null> = []
    using http = serve(async (req) => {
      const id = new URL(req.url).pathname.split("/").at(3)
      seen.push(req.headers.get("if-none-match"))
      if (seen.length === 1) {
        entered.resolve()
        await release.promise
        return ok(layered)
      }
      return ok({ ...fixtures.disabled, organization_id: id, revision: layered.revision }, '"fresh"')
    })
    using origin = serve((req) => {
      expect(req.headers.get("if-none-match")).toBeNull()
      return ok(enabled, '"other-origin"')
    })
    const client = createPolicyClient({ now: () => 100 })
    const pending = client.get(http.scope)
    try {
      await entered.promise
      const duplicate = client.get(http.scope)
      const account = await client.get({ ...http.scope, account: "second-account" })
      const token = await client.get({ ...http.scope, token: "second-token" })
      const organization = await client.get({ ...http.scope, organization: other })
      const isolated = await client.get({ ...http.scope, origin: origin.scope.origin })
      expect(account).toMatchObject({ status: "ok", entry: { policy: { managed: false } } })
      expect(token).toEqual(account)
      expect(organization).toMatchObject({ status: "ok", entry: { policy: { organization_id: other } } })
      expect(isolated).toMatchObject({ status: "ok", entry: { etag: '"other-origin"' } })
      expect(seen).toEqual([null, null, null, null])
      release.resolve()
      expect(await pending).toMatchObject({ status: "ok", entry: { etag: tag } })
      expect(await duplicate).toEqual(await pending)
      expect(await client.get({ ...http.scope, organization: other })).toEqual(organization)
      expect(seen).toHaveLength(4)
    } finally {
      release.resolve()
    }
  })

  test("requires valid tags, scoped strict envelopes, and bounded UTF-8 response streams", async () => {
    const invalid = [
      () => Response.json(layered),
      () => ok(layered, "12"),
      () => ok(layered, "*"),
      () => ok(layered, 'W/"weak"'),
      () => ok(layered, '"first", "second"'),
      () => ok({ ...enabled, organization_id: other }),
      () => ok({ ...enabled, managed: null }),
      () => new Response("{", { headers: { etag: tag } }),
      () => new Response(Uint8Array.of(0xc3, 0x28), { headers: { etag: tag } }),
      () => new Response(" ".repeat(262145), { headers: { etag: tag } }),
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(JSON.stringify(enabled)))
              controller.enqueue(new Uint8Array(256 * 1024).fill(32))
              controller.close()
            },
          }),
          { headers: { etag: tag } },
        ),
    ]
    const future = [
      fixtures.invalid_future_version,
      { ...enabled, policy: { agent_permissions: { layers: [{ schema_version: 2 }] } } },
    ]
    using http = serve(() => invalid.shift()?.() ?? ok(future.shift()))
    const client = createPolicyClient()
    for (const _ of Array.from(invalid)) {
      expect(await client.get(http.scope)).toEqual({ status: "unavailable", reason: "invalid-response" })
    }
    for (const _ of Array.from(future)) {
      expect(await client.get(http.scope)).toEqual({ status: "unavailable", reason: "unsupported-version" })
    }
  })

  test("does not follow redirects or use malformed persisted cache entries", async () => {
    let hits = 0
    using target = serve(() => {
      hits++
      return ok()
    })
    using source = serve((req) => {
      expect(req.headers.get("if-none-match")).toBeNull()
      return Response.redirect(target.scope.origin, 302)
    })
    for (const value of [
      { policy: fixtures.disabled, etag: tag, validatedAt: 101 },
      { policy: fixtures.disabled, etag: "0", validatedAt: 100 },
      { policy: { ...enabled, organization_id: other }, etag: tag, validatedAt: 100 },
      { policy: fixtures.invalid_future_version, etag: tag, validatedAt: 100 },
    ]) {
      const client = createPolicyClient({
        now: () => 100,
        storage: {
          async read() {
            return value
          },
          async write() {
            throw new Error("Unexpected write")
          },
        },
      })
      expect(await client.get(source.scope)).toEqual({ status: "unavailable", reason: "invalid-response" })
    }
    expect(hits).toBe(0)
  })

  test("treats transport timeout as unavailable and permits only a subsequent valid disabled response", async () => {
    const release = Promise.withResolvers<void>()
    using delayed = serve(async () => {
      await release.promise
      return ok()
    })
    using disabled = serve(() => ok(fixtures.disabled))
    try {
      expect(await createPolicyClient({ timeout: 30 }).get(delayed.scope)).toEqual({
        status: "unavailable",
        reason: "transport",
      })
      expect(await createPolicyClient().get(disabled.scope)).toMatchObject({
        status: "ok",
        entry: { policy: { managed: false } },
      })
    } finally {
      release.resolve()
    }
  })

  test("does not let an in-flight stale-bearer 401 poison a concurrent fresh-bearer fetch", async () => {
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const seen: string[] = []
    using server = serve(async (request) => {
      const auth = request.headers.get("authorization") ?? ""
      seen.push(auth)
      if (auth === "Bearer stale-token") {
        entered.resolve()
        await release.promise
        return new Response("expired", { status: 401 })
      }
      return ok()
    })
    try {
      const client = createPolicyClient()
      const stale = client.get({ ...server.scope, token: "stale-token", grantVersion: "v1" }, undefined, true)
      await entered.promise
      // Fresh bearer proceeds immediately without waiting for the slow stale-bearer flight.
      const fresh = await client.get({ ...server.scope, token: "fresh-token", grantVersion: "v1" }, undefined, true)
      expect(fresh).toMatchObject({ status: "ok" })
      release.resolve()
      expect(await stale).toEqual({ status: "unavailable", reason: "authorization" })
      expect(seen).toEqual(["Bearer stale-token", "Bearer fresh-token"])
    } finally {
      release.resolve()
    }
  })

  test("does not let a slow older-bearer allowing response overwrite or escape past a faster newer restriction or denial", async () => {
    const slowEntered = Promise.withResolvers<void>()
    const slowRelease = Promise.withResolvers<void>()
    const allow = { ...enabled, revision: 1, policy: { ...enabled.policy, client_configuration: {} } }
    const restrict = { ...enabled, revision: 2, policy: { ...enabled.policy, client_configuration: { disable_client_byok: true } } }
    let hits = 0
    using server = serve(async (request) => {
      hits++
      const auth = request.headers.get("authorization") ?? ""
      if (auth === "Bearer old-token") {
        slowEntered.resolve()
        await slowRelease.promise
        return ok(allow, '"v1"')
      }
      return ok(restrict, '"v2"')
    })
    try {
      const client = createPolicyClient()
      const slow = client.get({ ...server.scope, token: "old-token", grantVersion: "v1" }, undefined, true)
      await slowEntered.promise
      const fast = await client.get({ ...server.scope, token: "new-token", grantVersion: "v1" }, undefined, true)
      slowRelease.resolve()
      const delayed = await slow
      expect(fast).toMatchObject({ status: "ok", entry: { etag: '"v2"', policy: { policy: { client_configuration: { disable_client_byok: true } } } } })
      // Overlapping responses disagreed on ETag: delayed older response fails closed and marks cache stale for revalidation.
      expect(delayed).toEqual({ status: "unavailable", reason: "transport" })
      const revalidated = await client.get({ ...server.scope, token: "new-token", grantVersion: "v1" })
      expect(revalidated).toMatchObject({ status: "ok", entry: { etag: '"v2"', policy: { policy: { client_configuration: { disable_client_byok: true } } } } })
      expect(hits).toBe(3)
    } finally {
      slowRelease.resolve()
    }

    // Also verify a newer 401 authorization denial blocks a delayed older allowing response.
    const denyEntered = Promise.withResolvers<void>()
    const denyRelease = Promise.withResolvers<void>()
    let denyHits = 0
    using denyServer = serve(async (request) => {
      denyHits++
      if (request.headers.get("authorization") === "Bearer old-token") {
        denyEntered.resolve()
        await denyRelease.promise
        return ok(allow, '"v1"')
      }
      return new Response("denied", { status: 401 })
    })
    try {
      const client = createPolicyClient()
      const slow = client.get({ ...denyServer.scope, token: "old-token", grantVersion: "v1" }, undefined, true)
      await denyEntered.promise
      const fast = await client.get({ ...denyServer.scope, token: "new-token", grantVersion: "v1" }, undefined, true)
      denyRelease.resolve()
      expect(fast).toEqual({ status: "unavailable", reason: "authorization" })
      expect(await slow).toEqual({ status: "unavailable", reason: "authorization" })
      expect(await client.get({ ...denyServer.scope, token: "new-token", grantVersion: "v1" })).toEqual({
        status: "unavailable",
        reason: "authorization",
      })
      expect(denyHits).toBe(3)
    } finally {
      denyRelease.resolve()
    }

    // Verify a slow older-started request carrying a restrictive policy never gets substituted with a fast older allow.
    const upEntered = Promise.withResolvers<void>()
    const upRelease = Promise.withResolvers<void>()
    let upHits = 0
    using upServer = serve(async (request) => {
      upHits++
      if (request.headers.get("authorization") === "Bearer old-token") {
        upEntered.resolve()
        await upRelease.promise
        return ok(restrict, '"v2"')
      }
      return upHits <= 2 ? ok(allow, '"v1"') : ok(restrict, '"v2"')
    })
    try {
      const client = createPolicyClient()
      const slow = client.get({ ...upServer.scope, token: "old-token", grantVersion: "v1" }, undefined, true)
      await upEntered.promise
      const fast = await client.get({ ...upServer.scope, token: "new-token", grantVersion: "v1" }, undefined, true)
      expect(fast).toMatchObject({ status: "ok", entry: { etag: '"v1"' } })
      upRelease.resolve()
      // Disagreement fails closed (never substitutes allow for restrict) and forces revalidation on the next read.
      expect(await slow).toEqual({ status: "unavailable", reason: "transport" })
      expect(await client.get({ ...upServer.scope, token: "new-token", grantVersion: "v1" })).toMatchObject({
        status: "ok",
        entry: { etag: '"v2"', policy: { policy: { client_configuration: { disable_client_byok: true } } } },
      })
      expect(upHits).toBe(3)
    } finally {
      upRelease.resolve()
    }

    // Verify a newer definitive invalid-response fences a delayed older allowing response.
    const invEntered = Promise.withResolvers<void>()
    const invRelease = Promise.withResolvers<void>()
    using invServer = serve(async (request) => {
      if (request.headers.get("authorization") === "Bearer old-token") {
        invEntered.resolve()
        await invRelease.promise
        return ok(allow, '"v1"')
      }
      return new Response("not-json", { status: 200, headers: { etag: '"bad"' } })
    })
    try {
      const client = createPolicyClient()
      const slow = client.get({ ...invServer.scope, token: "old-token", grantVersion: "v1" }, undefined, true)
      await invEntered.promise
      const fast = await client.get({ ...invServer.scope, token: "new-token", grantVersion: "v1" }, undefined, true)
      invRelease.resolve()
      expect(fast).toEqual({ status: "unavailable", reason: "invalid-response" })
      expect(await slow).toEqual({ status: "unavailable", reason: "invalid-response" })
    } finally {
      invRelease.resolve()
    }
  })
})
