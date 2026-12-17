import { describe, expect, test } from "bun:test"
import { MemberPolicySchema } from "@kilocode/kilo-gateway/permission-policy"
import { Effect } from "effect"
import * as Managed from "../../../src/kilocode/permission/managed"
import type { PolicyState } from "../../../src/kilocode/permission/managed-context"
import { classifyShell } from "../../../src/tool/shell"

const org = "9d278969-5453-4ae3-a51f-a8d2274a7b56"
const bashBin = Bun.which("bash") ?? "/bin/bash"

function state(layers: unknown[]): PolicyState {
  const policy = MemberPolicySchema.parse({
    schema_version: 2,
    organization_id: org,
    managed: true,
    revision: 1,
    max_age_seconds: 300,
    policy: { agent_permissions: { layers } },
  })
  if (!policy.managed) throw new Error("Expected a managed policy")
  return {
    status: "active",
    organization: org,
    scope: "scope",
    stamp: "stamp",
    unrestricted: true,
    expiresAt: Date.now() + 60_000,
    matchesBearer: () => true,
    locked: false,
    policy,
  }
}

const allow = (rules: unknown[] = [], fallback = "allow", allowed = ["bash", "powershell"]) => ({
  schema_version: 2,
  shell: { allowed_shells: allowed, fallback, rules },
})

async function authorize(
  request: Parameters<typeof Managed.authorize>[0],
  layers: unknown[],
) {
  const result = await Effect.runPromise(
    Effect.result(
      Managed.authorize(
        request,
        Effect.succeed(state(layers)),
        () => Effect.succeed([]),
      ),
    ),
  )
  return result._tag === "Success" ? result.success : { refused: result.failure.reason, message: result.failure.message }
}

const scan = (command: string, shell: string) => Effect.runPromise(classifyShell(command, shell))

