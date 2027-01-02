import { describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { brotliCompressSync } from "node:zlib"
import { KiloPermissionPolicy } from "../src/index.js"
import fixtures from "./fixtures/permission-policy-v1.json"
import contract from "./fixtures/permission-policy-v2.json"

const { createPolicyClient, decide, parse, unrestricted } = KiloPermissionPolicy
type MemberPolicy = KiloPermissionPolicy.MemberPolicy
type PolicyEntry = KiloPermissionPolicy.PolicyEntry
type PolicyScope = KiloPermissionPolicy.PolicyScope
type PolicyResult = KiloPermissionPolicy.PolicyResult

// The wildcard matcher callers pass into decide (packages/core/src/util/wildcard.ts), copied here because this
// logic package imports no @opencode/* module.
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

function vector(id: string) {
  const found = contract.responses.find((response) => response.id === id)
  if (!found) throw new Error(`Missing policy vector: ${id}`)
  return found.data
}

function parsed(value: unknown): MemberPolicy {
  const result = parse(value)
  if (!result) throw new Error("Expected a valid member policy")
  return result
}

const valid = (value: unknown) => parse(value) !== undefined

const enabled = vector("managed-empty")
const disabled = vector("unmanaged-v1")
const tag = fixtures.conditional.etag
const org = enabled.organization_id
const other = "5d10f1cc-d595-41ee-8eb6-4a450d7c5ad3"

function policy(...layers: unknown[]): MemberPolicy {
  return parsed({ ...enabled, policy: { agent_permissions: { layers } } })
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
    const result = parse(data)
    expect(result !== undefined).toBe(accepted)
    if (result) expect(result as unknown).toStrictEqual(data)
  })

  test("keeps managed-empty and neutral policy distinct without adding a restriction", () => {
    for (const fixture of [enabled, disabled]) {
      const value = parsed(fixture)
      expect(decide(value, { tool: "bash" }, match)).toBeUndefined()
      expect(unrestricted(value)).toBe(true)
    }
  })

  test("shell sections evaluate without making other tools fail closed", () => {
    // The shared-managed vector carries shell, MCP and custom sections; MCP/custom are still fail-closed, so a
    // shell-only layer is used to check the shell evaluator and the other sections to check the deny.
    const layer = (vector("shared-managed") as { policy: { agent_permissions: { layers: Record<string, unknown>[] } } })
      .policy.agent_permissions.layers[0]
    const shellOnly = policy({
      schema_version: 2,
      tools: layer.tools,
      shell: layer.shell,
      unrestricted_mode: layer.unrestricted_mode,
    })
    expect(decide(shellOnly, { tool: "edit" }, match)).toBeUndefined()
    expect(
      decide(shellOnly, { tool: "bash", shell: { kind: "bash", commands: ["git diff x"], uncertain: false } }, match),
    ).toBe("deny")
    expect(
      decide(shellOnly, { tool: "bash", shell: { kind: "bash", commands: ["git status x"], uncertain: false } }, match),
    ).toBe("allow")
    const value = parsed(vector("shared-managed"))
    expect(decide(value, { tool: "edit" }, match)).toBe("deny")
    for (const id of ["future-wire-shell", "deny-shell-fallback", "ask-shell-fallback"]) {
      const current = parsed(vector(id))
      expect(
        decide(current, { tool: "bash", shell: { kind: "bash", commands: ["git status"], uncertain: false } }, match),
      ).toBeDefined()
    }
  })

  test("refuses unsupported MCP and custom sections in later layers despite an earlier tool allow", () => {
    for (const section of [{ mcp_tools: { fallback: "allow", rules: [] } }, { custom_tools: { fallback: "allow", rules: [] } }]) {
      const value = policy({ schema_version: 2, tools: { edit: "allow" } }, { schema_version: 2, ...section })
      expect(decide(value, { tool: "edit" }, match)).toBe("deny")
    }
  })

  test("evaluates the shared shell block across enabled interpreters and refuses unsupported ones", () => {
    const shell = (id: string) => parsed(vector(id))
    const bash = (commands: string[], uncertain = false): KiloPermissionPolicy.PolicyShell => ({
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
    const psShell = (commands: string[], uncertain = false): KiloPermissionPolicy.PolicyShell => ({
      kind: "powershell" as const,
      edition: "unix" as const,
      commands,
      uncertain,
    })
    expect(decide(ps("deny-shell-fallback"), { tool: "bash", shell: psShell(["git status"]) }, match)).toBe("deny")
    const allowPs = parsed({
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
    ["Get-Clipboard *", "Microsoft.PowerShell.Management\\GCB", "deny"],
    ["Get-ChildItem *", "Microsoft.PowerShell.Management\\gci", "allow"],
    ["gci *", "Other.Module\\Get-ChildItem", "allow"],
    ["Get-ChildItem *", "gci.exe Internal", "allow"],
    ["Get-ChildItem *", ".\\gci Internal", "allow"],
    ["Get-ChildItem *", "bin/gci Internal", "allow"],
    ["Get-ChildItem *", "C:\\bin\\gci Internal", "allow"],
    ["Get-ChildItem *", "gci-extra Internal", "allow"],
    ["microsoft.powershell.management\\get-childitem *", "gci Internal", "deny"],
    ["microsoft.powershell.management\\get-childitem *", "dir Internal", "deny"],
    ["mkdir *", "MD Folder", "deny"],
    ["md *", "mkdir Folder", "allow"],
  ] as const)("PowerShell rule %s matches by input position in %s", (pattern, command, expected) => {
    const parsed = policy({
      schema_version: 2,
      shell: { allowed_shells: ["powershell"], fallback: "allow", rules: [{ pattern, action: "deny" }] },
    })
    const shell: KiloPermissionPolicy.PolicyShell = { kind: "powershell", edition: "unix", commands: [command], uncertain: false }
    expect(decide(parsed, { tool: "bash", shell }, match)).toBe(expected)
  })

  test.each(["GCI", "dir", "get-CHILDitem"])(
    "applies last match per spelling and the strictest explicit result before fallback for %s",
    (name) => {
      const shell: KiloPermissionPolicy.PolicyShell = { kind: "powershell", edition: "unix", commands: [`${name} Internal`], uncertain: false }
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

  test("strips the PowerShell call operator and command-name quotes before matching", () => {
    const value = policy({
      schema_version: 2,
      shell: {
        allowed_shells: ["powershell"],
        fallback: "allow",
        rules: [
          { pattern: "Get-ChildItem Internal *", action: "deny" },
          { pattern: "./script.ps1 *", action: "deny" },
          { pattern: "C:/Program Files/PowerShell/7/pwsh.exe *", action: "deny" },
          { pattern: "notepad.exe *", action: "deny" },
        ],
      },
    })
    const run = (command: string) =>
      decide(
        value,
        { tool: "bash", shell: { kind: "powershell", edition: "unix", commands: [command], uncertain: false } },
        match,
      )
    expect(run("& Get-ChildItem Internal")).toBe("deny")
    expect(run('& "Get-ChildItem" Internal')).toBe("deny")
    expect(run('&"Get-ChildItem" Internal')).toBe("deny")
    expect(run("& 'gci' Internal")).toBe("deny")
    expect(run(". .\\script.ps1 arg")).toBe("deny")
    expect(run('& "C:\\Program Files\\PowerShell\\7\\pwsh.exe" -c x')).toBe("deny")
    expect(run('& "notepad.exe" C:\\secret.txt')).toBe("deny")
    expect(run("& Get-ChildItem Other")).toBe("allow")
    expect(run("& .\\Get-ChildItem Internal")).toBe("allow")
  })

  test("decodes PowerShell backtick escapes, mixed quotes, and normalized arguments", () => {
    const value = policy({
      schema_version: 2,
      shell: {
        allowed_shells: ["powershell"],
        fallback: "allow",
        rules: [
          { pattern: "Get-ChildItem Internal *", action: "deny" },
          { pattern: "Get-Content *Secret", action: "deny" },
          { pattern: "Get-Content C:/Data/*", action: "deny" },
          { pattern: "Invoke-ProbeA *", action: "deny" },
        ],
      },
    })
    const run = (command: string) =>
      decide(
        value,
        { tool: "bash", shell: { kind: "powershell", edition: "unix", commands: [command], uncertain: false } },
        match,
      )
    expect(run("Get-`ChildItem Internal")).toBe("deny")
    expect(run("`Get-ChildItem Internal")).toBe("deny")
    expect(run("Get-ChildItem Int`u{65}rnal")).toBe("deny")
    expect(run('& "Get-`ChildItem" Internal')).toBe("deny")
    expect(run('Get-"ChildItem" Internal')).toBe("deny")
    expect(run("Inv'oke'-ProbeA x")).toBe("deny")
    expect(run('Inv"oke"-ProbeA x')).toBe("deny")
    expect(run('Get-ChildItem "Internal"')).toBe("deny")
    expect(run("Get-ChildItem   Internal")).toBe("deny")
    expect(run("Get-ChildItem Internal # trailing comment")).toBe("deny")
    expect(run("Get-ChildItem <# comment #> Internal")).toBe("deny")
    expect(run('Get-Content "C:\\Data\\Sec`u{72}et"')).toBe("deny")
    expect(run("Get-Content \"it's\" C:\\Data\\Sec`u{72}et")).toBe("deny")
    expect(run('Get-Content "C:\\Data\\other"')).toBe("deny")
    expect(run("Get-ChildItem 'Int`u{65}rnal'")).toBe("allow")
    expect(run("Get-`ChildItem Other")).toBe("allow")
  })

  test.each(["bash", "zsh"] as const)(
    "strips POSIX assignments and precommand wrappers for %s without treating lookups as execution",
    (kind) => {
      const value = policy({
        schema_version: 2,
        shell: {
          allowed_shells: [kind],
          fallback: "allow",
          rules: [
            { pattern: "rm *", action: "deny" },
            { pattern: "git diff *", action: "deny" },
            { pattern: "git diff a>b *", action: "deny" },
          ],
        },
      })
      const run = (command: string) =>
        decide(value, { tool: "bash", shell: { kind, commands: [command], uncertain: false } }, match)
      for (const command of [
        "FOO=bar rm -rf x",
        'FOO="a b" BAR=1 rm -rf x',
        'FOO="a>b" rm -rf x',
        "FOO='a>b' rm -rf x",
        "'rm' -rf x",
        '"rm" -rf x',
        "$'rm' -rf x",
        '$"rm" -rf x',
        "$'\\x72m' -rf x",
        "\\rm -rf x",
        "FOO=bar 'rm' -rf x",
        "A[0]=x rm -rf x",
        ">/dev/null rm -rf x",
        "2>/dev/null rm -rf x",
        "{fd}>/dev/null rm -rf x",
        "> /dev/null rm -rf x",
        "rm>/dev/null -rf x",
        "rm 2>/dev/null -rf x",
        "rm &>/dev/null -rf x",
        "rm >>/dev/null -rf x",
        "rm 2>&1 -rf x",
        "rm <<< data -rf x",
        "rm <input -rf x",
        "rm < input -rf x",
        "git 'diff' x",
        "git d\\iff x",
        'git diff "a>b" x',
        'git diff $"a>b" x',
        "git \\\ndiff x",
        'git "di\\\nff" x',
        "git >out diff x",
        "git >>out diff x",
        "git 2>&1 diff x",
        "command rm -rf x",
        "command -p rm -rf x",
        "command -- rm -rf x",
        "builtin rm -rf x",
        "exec rm -rf x",
        "exec -l rm -rf x",
        "exec -a foo rm -rf x",
        "exec -aname rm -rf x",
        "exec -la foo git diff",
        "time rm -rf x",
        "time -p rm -rf x",
        "env LANG=C git diff",
        "env -i git diff",
        "env -u LANG git diff",
        "env -uLANG git diff",
        "env --chdir . git diff",
        "env --chdir=/tmp git diff",
        "env --unset=LANG git diff",
        "env -C/tmp git diff",
        "env --default-signal=PIPE rm -rf x",
        "env --block-signal=PIPE rm -rf x",
        "env --ignore-signal=INT rm -rf x",
        "env --argv0=foo rm -rf x",
        "env -P /usr/bin rm -rf x",
        "env -a foo rm -rf x",
        "env -S 'git diff' x",
        "env -S'git diff'",
        "env -S 'rm' -rf /",
        "env -S 'git diff' --cached",
        "env -S 'rm\\_-rf\\_/etc'",
        "env -S '-i rm -rf x'",
        "env -S 'FOO=bar rm -rf x'",
        "env -S 'rm \"a b\"'",
        "env -iS'LANG=C git diff'",
        "env --split-string 'git diff' x",
        "env --split-string='git diff' x",
        'env "MESSAGE=hello world" git diff',
        "! rm -rf x",
        "coproc rm -rf x",
      ]) {
        expect(run(command)).toBe("deny")
      }
      expect(run("env --totally-unknown rm -rf x")).toBe("ask")
      expect(run("env -Z rm -rf x")).toBe("ask")
      expect(run("command -v git")).toBe("allow")
      expect(run("command -V git")).toBe("allow")
      if (kind === "zsh") {
        expect(run("- rm -rf x")).toBe("deny")
        expect(run("noglob git diff x")).toBe("deny")
        expect(run("nocorrect noglob git diff x")).toBe("deny")
      }
      expect(run("ls FOO=bar")).toBe("allow")
    },
  )

  test("keeps a matching deny when the parse is uncertain and asks for unmatched commands", () => {
    const value = policy({
      schema_version: 2,
      shell: {
        allowed_shells: ["bash"],
        fallback: "allow",
        rules: [{ pattern: "rm *", action: "deny" }],
      },
    })
    const run = (command: string) =>
      decide(value, { tool: "bash", shell: { kind: "bash", commands: [command], uncertain: true } }, match)
    expect(run("rm -rf x")).toBe("deny")
    expect(run("ls")).toBe("ask")
  })

  test.each([
    ["ls", "Get-ChildItem", "windows"],
    ["cat", "Get-Content", "windows"],
    ["rm", "Remove-Item", "windows"],
    ["curl", "Invoke-WebRequest", "desktop"],
    ["wget", "Invoke-WebRequest", "desktop"],
    ["sc", "Set-Content", "desktop"],
  ])("only recognizes %s as %s in the corresponding PowerShell runtimes", (alias, cmdlet, profile) => {
    const run = (shell: KiloPermissionPolicy.PolicyShell, name: string) =>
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
      const ps = (name: string): KiloPermissionPolicy.PolicyShell => ({ kind: "powershell" as const, edition, commands: [name], uncertain: false })
      const expected = edition === "desktop" || edition === profile ? "allow" : "deny"
      expect(run(ps(alias.toUpperCase()), cmdlet)).toBe(expected)
      expect(run(ps(cmdlet), alias)).toBe(expected)
      expect(run(ps(`${alias}.exe`), cmdlet)).toBe("deny")
    }
    expect(run({ kind: "bash", commands: [alias], uncertain: false } as KiloPermissionPolicy.PolicyShell, cmdlet)).toBe("deny")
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
          { tool: "bash", shell: { kind, edition: "unix", commands: [command], uncertain: false } as KiloPermissionPolicy.PolicyShell },
          match,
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
    const shell: KiloPermissionPolicy.PolicyShell = { kind: "bash" as const, commands: ["git status"], uncertain: false }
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

  test("matches layered decisions without changing local matcher input", () => {
    expect(decide(layered, { tool: "edit" }, match)).toBe("allow")
    expect(decide(layered, { tool: "websearch" }, match)).toBe("deny")
    expect(decide(layered, { tool: "webfetch", resources: ["https://DOCS.example.test/start"] }, match)).toBe("allow")
    expect(decide(layered, { tool: "webfetch", resources: ["https://other.example.test/start"] }, match)).toBe("ask")
    expect(decide(layered, { tool: "external_directory", resources: ["/shared/reference/doc"] }, match)).toBe("ask")
    expect(decide(layered, { tool: "external_directory", resources: ["/other"] }, match)).toBeUndefined()
    expect(decide(windows, { tool: "browser_open" }, match)).toBe("deny")
    expect(decide(linux, { tool: "browser_open" }, match)).toBe("ask")
    expect(unrestricted(layered)).toBe(false)
  })

  test("matches exact tool keys and applies unmatched fallbacks independently for each resource and layer", () => {
    const value = policy(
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
    expect(decide(value, { tool: "mcp_read", resources: ["/shared/a"] }, match)).toBe("allow")
    expect(decide(value, { tool: "mcp_read", resources: ["/shared/a", "/other/b"] }, match)).toBe("ask")
    expect(decide(value, { tool: "mcp_read" }, match)).toBe("ask")
    expect(decide(value, { tool: "external_directory", resources: ["/shared/a"] }, match)).toBe("deny")
    expect(decide(value, { tool: "mcp_write", resources: ["/shared/a"] }, match)).toBeUndefined()
    expect(decide(value, { tool: "bash" }, match)).toBe("ask")
    expect(unrestricted(value)).toBe(false)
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
      expect(valid(data)).toBe(accepted)
    }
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
    for (const value of [{}, null, [], { auto_approve: true }, { disableClientByok: true }, { layers: [] }]) {
      expect(valid(document(value))).toBe(false)
    }
    expect(valid({ ...all, managed: false })).toBe(false)
  })

  test("rejects unsupported and unbounded documents without dropping rules or layers", () => {
    const agent = (...layers: unknown[]) => ({ ...enabled, policy: { agent_permissions: { layers } } })
    const tools = (tools: unknown) => agent({ schema_version: 2, tools })
    const rules = Array.from({ length: 40 }, () => ({ pattern: "\u00e9".repeat(300), action: "allow" }))
    const shell = { allowed_shells: ["bash"], fallback: "ask", rules }
    const layer = { schema_version: 2, shell }
    const agents = Array.from({ length: 202 }, () => ({ schema_version: 2 }))
    expect(valid(agent(...agents))).toBe(true)
    expect(valid(agent(layer))).toBe(true)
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
      tools({ edit: { rules: Array.from({ length: 100 }, () => ({ pattern: "a".repeat(512), action: "allow" })) } }),
      tools({ edit: { rules: [{ pattern: "a\u001fb", action: "allow" }] } }),
      tools({ edit: { rules: [{ pattern: " ", action: "allow" }] } }),
      tools({ edit: { rules: [{ pattern: "a".repeat(513), action: "allow" }] } }),
    ]) {
      expect(valid(data)).toBe(false)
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

  test("does not authorize an unexpired managed v1 disk entry or use its validator after upgrading", async () => {
    const seen: (string | null)[] = []
    const prior = '"old-v1"'
    using http = serve((req) => {
      seen.push(req.headers.get("if-none-match"))
      if (seen.length === 1) return notModified(prior)
      if (seen.length === 2) return ok(enabled)
      return notModified(tag)
    })
    const priorEntry = { policy: fixtures.layered, etag: prior, validatedAt: 100 }
    let saved: PolicyEntry | undefined
    let reads = 0
    let clock = 101
    const storage = {
      // Return the seeded entry regardless of the client's key derivation, so a key change cannot skip the
      // obsolete managed-v1 rejection this test covers.
      async read() {
        reads++
        return saved ?? priorEntry
      },
      async write(_key: string, entry: PolicyEntry) {
        saved = entry
      },
    }
    const create = () => createPolicyClient({ storage, now: () => clock, maxAge: 10 })
    expect(await create().get(http.scope)).toEqual({ status: "unavailable", reason: "invalid-response" })
    expect(reads).toBeGreaterThan(0)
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
          async read(key: string) {
            return disk.get(key)
          },
          async write(key: string, entry) {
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
        async read(key: string) {
          return disk.get(key)
        },
        async write(key: string, entry) {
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
      const valuePolicy = query === "?os=windows" ? windows : linux
      return conditional === value ? notModified(value) : ok(valuePolicy, value)
    })
    const { origin, account, organization, token } = http.scope
    const old = createHash("sha256")
      .update(JSON.stringify([origin, organization, account, token]))
      .digest("hex")
    const disk = new Map<string, PolicyEntry>([
      [old, { policy: parsed(disabled), etag: '"legacy"', validatedAt: 0 }],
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
      const valuePolicy = item === "windows" ? windows : linux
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
      return ok({ ...disabled, organization_id: id, revision: layered.revision }, '"fresh"')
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
    const future = [
      vector("managed-v1"),
      vector("unmanaged-v2"),
      vector("managed-future-version"),
      vector("managed-mixed-layer-version"),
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
    using unmanaged = serve(() => ok(disabled))
    try {
      expect(await createPolicyClient({ timeout: 30 }).get(delayed.scope)).toEqual({
        status: "unavailable",
        reason: "transport",
      })
      expect(await createPolicyClient().get(unmanaged.scope)).toMatchObject({
        status: "ok",
        entry: { policy: { managed: false } },
      })
    } finally {
      release.resolve()
    }
  })
})
