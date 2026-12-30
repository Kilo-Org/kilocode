import { describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { brotliCompressSync } from "node:zlib"
import { match } from "../../core/src/util/wildcard"
import {
  createPolicyClient,
  decide,
  detail,
  MemberPolicySchema,
  type MemberPolicy,
  type PolicyEntry,
  type PolicyScope,
  type PolicyShell,
  type PolicyTool,
  unrestricted,
} from "@kilocode/kilo-gateway/permission-policy"
import fixtures from "./fixtures/permission-policy-v1.json"
import contract from "./fixtures/permission-policy-v2.json"
import customer from "./fixtures/customer-shell-layers.json"

function vector(id: string) {
  const found = contract.responses.find((response) => response.id === id)
  if (!found) throw new Error(`Missing policy vector: ${id}`)
  return found.data
}

const enabled = vector("managed-empty")
const disabled = vector("unmanaged-v1")
const tag = fixtures.conditional.etag
const org = enabled.organization_id
const other = "5d10f1cc-d595-41ee-8eb6-4a450d7c5ad3"

function policy(...layers: unknown[]): MemberPolicy {
  return MemberPolicySchema.parse({ ...enabled, policy: { agent_permissions: { layers } } })
}

const layered = policy(
  {
    schema_version: 2,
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
  },
  {
    schema_version: 2,
    tools: { websearch: "deny", external_directory: { rules: [{ pattern: "/shared/reference/*", action: "ask" }] } },
  },
)
const linux = policy({ schema_version: 2, tools: { browser_open: "ask" } })
const windows = policy(
  { schema_version: 2, tools: { browser_open: "ask" } },
  { schema_version: 2, tools: { browser_open: "deny" } },
)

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

function ok(policy: unknown = layered, etag = tag, status = 200) {
  return Response.json(policy, { status, headers: { etag } })
}

function notModified(etag?: string) {
  const fixture = fixtures.conditional.same_authorized_representation
  return new Response(fixture.body, { status: fixture.status, headers: etag === undefined ? {} : { etag } })
}

describe("member policy schema and evaluator", () => {
  test.each(contract.responses)("matches the pinned wire fixture $id", ({ data, accepted }) => {
    const parsed = MemberPolicySchema.safeParse(data)
    expect(parsed.success).toBe(accepted)
    if (parsed.success) expect(parsed.data).toStrictEqual(data)
  })

  test("keeps managed-empty and neutral policy distinct without adding a restriction", () => {
    for (const fixture of [enabled, disabled, fixtures.disabled]) {
      const parsed = MemberPolicySchema.parse(fixture)
      expect(decide(parsed, { tool: "bash" }, match)).toBeUndefined()
      expect(unrestricted(parsed)).toBe(true)
    }
  })

  test("applies the shared category vectors only to calls with runtime provenance", () => {
    const shared = MemberPolicySchema.parse(vector("shared-managed"))
    const url = "https://mcp.example.com/api/readonly"
    const mcp = (key: string, url?: string) => ({ kind: "mcp" as const, key, url })
    const custom = (source?: "plugin" | "project") => ({ kind: "custom" as const, key: "lint_report", source })
    const call = (origin: PolicyTool, tool = origin.key) => decide(shared, { tool, origins: [origin] }, match)
    expect(call(mcp("catalog_search", url))).toBe("allow")
    expect(call(mcp("catalog_search"))).toBe("deny")
    expect(call(mcp("catalog_search", "https://mcp.example.com/api/other"))).toBe("ask")
    expect(call(mcp("catalog_private", url))).toBe("deny")
    expect(call(mcp("catalog_*", url), "list_mcp_resources")).toBe("ask")
    expect(call(custom("plugin"))).toBe("allow")
    expect(call(custom("project"))).toBe("ask")
    expect(call(custom())).toBe("deny")
    expect(call(mcp("lint_report", url))).toBe("deny")
    expect(decide(shared, { tool: "lint_report" }, match)).toBeUndefined()
    expect(decide(shared, { tool: "catalog_search" }, match)).toBeUndefined()
    expect(decide(layered, { tool: "lint_report", origins: [custom()] }, match)).toBeUndefined()
    expect(decide(layered, { tool: "catalog_search", origins: [mcp("catalog_search")] }, match)).toBeUndefined()
    const alias = policy({ schema_version: 2, tools: { edit: "allow", write: "deny" } })
    expect(decide(alias, { tool: "edit", origins: [{ kind: "custom", key: "write" }] }, match)).toBe("deny")
  })

  test("matches literal normalized origins and case-sensitive serialized paths without decoding", () => {
    const parsed = policy({
      schema_version: 2,
      mcp_tools: {
        fallback: "deny",
        rules: [
          { pattern: "srv_?et", action: "ask" },
          { pattern: "srv_get", action: "allow", server: { url: "HTTPS://API.EXAMPLE.TEST:443/A%2FB/*" } },
          { pattern: "srv_get", action: "deny", server: { url: "https://api.example.test/A%2FB/private" } },
        ],
      },
    })
    const call = (url: string, key = "srv_get") =>
      decide(parsed, { tool: key, origins: [{ kind: "mcp", key, url }] }, () => true)
    const url = "https://api.example.test/A%2FB/public"
    expect(call(url)).toBe("allow")
    expect(call(url.replace("public", "private"))).toBe("deny")
    expect(call(url, "Srv_get")).toBe("deny")
    expect(call(url, "srv_set")).toBe("ask")
    expect(call(url, "srv_get_more")).toBe("deny")
    for (const other of [
      url.replace("https:", "http:"),
      url.replace(".test", ".test:444"),
      url.replace(".test", ".test:"),
      url.replace(".test", ".test.example.org"),
      url.replace("A%2FB", "A/B"),
      url.toLowerCase(),
      url.replace("//", "//user@"),
      `${url}?`,
      `${url}#fragment`,
      `${url}%zz`,
      "not an endpoint",
    ])
      expect(call(other)).toBe("ask")
  })

  test("never treats the space before a tool wildcard as optional shell arguments", () => {
    const parsed = policy({
      schema_version: 2,
      custom_tools: { fallback: "deny", rules: [{ pattern: "lint *", action: "allow" }] },
      mcp_tools: { fallback: "deny", rules: [{ pattern: "* *", action: "allow" }] },
    })
    const call = (origin: PolicyTool) => decide(parsed, { tool: origin.key, origins: [origin] }, match)
    expect(call({ kind: "custom", key: "lint" })).toBe("deny")
    expect(call({ kind: "custom", key: "lint file" })).toBe("allow")
    expect(call({ kind: "mcp", key: "catalog_search" })).toBe("deny")
  })

  test("applies resource rules for both a grouped permission and the registered custom key", () => {
    const parsed = policy({
      schema_version: 2,
      tools: {
        edit: { rules: [{ pattern: "/review/*", action: "ask" }], fallback: "allow" },
        write: { rules: [{ pattern: "/secret/*", action: "deny" }], fallback: "allow" },
      },
    })
    const call = (...resources: string[]) =>
      decide(parsed, { tool: "edit", resources, origins: [{ kind: "custom", key: "write" }] }, match)
    expect(call("/review/a", "/secret/b")).toBe("deny")
    expect(call("/review/a")).toBe("ask")
    expect(call("/other/a")).toBe("allow")
    expect(call()).toBe("allow")
  })

  test("keeps the complete server resource key and exact URL origins when applying category rules", () => {
    const url = "https://catalog.example.test/api"
    const parsed = policy({
      schema_version: 2,
      mcp_tools: {
        fallback: "allow",
        rules: [
          { pattern: "catalog_?", action: "deny" },
          { pattern: "catalog_*", action: "ask", server: { url } },
        ],
      },
    })
    const call = (key: string, url?: string) =>
      decide(parsed, { tool: "read_mcp_resource", origins: [{ kind: "mcp", key, url }] }, match)
    // The v2 server key is catalog_* (not catalog_). Its final character counts for `?`.
    expect(call("catalog_*")).toBe("deny")
    expect(call("catalog_*", url)).toBe("ask")
    for (const other of [url.replace(".test/", ".test./"), `${url}?a=1`, `${url}#fragment`, `${url}%zz`]) {
      expect(call("catalog_*", other)).toBe("deny")
      expect(call("catalog_search", other)).toBe("allow")
    }
  })

  test("combines category fallbacks, last matches, exact keys, servers and layers by strictness", () => {
    const parsed = policy(
      {
        schema_version: 2,
        tools: { lookup: "allow", "*": "deny", read_mcp_resource: "ask" },
        custom_tools: { fallback: "deny", rules: [] },
        mcp_tools: { fallback: "deny", rules: [{ pattern: "docs_*", action: "allow" }] },
      },
      {
        schema_version: 2,
        custom_tools: { fallback: "allow", rules: [] },
        mcp_tools: { fallback: "allow", rules: [{ pattern: "docs_delete", action: "ask" }] },
      },
    )
    const docs = { kind: "mcp", key: "docs_*" } as const
    expect(decide(parsed, { tool: "lookup", origins: [{ kind: "custom", key: "lookup" }] }, match)).toBe("deny")
    expect(decide(parsed, { tool: "list_mcp_resources", origins: [docs] }, match)).toBe("allow")
    expect(decide(parsed, { tool: "read_mcp_resource", origins: [docs] }, match)).toBe("ask")
    expect(decide(parsed, { tool: "docs_delete", origins: [{ ...docs, key: "docs_delete" }] }, match)).toBe("ask")
    const origins = [docs, { ...docs, key: "other_*" }]
    expect(decide(parsed, { tool: "list_mcp_resources", origins }, match)).toBe("deny")
    const deny = policy({ schema_version: 2, mcp_tools: { fallback: "deny", rules: [] } })
    expect(decide(deny, { tool: "list_mcp_resources", origins: [docs] }, match)).toBe("deny")
    expect(decide(deny, { tool: "docs_search", origins: [{ ...docs, key: "docs_search" }] }, match)).toBe("deny")
  })

  test("evaluates the shared shell block across enabled interpreters and refuses unsupported ones", () => {
    const shell = (id: string) => MemberPolicySchema.parse(vector(id))
    const bash = (commands: string[], uncertain = false) => ({
      kind: "bash" as const,
      commands,
      uncertain,
    })
    const shared = shell("deny-shell-fallback")
    expect(decide(shared, { tool: "bash", shell: bash(["git status -s"]) }, match)).toBe("allow")
    expect(decide(shared, { tool: "bash", shell: bash(["pwd"]) }, match)).toBe("deny")
    expect(decide(shared, { tool: "bash", shell: bash(["git status -s"], true) }, match)).toBe("deny")
    expect(decide(shared, { tool: "bash", shell: bash([], true) }, match)).toBe("deny")
    expect(decide(shared, { tool: "bash" }, match)).toBe("deny")
    expect(decide(shared, { tool: "bash", shell: { kind: "unsupported", commands: [], uncertain: true } }, match)).toBe(
      "deny",
    )

    const ps = (id: string) => shell(id)
    const psShell = (commands: string[], uncertain = false) => ({
      kind: "powershell" as const,
      edition: "unix" as const,
      commands,
      uncertain,
    })
    expect(decide(ps("deny-shell-fallback"), { tool: "bash", shell: psShell(["git status"]) }, match)).toBe("deny")
    const allowPs = MemberPolicySchema.parse({
      ...vector("managed-empty"),
      policy: {
        agent_permissions: {
          layers: [
            {
              schema_version: 2,
              shell: {
                allowed_shells: ["powershell"],
                fallback: "allow",
                rules: [{ pattern: "Get-ChildItem Internal *", action: "deny" }],
              },
            },
          ],
        },
      },
    })
    expect(decide(allowPs, { tool: "bash", shell: psShell(["Get-ChildItem"]) }, match)).toBe("allow")
    expect(decide(allowPs, { tool: "bash", shell: psShell(["Get-ChildItem Internal"]) }, match)).toBe("deny")
    expect(decide(allowPs, { tool: "bash", shell: bash(["Get-ChildItem"]) }, match)).toBe("deny")

    const askFallback = shell("ask-shell-fallback")
    expect(decide(askFallback, { tool: "bash", shell: bash(["printf hi"]) }, match)).toBe("allow")
    expect(decide(askFallback, { tool: "bash", shell: bash(["pwd"]) }, match)).toBe("ask")
    expect(decide(askFallback, { tool: "bash", shell: bash(["printf hi"], true) }, match)).toBe("ask")

    const future = shell("future-wire-shell")
    expect(decide(future, { tool: "bash", shell: bash(["pwd"]) }, match)).toBe("deny")
  })

  test.each(["sh", "dash", "ksh"] as const)("applies shared rules, allowed shells and uncertainty to %s", (kind) => {
    const parsed = policy({
      schema_version: 2,
      shell: {
        allowed_shells: ["bash", kind],
        fallback: "allow",
        rules: [
          { pattern: "git status *", action: "allow" },
          { pattern: "git diff *", action: "deny" },
        ],
      },
    })
    const shell = (commands: string[], uncertain = false): PolicyShell => ({ kind, commands, uncertain })
    expect(decide(parsed, { tool: "bash", shell: shell(["git status -s"]) }, match)).toBe("allow")
    expect(decide(parsed, { tool: "bash", shell: shell(["git diff --stat"]) }, match)).toBe("deny")
    expect(decide(parsed, { tool: "bash", shell: shell(["pwd"]) }, match)).toBe("allow")
    expect(decide(parsed, { tool: "bash", shell: shell(["git status -s"], true) }, match)).toBe("ask")
    expect(decide(parsed, { tool: "bash", shell: shell(["git diff --stat"], true) }, match)).toBe("deny")
    expect(decide(parsed, { tool: "bash", shell: shell([]) }, match)).toBe("ask")
    const denied = policy({ schema_version: 2, shell: { allowed_shells: ["bash"], fallback: "allow", rules: [] } })
    expect(decide(denied, { tool: "bash", shell: shell(["pwd"]) }, match)).toBe("deny")
  })

  test.each([
    ["*Secret*", "Get-Content Secret", "deny"],
    ["*Secret*", "Get-Content secret", "allow"],
    ["Get-ChildItem*Internal *", "GET-CHILDITEM Internal", "deny"],
    ["Get-ChildItem*Internal *", "get-childitem internal", "allow"],
    ["get-?ontent?Secret", "Get-Content Secret", "deny"],
    ["*Get-ChildItem*", "Microsoft.PowerShell.Management\\GET-CHILDITEM Internal", "deny"],
    ["*Get-ChildItem*", ".\\GET-CHILDITEM Internal", "allow"],
    ["*Get-Widget*", "GET-WIDGET Internal", "deny"],
    ["Get-Content C:/Data/*", "GET-CONTENT C:\\Data\\Secret", "deny"],
    ["Get-Content C:/Data/*", "GET-CONTENT C:\\data\\Secret", "allow"],
    ["Get-ChildItem*Internal *", "GCI Internal", "deny"],
    ["G?I*Internal *", "Get-ChildItem internal", "allow"],
    ["G?I*Internal *", "Get-ChildItem Internal", "deny"],
    ["gci *", "Microsoft.PowerShell.Management\\GET-CHILDITEM", "deny"],
    ["Microsoft.PowerShell.Management\\Get-ChildItem *", "Get-ChildItem Secret", "deny"],
    ["Microsoft.PowerShell.Management\\Get-ChildItem *", "GCI Secret", "deny"],
    ["Microsoft.PowerShell.Management\\gci *", "Get-ChildItem Secret", "allow"],
    ["Get-Clipboard *", "Microsoft.PowerShell.Management\\GCB", "deny"],
    ["Microsoft.PowerShell.Management\\GCB *", "Microsoft.PowerShell.Management\\Get-Clipboard", "deny"],
    ["Get-ChildItem *", "Microsoft.PowerShell.Management\\gci", "allow"],
    ["gci *", "Other.Module\\Get-ChildItem", "allow"],
    ["Get-ChildItem *", "gci.exe Internal", "allow"],
    ["Get-ChildItem *", ".\\gci Internal", "allow"],
    ["Get-ChildItem *", "bin/gci Internal", "allow"],
    ["Get-ChildItem *", "C:\\bin\\gci Internal", "allow"],
    ["Get-ChildItem *", "gci-extra Internal", "allow"],
    ["mkdir *", "MD Folder", "deny"],
    ["md *", "mkdir Folder", "allow"],
  ])("PowerShell rule %s matches by input position in %s", (pattern, command, expected) => {
    const parsed = policy({
      schema_version: 2,
      shell: { allowed_shells: ["powershell"], fallback: "allow", rules: [{ pattern, action: "deny" }] },
    })
    const shell: PolicyShell = { kind: "powershell", edition: "unix", commands: [command], uncertain: false }
    expect(decide(parsed, { tool: "bash", shell }, match)).toBe(expected)
  })

  test("a qualified cmdlet deny overrides an exported alias allow for every spelling", () => {
    const rules = [
      { pattern: "Microsoft.PowerShell.Management\\Get-Clipboard *", action: "deny" },
      { pattern: "gcb *", action: "allow" },
    ]
    const parsed = policy({ schema_version: 2, shell: { allowed_shells: ["powershell"], fallback: "deny", rules } })
    for (const name of [
      "gcb",
      "Get-Clipboard",
      "Microsoft.PowerShell.Management\\gcb",
      "Microsoft.PowerShell.Management\\Get-Clipboard",
    ]) {
      const shell: PolicyShell = { kind: "powershell", edition: "unix", commands: [name], uncertain: false }
      expect(decide(parsed, { tool: "bash", shell }, match)).toBe("deny")
    }
  })

  test("PowerShell folds aliases but not their native application targets", () => {
    const run = (edition: "unix" | "desktop", command: string, pattern: string) => {
      const rules = [{ pattern, action: "allow" }]
      const parsed = policy({ schema_version: 2, shell: { allowed_shells: ["powershell"], fallback: "deny", rules } })
      const shell: PolicyShell = { kind: "powershell", edition, commands: [command], uncertain: false }
      return decide(parsed, { tool: "bash", shell }, match)
    }
    expect(run("unix", "mkdir Folder", "MKDIR *")).toBe("deny")
    expect(run("unix", "md Folder", "MKDIR *")).toBe("deny")
    expect(run("unix", "Md Folder", "mkdir *")).toBe("allow")
    expect(run("unix", "mD Folder", "MD *")).toBe("allow")
    expect(run("desktop", "ise", "POWERSHELL_ISE.EXE")).toBe("deny")
  })

  test.each(["GCI", "dir", "get-CHILDitem", "Microsoft.PowerShell.Management\\Get-ChildItem"])(
    "applies last match per spelling and the strictest explicit result before fallback for %s",
    (name) => {
      const shell: PolicyShell = {
        kind: "powershell",
        edition: "unix",
        commands: [`${name} Internal`],
        uncertain: false,
      }
      const run = (fallback: string, ...entries: [string, string][]) => {
        const rules = entries.map(([pattern, action]) => ({ pattern, action }))
        const parsed = policy({ schema_version: 2, shell: { allowed_shells: ["powershell"], fallback, rules } })
        return decide(parsed, { tool: "bash", shell }, match)
      }
      expect(run("deny", ["dir *", "allow"])).toBe("allow")
      expect(run("deny", ["Get-ChildItem *", "ask"])).toBe("ask")
      expect(run("deny", ["gci *", "deny"], ["GCI Internal", "allow"])).toBe("allow")
      expect(run("allow", ["dir *", "ask"], ["gci *", "allow"])).toBe("ask")
      expect(run("allow", ["gci *", "deny"], ["Get-ChildItem *", "allow"])).toBe("deny")
      expect(run("allow", ["Get-ChildItem *", "deny"], ["dir *", "allow"])).toBe("deny")
      expect(run("deny", ["gci Other", "allow"])).toBe("deny")
    },
  )

  test.each([
    ["ls", "Get-ChildItem", "windows"],
    ["cat", "Get-Content", "windows"],
    ["rm", "Remove-Item", "windows"],
    ["curl", "Invoke-WebRequest", "desktop"],
    ["wget", "Invoke-WebRequest", "desktop"],
    ["sc", "Set-Content", "desktop"],
  ])("only recognizes %s as %s in the corresponding PowerShell runtimes", (alias, cmdlet, profile) => {
    const run = (shell: PolicyShell, name: string) =>
      decide(
        policy({
          schema_version: 2,
          shell: {
            allowed_shells: ["bash", "powershell"],
            fallback: "deny",
            rules: [{ pattern: name, action: "allow" }],
          },
        }),
        { tool: "bash", shell },
        match,
      )
    for (const edition of ["desktop", "windows", "unix"] as const) {
      const ps = (name: string) => ({ kind: "powershell" as const, edition, commands: [name], uncertain: false })
      const expected = edition === "desktop" || edition === profile ? "allow" : "deny"
      expect(run(ps(alias.toUpperCase()), cmdlet)).toBe(expected)
      expect(run(ps(cmdlet), alias)).toBe(expected)
      expect(run(ps(`${alias}.exe`), cmdlet)).toBe("deny")
    }
    expect(run({ kind: "bash", commands: [alias], uncertain: false }, cmdlet)).toBe("deny")
  })

  test("shell rules preserve native executable and argument case even with a case-insensitive resource matcher", () => {
    const parsed = policy({
      schema_version: 2,
      shell: {
        allowed_shells: ["bash", "powershell"],
        fallback: "deny",
        rules: ["git branch -d *", "head *", "my-tool *", "Get-Content File", "*\\Get-Content File"].map((pattern) => ({
          pattern,
          action: "allow",
        })),
      },
    })
    for (const kind of ["bash", "powershell"] as const) {
      const run = (command: string) =>
        decide(
          parsed,
          { tool: "bash", shell: { kind, edition: "unix", commands: [command], uncertain: false } },
          (input, pattern) => match(input, pattern, true),
        )
      expect(run("git branch -d feature")).toBe("allow")
      expect(run("git branch -D feature")).toBe("deny")
      expect(run("HEAD file")).toBe("deny")
      expect(run("MY-TOOL file")).toBe("deny")
      expect(run("GET-CONTENT File")).toBe(kind === "powershell" ? "allow" : "deny")
      expect(run("Get-Content file")).toBe("deny")
      expect(run("Microsoft.PowerShell.Management\\GET-CONTENT File")).toBe(kind === "powershell" ? "allow" : "deny")
      expect(run("bin\\GET-CONTENT File")).toBe("deny")
    }
  })

  test("combines shell layers with strictest-wins and keeps explicit tool rules independent", () => {
    const parsed = policy(
      {
        schema_version: 2,
        shell: { allowed_shells: ["bash"], fallback: "allow", rules: [{ pattern: "git *", action: "allow" }] },
      },
      {
        schema_version: 2,
        shell: { allowed_shells: ["bash"], fallback: "allow", rules: [{ pattern: "git status *", action: "deny" }] },
      },
    )
    const shell = { kind: "bash" as const, commands: ["git status"], uncertain: false }
    expect(decide(parsed, { tool: "bash", shell }, match)).toBe("deny")
    expect(decide(parsed, { tool: "bash", shell: { ...shell, commands: ["git log"] } }, match)).toBe("allow")
    expect(decide(parsed, { tool: "bash", shell: { kind: "unsupported", commands: [], uncertain: true } }, match)).toBe(
      "deny",
    )

    const mixed = policy(
      { schema_version: 2, tools: { bash: "ask", edit: "allow" } },
      {
        schema_version: 2,
        shell: { allowed_shells: ["bash"], fallback: "allow", rules: [{ pattern: "git *", action: "deny" }] },
      },
    )
    expect(decide(mixed, { tool: "bash", shell }, match)).toBe("deny")
    expect(decide(mixed, { tool: "bash", shell: { ...shell, commands: ["pwd"] } }, match)).toBe("ask")
    expect(decide(mixed, { tool: "edit" }, match)).toBe("allow")
    expect(decide(mixed, { tool: "external_directory" }, match)).toBeUndefined()
    const veto = policy(
      { schema_version: 2, tools: { bash: "deny" } },
      { schema_version: 2, shell: { allowed_shells: ["bash"], fallback: "allow", rules: [] } },
    )
    expect(decide(veto, { tool: "bash", shell }, match)).toBe("deny")
  })

  test("keeps customer All OS ask fallback plus Git and Windows Get-Content layers independent", () => {
    const parsed = policy(...customer.layers)
    const shell = (kind: "bash" | "powershell", command: string) => ({
      kind,
      ...(kind === "powershell" ? { edition: "unix" as const } : {}),
      commands: [command],
      uncertain: false,
    })

    expect(decide(parsed, { tool: "bash", shell: shell("bash", "git status --short") }, match)).toBe("allow")
    expect(decide(parsed, { tool: "bash", shell: shell("powershell", "git show --stat") }, match)).toBe("allow")
    expect(decide(parsed, { tool: "bash", shell: shell("powershell", "Get-Content src/allowed.txt") }, match)).toBe(
      "ask",
    )
    expect(decide(parsed, { tool: "bash", shell: shell("powershell", "echo unmatched") }, match)).toBe("ask")

    const windows = policy(customer.layers[1])
    expect(decide(windows, { tool: "bash", shell: shell("powershell", "Get-Content src/allowed.txt") }, match)).toBe(
      "allow",
    )
  })

  test("reports safe denial provenance with deterministic shell, rule and fallback precedence", () => {
    const tool = policy({ schema_version: 2, tools: { websearch: "deny" } })
    expect(detail(tool, { tool: "websearch" }, match)).toEqual({
      action: "deny",
      denial: { reason: "rule", subject: "tool" },
    })

    const custom = policy({
      schema_version: 2,
      custom_tools: { fallback: "deny", rules: [{ pattern: "blocked_*", action: "deny", source: "plugin" }] },
    })
    expect(
      detail(
        custom,
        { tool: "blocked_call", origins: [{ kind: "custom", key: "blocked_call", source: "plugin" }] },
        match,
      ),
    ).toEqual({ action: "deny", denial: { reason: "rule", subject: "tool" } })
    expect(
      detail(custom, { tool: "other_call", origins: [{ kind: "custom", key: "other_call", source: "plugin" }] }, match),
    ).toEqual({ action: "deny", denial: { reason: "fallback", subject: "tool" } })

    const shell = policy({
      schema_version: 2,
      shell: {
        allowed_shells: ["bash"],
        fallback: "deny",
        rules: [{ pattern: "git diff *", action: "deny" }],
      },
    })
    const bash = (command: string) => ({ kind: "bash" as const, commands: [command], uncertain: false })
    expect(detail(shell, { tool: "bash", shell: bash("git diff --stat") }, match)).toEqual({
      action: "deny",
      denial: { reason: "rule", subject: "command" },
    })
    expect(detail(shell, { tool: "bash", shell: bash("pwd") }, match)).toEqual({
      action: "deny",
      denial: { reason: "fallback", subject: "command" },
    })
    expect(detail(shell, { tool: "bash", shell: { kind: "zsh", commands: ["pwd"], uncertain: false } }, match)).toEqual(
      { action: "deny", denial: { reason: "shell", subject: "shell" } },
    )

    const layered = policy(
      { schema_version: 2, custom_tools: { fallback: "deny", rules: [] } },
      { schema_version: 2, tools: { bash: "deny" } },
      { schema_version: 2, shell: { allowed_shells: [], fallback: "allow", rules: [] } },
    )
    const input = {
      tool: "bash",
      shell: bash("secret-command"),
      origins: [{ kind: "custom", key: "hidden_tool" }],
    } as const
    const result = detail(layered, input, match)
    expect(result).toEqual({ action: "deny", denial: { reason: "shell", subject: "shell" } })
    const serialized = JSON.stringify(result)
    expect(serialized).not.toContain("secret-command")
    expect(serialized).not.toContain("hidden_tool")
    expect(serialized).not.toContain("bash")
  })

  test("matches layered decisions without changing local matcher input", () => {
    for (const row of fixtures.layered_expectations.tools) {
      const decision = decide(layered, { tool: row.tool, resources: row.resource ? [row.resource] : undefined }, match)
      expect(decision).toBe(row.decision === "inherit" ? undefined : row.decision)
    }
    expect(decide(windows, { tool: "browser_open" }, match)).toBe("deny")
    expect(decide(linux, { tool: "browser_open" }, match)).toBe("ask")
    expect(unrestricted(layered)).toBe(false)
    expect(decide(layered, { tool: "webfetch", resources: ["https://DOCS.example.test/start"] }, match)).toBe("allow")
    expect(decide(layered, { tool: "webfetch", resources: ["https://other.example.test/start"] }, match)).toBe("ask")
  })

  test("matches exact tool keys and applies unmatched fallbacks independently for each resource and layer", () => {
    const parsed = policy(
      {
        schema_version: 2,
        unrestricted_mode: "allow",
        tools: {
          "*": "deny",
          mcp_read: { rules: [{ pattern: "/shared/*", action: "allow" }], fallback: "ask" },
          external_directory: { rules: [{ pattern: "/shared/*", action: "deny" }] },
        },
      },
      { schema_version: 2, unrestricted_mode: "deny", tools: { mcp_read: "allow", bash: "ask" } },
    )
    expect(decide(parsed, { tool: "mcp_read", resources: ["/shared/a"] }, match)).toBe("allow")
    expect(decide(parsed, { tool: "mcp_read", resources: ["/shared/a", "/other/b"] }, match)).toBe("ask")
    expect(decide(parsed, { tool: "mcp_read" }, match)).toBe("ask")
    expect(decide(parsed, { tool: "external_directory", resources: ["/shared/a"] }, match)).toBe("deny")
    expect(decide(parsed, { tool: "mcp_write", resources: ["/shared/a"] }, match)).toBeUndefined()
    expect(decide(parsed, { tool: "bash" }, match)).toBe("ask")
    expect(unrestricted(parsed)).toBe(false)
  })

  test("validates URL glob constraints without attempting to use them as endpoints", () => {
    for (const [url, accepted] of [
      ["HTTPS://example.invalid:443", true],
      ["http://[::1]:8888/path/%ab/*", true],
      ["https://example.invalid/a%2E/b", true],
      ["ftp://example.invalid/a", false],
      ["https://*.example.invalid/a", false],
      ["https://%2a.example.invalid/a", false],
      ["https://example.invalid:100000/a", false],
      ["https://user@example.invalid/a", false],
      ["https://example.invalid/a b", false],
      ["https://example.invalid/a?b", false],
      ["https://example.invalid/a#b", false],
      ["https://example.invalid/a\\b", false],
      ["https://example.invalid/a/%Q0", false],
      ["https://example.invalid/a/.%2e/b", false],
    ] as const) {
      const rules = [{ pattern: "catalog_*", action: "ask", server: { url } }]
      const layers = [{ schema_version: 2, mcp_tools: { fallback: "deny", rules } }]
      const data = { ...enabled, policy: { agent_permissions: { layers } } }
      expect(MemberPolicySchema.safeParse(data).success).toBe(accepted)
    }
  })

  test("accepts each true-only Client Configuration flag independently and in combination", () => {
    const flags = ["disable_auto_approve", "disable_telemetry", "hide_session_dollar_values", "disable_client_byok"]
    const document = (client_configuration: unknown) => ({ ...enabled, policy: { client_configuration } })
    for (const flag of flags) {
      const valid = document({ [flag]: true })
      expect(MemberPolicySchema.parse(valid)).toStrictEqual(valid)
      for (const value of [false, null, 1, "true"]) {
        expect(MemberPolicySchema.safeParse(document({ [flag]: value })).success).toBe(false)
      }
    }
    const all = document(Object.fromEntries(flags.map((flag) => [flag, true])))
    expect(MemberPolicySchema.parse(all)).toStrictEqual(all)
    for (const value of [{}, null, [], { auto_approve: true }, { disableClientByok: true }, { layers: [] }]) {
      expect(MemberPolicySchema.safeParse(document(value)).success).toBe(false)
    }
    expect(MemberPolicySchema.safeParse({ ...all, managed: false }).success).toBe(false)
  })

  test("rejects unsupported and unbounded documents without dropping rules or layers", () => {
    const agent = (...layers: unknown[]) => ({ ...enabled, policy: { agent_permissions: { layers } } })
    const tools = (tools: unknown) => agent({ schema_version: 2, tools })
    const rules = Array.from({ length: 40 }, () => ({ pattern: "\u00e9".repeat(300), action: "allow" }))
    const shell = { allowed_shells: ["bash"], fallback: "ask", rules }
    const layer = { schema_version: 2, shell }
    const agents = Array.from({ length: 202 }, () => ({ schema_version: 2 }))
    expect(MemberPolicySchema.safeParse(agent(...agents)).success).toBe(true)
    expect(MemberPolicySchema.safeParse(agent(layer)).success).toBe(true)
    for (const data of [
      fixtures.layered,
      { ...fixtures.layered, managed: false },
      { ...disabled, policy: { client_configuration: { disable_telemetry: true } } },
      { ...disabled, policy: undefined },
      { ...enabled, managed: null },
      { ...enabled, max_age_seconds: 0 },
      { ...enabled, max_age_seconds: 301 },
      { ...enabled, policy: { extra: {} } },
      { ...enabled, policy: { client_access: { layers: [{ schema_version: 1, mode: "blocklist", clients: [] }] } } },
      { ...enabled, policy: { model_catalog: {} } },
      { ...enabled, revision: 1.5 },
      agent(),
      agent(...agents, { schema_version: 2 }),
      agent(...Array.from({ length: 12 }, () => layer)),
      agent({ ...layer, shell: { ...shell, rules: [...rules, ...rules] } }),
      agent({ ...layer, shell: { bash: { fallback: "ask", rules: [] } } }),
      agent({ ...layer, shell: { ...shell, allowed_shells: ["bash", "bash"] } }),
      agent({ ...layer, shell: { ...shell, allowed_shells: ["PowerShell"] } }),
      agent({ ...layer, shell: { ...shell, allowed_shells: Array.from({ length: 17 }, (_, i) => `shell-${i}`) } }),
      agent({ ...layer, shell: { ...shell, fallback: undefined } }),
      agent({ schema_version: 2, by_os: { linux: {} } }),
      agent({ schema_version: 2, id: "policy", name: "Named policy" }),
      agent({ schema_version: 2, auto_approve: "deny" }),
      agent({ schema_version: 2, mcp_tools: { fallback: "deny" } }),
      agent({
        schema_version: 2,
        mcp_tools: { fallback: "deny", rules: [{ pattern: "*", action: "allow", server: { command: "ignored" } }] },
      }),
      agent({
        schema_version: 2,
        custom_tools: { fallback: "deny", rules: [{ pattern: "*", action: "allow", source: "unknown" }] },
      }),
      agent({ tools: {} }),
      tools({ bash: { rules: [] } }),
      tools(JSON.parse('{"__proto__":"deny"}')),
      tools({ "tool with space": "allow" }),
      tools(Object.fromEntries(Array.from({ length: 101 }, (_, index) => [`tool${index}`, "allow"]))),
      tools({ edit: { rules: Array.from({ length: 101 }, () => ({ pattern: "*", action: "allow" })) } }),
      tools({ edit: { rules: [{ pattern: "a\u001fb", action: "allow" }] } }),
      tools({ edit: { rules: [{ pattern: " ", action: "allow" }] } }),
      tools({ edit: { rules: [{ pattern: "a".repeat(513), action: "allow" }] } }),
    ]) {
      expect(MemberPolicySchema.safeParse(data).success).toBe(false)
    }
  })
})

describe("member policy fetch and cache", () => {
  test.each(contract.encoded)(
    "rejects the raw wire fixture $id before interpreting managed state",
    async ({ json }) => {
      using http = serve(() => new Response(json, { headers: { etag: tag } }))
      expect(await createPolicyClient().get(http.scope)).toEqual({ status: "unavailable", reason: "invalid-response" })
    },
  )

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
    const first = { status: "ok", entry: { policy: layered, etag: tag, validatedAt: clock } }
    expect(await createPolicyClient({ now, storage }).get(http.scope)).toEqual(first)
    clock += 299_999
    const restarted = createPolicyClient({ now, storage, maxAge: 600_000 })
    expect(await restarted.get(http.scope)).toEqual(first)
    expect(seen).toEqual([null])
    clock++
    const renewed = { status: "ok", entry: { policy: layered, etag: tag, validatedAt: clock } }
    expect(await Promise.all([restarted.get(http.scope), restarted.get(http.scope)])).toEqual([renewed, renewed])
    expect(seen).toEqual([null, tag])
    expect([...disk.values()]).toEqual([renewed.entry])
    expect(await createPolicyClient({ now, storage }).get(http.scope)).toEqual(renewed)
    expect(seen).toEqual([null, tag])
  })

  test("does not authorize an unexpired managed v1 disk entry or use its validator after upgrading", async () => {
    const seen: (string | null)[] = []
    const prior = '"old-v1"'
    using http = serve((req) => {
      seen.push(req.headers.get("if-none-match"))
      if (seen.length === 1) return notModified(prior)
      if (seen.length === 2) return ok(enabled)
      return notModified(tag)
    })
    const disk = new Map<string, unknown>()
    const { origin, organization, account, token, os } = http.scope
    const key = createHash("sha256")
      .update(JSON.stringify([origin, organization, account, token, os]))
      .digest("hex")
    disk.set(key, { policy: fixtures.layered, etag: prior, validatedAt: 100 })
    let clock = 101
    const storage = {
      async read(key: string) {
        return disk.get(key)
      },
      async write(key: string, entry: PolicyEntry) {
        disk.set(key, entry)
      },
    }
    const create = () => createPolicyClient({ storage, now: () => clock, maxAge: 10 })
    expect(await create().get(http.scope)).toEqual({ status: "unavailable", reason: "invalid-response" })
    expect(await create().get(http.scope)).toMatchObject({ status: "ok", entry: { policy: enabled, validatedAt: 101 } })
    clock = 111
    expect(await create().get(http.scope)).toMatchObject({ status: "ok", entry: { policy: enabled, validatedAt: 111 } })
    expect(seen).toEqual([null, null, tag])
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
      const tag = `"${query}"`
      const policy = query === "?os=windows" ? windows : linux
      return conditional === tag ? notModified(tag) : ok(policy, tag)
    })
    const { origin, account, organization, token } = http.scope
    const old = createHash("sha256")
      .update(JSON.stringify([origin, organization, account, token]))
      .digest("hex")
    const disk = new Map<string, PolicyEntry>([
      [old, { policy: MemberPolicySchema.parse(fixtures.disabled), etag: '"legacy"', validatedAt: 0 }],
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
    for (const os of [undefined, "darwin", "Windows", "", "linux&os=windows"]) {
      const scope = { ...http.scope }
      Reflect.set(scope, "os", os)
      expect(await client.get(scope)).toEqual({
        status: "unavailable",
        reason: "invalid-response",
      })
    }
    expect(seen).toEqual([])
    const results = await Promise.all(variants.map((os) => client.get({ ...http.scope, os })))
    for (const [index, os] of variants.entries()) {
      const policy = os === "windows" ? windows : linux
      expect(results.at(index)).toEqual({ status: "ok", entry: { policy, etag: `"?os=${os}"`, validatedAt: 0 } })
    }
    expect(seen).toHaveLength(4)
    for (const os of variants) expect(seen).toContainEqual([`?os=${os}`, null])
    expect(disk.size).toBe(5)
    const restarted = create()
    for (const [index, os] of variants.entries()) {
      expect(results.at(index)).toEqual(await restarted.get({ ...http.scope, os }))
    }
    expect(seen).toHaveLength(4)
    clock = 10
    for (const os of variants) expect((await restarted.get({ ...http.scope, os })).status).toBe("ok")
    expect(seen.slice(4)).toEqual(variants.map((os) => [`?os=${os}`, `"?os=${os}"`]))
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
    for (const reason of ["invalid-response", "invalid-response", "authorization", "authorization", "transport"]) {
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
      () =>
        new Response(
          JSON.stringify(enabled).replace(
            '"policy":{}',
            '"policy":{"agent_permissions":{"layers":[{"schema_version":2,"tools":{"edit":"deny","\\u0065dit":"allow"}}]}}',
          ),
          { headers: { etag: tag } },
        ),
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
    const future = [vector("managed-v1"), vector("managed-future-version"), vector("managed-mixed-layer-version")]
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
      { policy: vector("managed-future-version"), etag: tag, validatedAt: 100 },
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
})