describe("managed shell policy authorization", () => {
  test("evaluates explicit Allow, Ask and Deny with the shared list across Bash and PowerShell", async () => {
    const layers = [
      allow(
        [
          { pattern: "git *", action: "ask" },
          { pattern: "git status *", action: "allow" },
          { pattern: "git diff *", action: "deny" },
          { pattern: "Get-ChildItem Internal *", action: "deny" },
          { pattern: "Get-Help *", action: "ask" },
        ],
        "allow",
      ),
    ]
    const bash = { kind: "bash" as const, commands: ["git status"], uncertain: false }
    expect(await authorize({ permission: "bash", patterns: ["git status"], managedShell: bash }, layers)).toMatchObject({
      ask: false,
      enforced: true,
    })
    expect(
      await authorize(
        { permission: "bash", patterns: ["git pull"], managedShell: { ...bash, commands: ["git pull"] } },
        layers,
      ),
    ).toMatchObject({ ask: true })
    const denied = await authorize(
      {
        permission: "bash",
        patterns: ["git diff"],
        managedShell: { ...bash, commands: ["git diff"] },
      },
      layers,
    )
    expect(denied).toMatchObject({ refused: "denied" })

    const ps = (command: string) => ({ kind: "powershell" as const, commands: [command], uncertain: false })
    expect(await authorize({ permission: "bash", patterns: ["GET-HELP"], managedShell: ps("GET-HELP") }, layers)).toMatchObject({
      ask: true,
    })
    expect(
      await authorize(
        { permission: "bash", patterns: ["Get-ChildItem Internal"], managedShell: ps("Get-ChildItem Internal") },
        layers,
      ),
    ).toMatchObject({ refused: "denied" })
  })

  test("treats a full empty shell block as deny-all and an omitted block as no shell restriction", async () => {
    const empty = [{ schema_version: 2, shell: { allowed_shells: [], fallback: "allow", rules: [] } }]
    const bash = { kind: "bash" as const, commands: ["pwd"], uncertain: false }
    expect(await authorize({ permission: "bash", patterns: ["pwd"], managedShell: bash }, empty)).toMatchObject({
      refused: "denied",
    })
    const omitted = [{ schema_version: 2, tools: { edit: "allow" } }]
    expect(await authorize({ permission: "bash", patterns: ["pwd"], managedShell: bash }, omitted)).toMatchObject({
      ask: false,
      enforced: false,
    })
  })

  test("never allows uncertain decomposition and preserves known denies", async () => {
    const layers = [
      allow([{ pattern: "git status *", action: "allow" }, { pattern: "git diff *", action: "deny" }], "allow"),
    ]
    const bash = (command: string, uncertain = true) => ({
      kind: "bash" as const,
      commands: [command],
      uncertain,
    })
    expect(await authorize({ permission: "bash", patterns: ["git status"], managedShell: bash("git status") }, layers)).toMatchObject({
      ask: true,
    })
    expect(await authorize({ permission: "bash", patterns: ["git diff"], managedShell: bash("git diff") }, layers)).toMatchObject({
      refused: "denied",
    })
    expect(await authorize({ permission: "bash", patterns: ["git status"], managedShell: bash("git status") }, [allow([{ pattern: "git status *", action: "allow" }], "deny")])).toMatchObject({
      refused: "denied",
    })
  })

  test("combines OS/group layers with strictest-wins and blocks disabled or unsupported shells", async () => {
    const layers = [
      allow([{ pattern: "git status *", action: "allow" }], "allow", ["bash", "powershell"]),
      { schema_version: 2, shell: { allowed_shells: ["powershell"], fallback: "allow", rules: [] } },
    ]
    const bash = { kind: "bash" as const, commands: ["git status"], uncertain: false }
    expect(await authorize({ permission: "bash", patterns: ["git status"], managedShell: bash }, layers)).toMatchObject({
      refused: "denied",
    })
    const pwsh = { kind: "powershell" as const, commands: ["git status"], uncertain: false }
    expect(await authorize({ permission: "bash", patterns: ["git status"], managedShell: pwsh }, layers)).toMatchObject({
      ask: false,
      enforced: true,
    })
    const { managedShell } = await scan("git status", "/bin/zsh")
    expect(await authorize({ permission: "bash", patterns: ["git status"], managedShell }, layers)).toMatchObject({
      refused: "denied",
    })
    expect(await authorize({ permission: "bash", patterns: ["git status"] }, layers)).toMatchObject({
      refused: "denied",
    })
  })

  test.each(["sh", "dash", "ksh"])("does not treat %s as an enabled shell", async (shell) => {
    const { managedShell } = await scan("print hello", shell)
    expect(managedShell.kind).toBe("unsupported")
    const request = { permission: "bash", patterns: ["print hello"], managedShell }
    expect(await authorize(request, [allow([], "allow", [shell])])).toMatchObject({ refused: "denied" })
  })

  test("checks literal zsh constituents with case-sensitive shared rules and strictest-wins eligibility", async () => {
    const layer = allow(
      [
        { pattern: "git *", action: "ask" },
        { pattern: "git status *", action: "allow" },
        { pattern: "print *", action: "allow" },
      ],
      "deny",
      ["bash", "zsh"],
    )
    const command = "git 'status' | print -r -- ok"
    const { managedShell } = await scan(command, "/bin/zsh")
    const request = { permission: "bash", patterns: [command], managedShell }
    expect(await authorize(request, [layer])).toMatchObject({ ask: false, enforced: true })
    expect(await authorize(request, [layer, allow()])).toMatchObject({ refused: "denied" })
    const upper = await scan("git STATUS", "zsh")
    expect(await authorize({ ...request, managedShell: upper.managedShell }, [layer])).toMatchObject({ ask: true })
  })

  test.each([
    "print -rl -- **/*.ts(.N)",
    "print ${(U)foo}",
    "print $path[1]",
    "print =git",
    "print hello &!",
    "print $(",
    "print ok >! file",
    "cat <<EOF\nhello\nEOF",
    "/bin/zsh -c 'print hello'",
    "/usr/bin/env zsh -c 'print hello'",
    'env -S "$COMMAND"',
    "env -S 'git status'",
  ])("never auto-allows uncertain zsh syntax under a declared block: %s", async (command) => {
    const { managedShell } = await scan(command, "/bin/zsh")
    expect(managedShell).toMatchObject({ kind: "zsh", uncertain: true })
    const request = { permission: "bash", patterns: [command], managedShell }
    const rules = [{ pattern: "*", action: "allow" }]
    expect(await authorize(request, [allow(rules, "allow", ["zsh"])])).toMatchObject({ ask: true })
    expect(await authorize(request, [allow(rules, "deny", ["zsh"])])).toMatchObject({ refused: "denied" })
    expect(await authorize(request, [{ schema_version: 2 }])).toMatchObject({ ask: false, enforced: false })
  })

  test.each([
    "print ${foo:-$(git diff)}",
    "cat =(git diff)",
    "repeat 2 git diff",
    "nocorrect noglob git diff",
    "command -p git diff",
    "env LANG=C git diff",
    "/bin/env git diff",
    "./env git diff",
    "command /opt/homebrew/bin/env git diff",
    "env -C . git diff",
    'env "MESSAGE=hello world" git diff',
    'env --chdir . -u LANG MESSAGE="hello world" git diff',
    "env -S 'git diff'",
    'env --split-string "git diff"',
    "env --split-string='git diff'",
    "env -iS'LANG=C git diff'",
    `env -S 'git "diff"'`,
    "env -S 'git' diff",
    "env -S 'git diff' --stat",
    "exec -ca foo git diff",
    "exec -la foo git diff",
    "exec -cla foo git diff",
    "=git diff",
    "coproc git diff",
    "git >file diff",
    "git <<EOF diff\nhello\nEOF",
    "export VALUE=ok",
    "unset VALUE",
    "git diff && print $path[1]",
  ])("retains a known denial in uncertain zsh input: %s", async (command) => {
    const { managedShell } = await scan(command, "zsh")
    expect(managedShell.uncertain).toBe(true)
    const rules = ["git diff *", "export VALUE=ok", "unset VALUE"].map((pattern) => ({ pattern, action: "deny" }))
    const layer = allow(rules, "allow", ["zsh"])
    const request = { permission: "bash", patterns: [command], managedShell }
    expect(await authorize(request, [layer])).toMatchObject({ refused: "denied" })
  })

  test("retains the coprocess command and its quoted external operand", async () => {
    const command = 'coproc cat "../a b"'
    const { paths, managedShell } = await scan(command, "zsh")
    expect([...paths]).toEqual(["../a b"])
    const request = { permission: "bash", patterns: [command], managedShell }
    const layer = allow([{ pattern: "cat *", action: "deny" }], "allow", ["zsh"])
    expect(await authorize(request, [layer])).toMatchObject({ refused: "denied" })
  })

  test("keeps split env operands and trailing paths in the same argument order", async () => {
    const command = `env -S 'cat "../a b"' ../other`
    const { paths, managedShell } = await scan(command, "zsh")
    expect(managedShell.uncertain).toBe(true)
    expect([...paths]).toEqual(["../a b", "../other"])
  })

  test.each(["-v", "-V", "-pv"])("does not apply execution denials to command %s lookups", async (flag) => {
    const command = `command ${flag} git`
    const { managedShell } = await scan(command, "zsh")
    expect(managedShell.commands).toEqual([command])
    const request = { permission: "bash", patterns: [command], managedShell }
    const layer = allow([{ pattern: "git *", action: "deny" }], "allow", ["zsh"])
    expect(await authorize(request, [layer])).toMatchObject({ ask: true })
  })

  test("distinguishes an enforced allow fallback from no managed decision", async () => {
    const command = "touch ./policy-e2e-allowed.txt"
    const { managedShell } = await scan(command, bashBin)
    const request = { permission: "bash", patterns: [command], managedShell }
    expect(await authorize(request, [allow()])).toMatchObject({ ask: false, enforced: true })
    expect(await authorize(request, [{ schema_version: 2 }])).toMatchObject({ ask: false, enforced: false })
  })

  test("uses real Bash parser decomposition before making the managed decision", async () => {
    const layers = [
      allow(
        [
          { pattern: "printf *", action: "allow" },
          { pattern: "git diff *", action: "deny" },
        ],
        "ask",
      ),
    ]
    const decomposed = await scan("printf ready | grep ready", bashBin)
    expect(decomposed.managedShell).toMatchObject({
      kind: "bash",
      commands: ["printf ready", "grep ready"],
      uncertain: false,
    })
    // A pipeline is understood: printf is allowed, grep is unmatched -> ask fallback.
    expect(
      await authorize(
        { permission: "bash", patterns: ["printf ready | grep ready"], managedShell: decomposed.managedShell },
        layers,
      ),
    ).toMatchObject({ ask: true })

    const denied = await scan("git diff --stat", bashBin)
    expect(
      await authorize({ permission: "bash", patterns: ["git diff --stat"], managedShell: denied.managedShell }, layers),
    ).toMatchObject({ refused: "denied" })
  })

  test("uses real PowerShell parser decomposition before making the managed decision", async () => {
    const layers = [
      allow(
        [
          { pattern: "Write-Output *", action: "allow" },
          { pattern: "Get-ChildItem Internal *", action: "deny" },
          { pattern: "Get-Help *", action: "ask" },
        ],
        "allow",
      ),
    ]
    const allowed = await scan("Write-Output 'hello world' | Write-Output", "pwsh")
    expect(allowed.managedShell).toMatchObject({
      kind: "powershell",
      commands: ["Write-Output 'hello world'", "Write-Output"],
      uncertain: false,
    })
    expect(
      await authorize({ permission: "bash", patterns: ["Write-Output"], managedShell: allowed.managedShell }, layers),
    ).toMatchObject({ ask: false, enforced: true })

    const denied = await scan("Get-ChildItem Internal", "pwsh")
    expect(
      await authorize(
        { permission: "bash", patterns: ["Get-ChildItem Internal"], managedShell: denied.managedShell },
        layers,
      ),
    ).toMatchObject({ refused: "denied" })

    const command = "Microsoft.PowerShell.Management\\GET-CHILDITEM Internal"
    const { managedShell } = await scan(command, "pwsh")
    expect(managedShell).toMatchObject({ commands: [command], uncertain: false })
    expect(
      await authorize({ permission: "bash", patterns: [command], managedShell }, [
        allow([{ pattern: "*Get-ChildItem*Internal *", action: "deny" }]),
      ]),
    ).toMatchObject({ refused: "denied" })

    const nested = await scan("Write-Output $(Write-Output nested)", "pwsh")
    expect(nested.managedShell.uncertain).toBe(true)
    expect(
      await authorize(
        { permission: "bash", patterns: ["Write-Output $(Write-Output nested)"], managedShell: nested.managedShell },
        [allow([{ pattern: "Write-Output *", action: "allow" }], "allow")],
      ),
    ).toMatchObject({ ask: true })
  })
})
