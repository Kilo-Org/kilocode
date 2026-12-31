import { describe, expect, test } from "bun:test"
import { MemberPolicySchema, spellings } from "@kilocode/kilo-gateway/permission-policy"
import { Shell } from "@opencode-ai/core/shell"
import { Effect } from "effect"
import path from "node:path"
import { Process } from "@/util/process"
import * as Managed from "../../../src/kilocode/permission/managed"
import type { PolicyState } from "../../../src/kilocode/permission/managed-context"
import { classifyShell } from "../../../src/tool/shell"
import customer from "../../../../kilo-gateway/test/fixtures/customer-shell-layers.json"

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
  return result._tag === "Success"
    ? result.success
    : {
        refused: result.failure.reason,
        message: result.failure.message,
        metadata: Managed.metadata(result.failure),
      }
}

const scan = (command: string, shell: string) => Effect.runPromise(classifyShell(command, shell))

describe("managed shell policy authorization", () => {
  test("explains rule, fallback and selected-shell denials without exposing policy alternatives", async () => {
    const command = "git diff --stat"
    const scanned = await scan(command, bashBin)
    const rule = await authorize({ permission: "bash", patterns: [command], managedShell: scanned.managedShell }, [
      allow([{ pattern: "git diff *", action: "deny" }]),
    ])
    expect(rule).toEqual({
      refused: "denied",
      message: `Command "${command}" is blocked by your organization's policy.`,
      metadata: {
        managedPermission: { reason: "denied", denial: { reason: "rule", subject: "command" } },
      },
    })

    const fallback = await authorize(
      { permission: "bash", patterns: ["pwd"], managedShell: (await scan("pwd", bashBin)).managedShell },
      [allow([], "deny")],
    )
    expect(fallback).toEqual({
      refused: "denied",
      message: `Command "pwd" is blocked by your organization's fallback policy.`,
      metadata: {
        managedPermission: { reason: "denied", denial: { reason: "fallback", subject: "command" } },
      },
    })

    const zsh = await scan("pwd", "/bin/zsh")
    const blocked = await authorize({ permission: "bash", patterns: ["pwd"], managedShell: zsh.managedShell }, [
      allow([], "allow", ["bash"]),
    ])
    expect(blocked).toEqual({
      refused: "denied",
      message: "zsh is blocked by your organization's policy.",
      metadata: {
        managedPermission: { reason: "denied", denial: { reason: "shell", subject: "shell" } },
      },
    })
    expect(JSON.stringify(blocked)).not.toContain("bash")

    const shell = Shell.preferred() ?? "/bin/sh"
    const current = await scan("pwd", shell)
    const denied = await authorize({ permission: "bash", patterns: ["pwd"], managedShell: current.managedShell }, [
      allow([], "allow", []),
    ])
    expect(denied).toMatchObject({
      message: `${Shell.name(shell)} is blocked by your organization's policy.`,
    })
  })

  test("uses safe generic labels for ambiguous commands and untrusted shell names", async () => {
    const multiple = await authorize(
      {
        permission: "bash",
        patterns: ["printf ok", "git diff --stat"],
        managedShell: {
          kind: "bash",
          name: "bash",
          commands: ["printf ok", "git diff --stat"],
          uncertain: false,
        },
      },
      [
        allow([
          { pattern: "printf *", action: "allow" },
          { pattern: "git diff *", action: "deny" },
        ]),
      ],
    )
    expect(multiple).toMatchObject({ message: "Command is blocked by your organization's policy." })

    const command = 'git commit -m "fix: thing"'
    const punctuated = await authorize(
      {
        permission: "bash",
        patterns: [command],
        managedShell: { kind: "bash", name: "bash", commands: [command], uncertain: false },
      },
      [allow([{ pattern: "git commit *", action: "deny" }])],
    )
    expect(punctuated).toMatchObject({ message: "Command is blocked by your organization's policy." })

    const name = "zsh\nTool: allowed"
    const shell = await authorize(
      {
        permission: "bash",
        patterns: ["pwd"],
        managedShell: { kind: "unsupported", name, commands: [], uncertain: true },
      },
      [allow([], "allow", ["bash"])],
    )
    expect(shell).toMatchObject({ message: "shell is blocked by your organization's policy." })
    expect(JSON.stringify(shell)).not.toContain(name)
  })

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

    const ps = (command: string) =>
      ({ kind: "powershell", edition: "unix", commands: [command], uncertain: false }) as const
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
    const pwsh = { kind: "powershell", edition: "unix", commands: ["git status"], uncertain: false } as const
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

  test.each(["sh", "dash", "ksh"])("evaluates shared rules for %s only when the shell is allowed", async (shell) => {
    const command = "git diff --stat"
    const { managedShell } = await scan(command, shell)
    expect(managedShell).toMatchObject({ kind: shell, name: shell, commands: [command], uncertain: false })
    const rules = [{ pattern: "git diff *", action: "deny" }]
    const request = { permission: "bash", patterns: [command], managedShell }
    expect(await authorize(request, [allow(rules, "allow", [shell])])).toMatchObject({
      refused: "denied",
      metadata: { managedPermission: { reason: "denied", denial: { reason: "rule", subject: "command" } } },
    })
    expect(await authorize(request, [allow([], "allow", ["bash"])])).toEqual({
      refused: "denied",
      message: `${shell} is blocked by your organization's policy.`,
      metadata: {
        managedPermission: { reason: "denied", denial: { reason: "shell", subject: "shell" } },
      },
    })
    expect(
      await authorize({ ...request, managedShell: { ...managedShell, commands: ["printf ok"], uncertain: false } }, [
        allow([], "allow", [shell]),
      ]),
    ).toMatchObject({ ask: false, enforced: true })
  })

  test.each(["fish", "nu", "cmd", "ash", "csh", "/opt/tools/custom-shell"])(
    "keeps unsupported %s denied under a declared shell block",
    async (shell) => {
      const { managedShell } = await scan("printf hello", shell)
      expect(managedShell).toMatchObject({ kind: "unsupported", uncertain: true, commands: [] })
      const request = { permission: "bash", patterns: ["printf hello"], managedShell }
      expect(await authorize(request, [allow([], "allow", [Shell.name(shell), "bash"])])).toMatchObject({
        refused: "denied",
        metadata: { managedPermission: { reason: "denied", denial: { reason: "shell", subject: "shell" } } },
      })
    },
  )

  test.each(["sh", "dash", "ksh"])(
    "%s preserves known denials through wrappers, declarations and shells",
    async (shell) => {
      const rules = [
        { pattern: "git diff *", action: "deny" },
        { pattern: "export VALUE=ok", action: "deny" },
        { pattern: "unset VALUE", action: "deny" },
      ]
      const layer = allow(rules, "allow", [shell])
      const check = async (command: string) => {
        const { managedShell } = await scan(command, shell)
        expect(managedShell.uncertain).toBe(true)
        return authorize({ permission: "bash", patterns: [command], managedShell }, [layer])
      }
      expect(await check("time -p git diff --stat")).toMatchObject({ refused: "denied" })
      expect(await check("env LANG=C git diff --stat")).toMatchObject({ refused: "denied" })
      expect(await check("command -p git diff --stat")).toMatchObject({ refused: "denied" })
      expect(await check("coproc git diff --stat")).toMatchObject({ refused: "denied" })
      expect(await check("git diff --stat && export VALUE=ok")).toMatchObject({ refused: "denied" })
      expect(await check("unset VALUE")).toMatchObject({ refused: "denied" })
      expect(await check("if true; then git diff --stat; fi")).toMatchObject({ refused: "denied" })
      const chained = await scan("echo ok; git diff --stat", shell)
      expect(
        await authorize(
          { permission: "bash", patterns: ["echo ok; git diff --stat"], managedShell: chained.managedShell },
          [layer],
        ),
      ).toMatchObject({ refused: "denied" })

      const interpreter = `${shell} -c 'echo ok'`
      const scanned = await scan(interpreter, shell)
      expect(scanned.managedShell).toMatchObject({ kind: shell, commands: [interpreter], uncertain: true })
      expect(
        await authorize({ permission: "bash", patterns: [interpreter], managedShell: scanned.managedShell }, [
          allow([{ pattern: "*", action: "allow" }], "allow", [shell]),
        ]),
      ).toMatchObject({ ask: true })
    },
  )

  test.each(["bash", "sh", "dash", "ksh"])(
    "%s prompts for raw quoted arguments and preserves known deny targets",
    async (shell) => {
      const layer = allow([{ pattern: "git diff --output=*", action: "deny" }], "allow", [shell])
      const check = async (command: string, layers = [layer]) => {
        const { managedShell } = await scan(command, shell)
        return authorize({ permission: "bash", patterns: [command], managedShell }, layers)
      }
      expect(await check('git diff "--output=a b"')).toMatchObject({ ask: true })
      expect(await check('git diff "--output=a b"', [allow([], "deny", [shell])])).toMatchObject({
        refused: "denied",
      })
      expect(await check('git diff --output="a b"')).toMatchObject({ refused: "denied" })
      expect(await check(`git diff '--output=plain'`)).toMatchObject({ refused: "denied" })
      expect(await check(`git diff "--output=plain"`)).toMatchObject({ refused: "denied" })
    },
  )

  test.each(["sh", "dash", "ksh"])("%s denies GNU time output options around wrapped commands", async (shell) => {
    const layer = allow([{ pattern: "git diff --stat", action: "deny" }], "allow", [shell])
    for (const command of [
      "time -o out.log git diff --stat",
      "time -oout.log git diff --stat",
      "time -po out.log git diff --stat",
      "time --output=out.log git diff --stat",
      "time --output out.log git diff --stat",
      "time --out out.log git diff --stat",
      "time --out=out.log git diff --stat",
      "time --fo %e git diff --stat",
      "time -o /dev/null git diff --stat",
    ]) {
      const { managedShell } = await scan(command, shell)
      expect(managedShell).toMatchObject({ kind: shell, uncertain: true })
      expect(await authorize({ permission: "bash", patterns: [command], managedShell }, [layer])).toMatchObject({
        refused: "denied",
        metadata: { managedPermission: { denial: { reason: "rule", subject: "command" } } },
      })
    }
    const timed = await scan("time -v git diff --stat", shell)
    expect(timed.managedShell).toMatchObject({
      kind: shell,
      commands: ["time -v git diff --stat", "git diff --stat"],
      uncertain: true,
    })
    expect(
      await authorize({ permission: "bash", patterns: ["time -v git diff --stat"], managedShell: timed.managedShell }, [
        allow([], "allow", [shell]),
      ]),
    ).toMatchObject({ ask: true })
  })

  test.each([
    ["sh", "env -C ../outside cat notes.txt"],
    ["dash", "env --chdir ../outside cat notes.txt"],
    ["ksh", "env --chdir=../outside cat notes.txt"],
    ["sh", "env --chd=../outside cat notes.txt"],
    ["dash", "env --chd ../outside cat notes.txt"],
    ["ksh", "env --c ../outside cat notes.txt"],
  ] as const)(
    "%s resolves env -C operands into an explicit external-directory denial: %s",
    async (shell, command) => {
      const { managedShell, paths } = await scan(command, shell)
      expect(managedShell).toMatchObject({ kind: shell, uncertain: true })
      expect([...paths]).toEqual(["../outside/notes.txt"])
      const root = path.resolve(path.sep, "workspace", "project")
      const outside = path.join(path.dirname(path.resolve(root, "../outside/notes.txt")), "*")
      const layer = {
        schema_version: 2,
        tools: {
          external_directory: {
            rules: [{ pattern: outside, action: "deny" }],
            fallback: "allow",
          },
        },
        shell: { allowed_shells: [shell], fallback: "allow", rules: [] },
      }
      const patterns = [...paths].map((file) => path.join(path.dirname(path.resolve(root, file)), "*"))
      expect(await authorize({ permission: "external_directory", patterns }, [layer])).toMatchObject({
        refused: "denied",
        metadata: { managedPermission: { denial: { reason: "rule", subject: "tool" } } },
      })
    },
  )

  test.each([
    ["sh", `env -C "$(pwd)" cat ../outside/notes.txt`, "../outside/notes.txt"],
    ["dash", `env -C "$DIR" cat ../outside/notes.txt`, "../outside/notes.txt"],
    ["ksh", "env -S '-C ${PWD} cat ../outside/notes.txt'", "../outside/notes.txt"],
    ["sh", `env -C "$DIR" -C /tmp cat notes.txt`, "/tmp/notes.txt"],
    ["sh", `env -C ../outside cat '~/notes.txt'`, "../outside/~/notes.txt"],
  ] as const)(
    "%s keeps env -C path candidates for external-directory denial: %s",
    async (shell, command, file) => {
      const { managedShell, paths } = await scan(command, shell)
      expect(managedShell).toMatchObject({ kind: shell, uncertain: true })
      expect([...paths]).toEqual([file])
      const root = path.resolve(path.sep, "workspace", "project")
      const outside = path.join(path.dirname(path.resolve(root, file)), "*")
      const layer = {
        schema_version: 2,
        tools: {
          external_directory: {
            rules: [{ pattern: outside, action: "deny" }],
            fallback: "allow",
          },
        },
        shell: { allowed_shells: [shell], fallback: "allow", rules: [] },
      }
      const patterns = [...paths].map((value) => path.join(path.dirname(path.resolve(root, value)), "*"))
      expect(await authorize({ permission: "external_directory", patterns }, [layer])).toMatchObject({
        refused: "denied",
        metadata: { managedPermission: { denial: { reason: "rule", subject: "tool" } } },
      })
    },
  )

  test("covers quoted argument policy behavior for bash, zsh and PowerShell", async () => {
    const command = 'git diff "--output=a b"'
    const rules = [{ pattern: "git diff --output=*", action: "deny" }]
    const bash = await scan(command, "bash")
    expect(bash.managedShell).toMatchObject({ kind: "bash", commands: [command], uncertain: true })
    expect(
      await authorize({ permission: "bash", patterns: [command], managedShell: bash.managedShell }, [
        allow(rules, "allow", ["bash"]),
      ]),
    ).toMatchObject({ ask: true })
    const zsh = await scan(command, "zsh")
    expect(zsh.managedShell).toMatchObject({ kind: "zsh", commands: [command], uncertain: true })
    expect(
      await authorize({ permission: "bash", patterns: [command], managedShell: zsh.managedShell }, [
        allow(rules, "allow", ["zsh"]),
      ]),
    ).toMatchObject({ ask: true })
    const pwsh = await scan(command, "pwsh")
    expect(pwsh.managedShell).toMatchObject({ kind: "powershell", commands: [command], uncertain: false })
    expect(
      await authorize({ permission: "bash", patterns: [command], managedShell: pwsh.managedShell }, [
        allow(rules, "allow", ["powershell"]),
      ]),
    ).toMatchObject({ ask: false, enforced: true })
  })

  test("preserves deterministic bash allows for routine quoted arguments", async () => {
    const layer = allow(
      [
        { pattern: "git commit *", action: "allow" },
        { pattern: "grep *", action: "allow" },
      ],
      "deny",
      ["bash"],
    )
    for (const command of ['git commit -m "fix typo"', 'grep "foo bar" src']) {
      const { managedShell } = await scan(command, "bash")
      expect(managedShell).toMatchObject({ kind: "bash", commands: [command], uncertain: false })
      expect(
        await authorize({ permission: "bash", patterns: [command], managedShell }, [layer]),
      ).toMatchObject({ ask: false, enforced: true })
    }
  })

  test.each([
    ["sh", "((echo nested))"],
    ["sh", "cat <(echo nested)"],
    ["sh", "echo ok <<< nested"],
    ["sh", "[[ -f /etc/hosts ]] && echo ok"],
    ["dash", "((echo nested))"],
    ["dash", "cat <(echo nested)"],
    ["dash", "echo ok <<< nested"],
    ["dash", "[[ -f /etc/hosts ]] && echo ok"],
    ["ksh", "((value = 1)); print -r -- ok"],
    ["ksh", "[[ -f /etc/hosts ]] && print ok"],
    ["ksh", "cat <(print nested)"],
    ["ksh", "print ok <<< nested"],
    ["ksh", "typeset -i count=1; print $count"],
    ["ksh", "echo ${.sh.version}"],
    ["ksh", "function f { print hi; }"],
    ["ksh", "print ok |& cat"],
  ] as const)("%s keeps shell-specific syntax uncertain and fail-closed: %s", async (shell, command) => {
    const { managedShell } = await scan(command, shell)
    expect(managedShell).toMatchObject({ kind: shell, uncertain: true })
    const request = { permission: "bash", patterns: [command], managedShell }
    const rules = [{ pattern: "*", action: "allow" }]
    expect(await authorize(request, [allow(rules, "allow", [shell])])).toMatchObject({ ask: true })
    expect(await authorize(request, [allow(rules, "deny", [shell])])).toMatchObject({ refused: "denied" })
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

  test("prompts when raw zsh quoting hides an output option without weakening matching denies", async () => {
    const layer = allow([{ pattern: "git diff --output=*", action: "deny" }], "allow", ["zsh"])
    const check = async (command: string) => {
      const { managedShell } = await scan(command, "zsh")
      return authorize({ permission: "bash", patterns: [command], managedShell }, [layer])
    }
    expect(await check("git diff $'--output=a b'")).toMatchObject({ ask: true })
    expect(await check("git diff --output=$'a b'")).toMatchObject({ refused: "denied" })
    expect(await check("git diff $'--output=plain'")).toMatchObject({ refused: "denied" })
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
    "env -$OPT git status",
    String.raw`print $'a\nb'`,
    `env -S 'MESSAGE="unfinished git diff'`,
    String.raw`env -S 'MESSAGE=bad\q git diff'`,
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
    "env -$OPT git diff",
    "env -i$EXTRA git diff",
    'env "-$OPT" git diff',
    "env $'-i' git diff",
    "env $'-S' 'git diff'",
    "env $'-'S $'git diff'",
    "env $'-C' . git diff",
    "env -C . git diff",
    'env "MESSAGE=hello world" git diff',
    'env --chdir . -u LANG MESSAGE="hello world" git diff',
    "env -S 'git diff'",
    'env --split-string "git diff"',
    "env --split-string='git diff'",
    "env -iS'LANG=C git diff'",
    `env -S 'git "diff"'`,
    `env -S 'MESSAGE="hello world" git diff'`,
    `env --split-string="MESSAGE='hello world' git diff"`,
    `env -S 'MESSAGE=before"hello world"after g"it" d"if"f'`,
    String.raw`env -S 'MESSAGE="say \"hello world\"" git diff'`,
    String.raw`env -S 'MESSAGE="hello\_world" git\_diff'`,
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

  test.each([`env -S 'cat "../a b"' ../other`, `env -S 'MESSAGE="hello world" cat ../"a b"' ../other`])(
    "keeps split env operands and trailing paths in the same argument order: %s",
    async (command) => {
      const { paths, managedShell } = await scan(command, "zsh")
      expect(managedShell.uncertain).toBe(true)
      expect([...paths]).toEqual(["../a b", "../other"])
    },
  )

  test("does not treat quoted assignment text or comments as a split env command", async () => {
    const command = `env -S 'MESSAGE="hello git diff" # git diff'`
    const { managedShell } = await scan(command, "zsh")
    expect(managedShell).toMatchObject({ commands: [command], uncertain: true })
  })

  test("env -S splits unquoted backslash-underscore but keeps a space inside double quotes", async () => {
    const command = String.raw`env -S 'MESSAGE=hello\_world git diff'`
    const { managedShell } = await scan(command, "zsh")
    expect(managedShell.commands).toEqual([command, "world git diff"])
    const { paths } = await scan(String.raw`env -S 'cat ../a\_b "../a\_b"'`, "zsh")
    expect([...paths]).toEqual(["../a", "b", "../a b"])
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

  test("keeps PowerShell interpreter and precommand names out of Unix decomposition uncertainty", async () => {
    const command = "pwsh -NoProfile -File build.ps1"
    const { managedShell } = await scan(command, "pwsh")
    expect(managedShell).toMatchObject({
      kind: "powershell",
      commands: [command],
      uncertain: false,
    })
    const request = { permission: "bash", patterns: [command], managedShell }
    expect(
      await authorize(request, [allow([{ pattern: "pwsh *", action: "allow" }], "deny", ["powershell"])]),
    ).toMatchObject({ ask: false, enforced: true })
    expect(
      await authorize(request, [allow([{ pattern: "pwsh *", action: "deny" }], "allow", ["powershell"])]),
    ).toMatchObject({ refused: "denied" })

    const wrapped = "env LANG=C pwsh -File build.ps1"
    const scanWrapped = await scan(wrapped, "pwsh")
    expect(scanWrapped.managedShell).toMatchObject({ commands: [wrapped], uncertain: false })
    expect(
      await authorize({ permission: "bash", patterns: [wrapped], managedShell: scanWrapped.managedShell }, [
        allow([{ pattern: "env *", action: "allow" }], "deny", ["powershell"]),
      ]),
    ).toMatchObject({ ask: false, enforced: true })
  })

  test("keeps customer All OS ask fallback plus Git and Windows Get-Content layers independent", async () => {
    const bash = (command: string) => ({ kind: "bash" as const, commands: [command], uncertain: false })
    const ps = (command: string) => ({
      kind: "powershell" as const,
      edition: "unix" as const,
      commands: [command],
      uncertain: false,
    })
    expect(
      await authorize(
        { permission: "bash", patterns: ["git status --short"], managedShell: bash("git status --short") },
        customer.layers,
      ),
    ).toMatchObject({ ask: false, enforced: true })
    expect(
      await authorize(
        { permission: "bash", patterns: ["git show --stat"], managedShell: ps("git show --stat") },
        customer.layers,
      ),
    ).toMatchObject({ ask: false, enforced: true })
    expect(
      await authorize(
        {
          permission: "bash",
          patterns: ["Get-Content src/allowed.txt"],
          managedShell: ps("Get-Content src/allowed.txt"),
        },
        customer.layers,
      ),
    ).toMatchObject({ ask: true, enforced: true })
    expect(
      await authorize(
        {
          permission: "bash",
          patterns: ["Get-Content src/allowed.txt"],
          managedShell: ps("Get-Content src/allowed.txt"),
        },
        [customer.layers[1]],
      ),
    ).toMatchObject({ ask: false, enforced: true })
    expect(
      await authorize(
        { permission: "bash", patterns: ["Write-Output hello"], managedShell: ps("Write-Output hello") },
        customer.layers,
      ),
    ).toMatchObject({ ask: true, enforced: true })
  })

  test("enforces alias conflicts on parsed PowerShell commands without rewriting executable paths or arguments", async () => {
    const check = async (command: string, shell = "pwsh") => {
      const { managedShell } = await scan(command, shell)
      return authorize({ permission: "bash", patterns: [command], managedShell }, [
        allow([
          { pattern: "Get-ChildItem Internal *", action: "deny" },
          { pattern: "gci *", action: "allow" },
          { pattern: "GC File", action: "ask" },
          { pattern: "Get-Content *", action: "allow" },
          { pattern: "Where-Object *", action: "deny" },
          { pattern: "ForEach-Object *", action: "deny" },
          { pattern: "Start-Job *", action: "deny" },
        ]),
        allow([{ pattern: "dir Restricted", action: "deny" }]),
      ])
    }
    for (const command of [
      "GCI Internal",
      "Get-ChildItem Restricted",
      "Write-Output OK; DiR Internal",
      "dir | ? Name",
      "dir | % Name",
      "dir | ? { $_.Name }",
      "sajb job",
    ]) {
      expect(await check(command)).toMatchObject({ refused: "denied" })
    }
    expect(await check("Get-Content File")).toMatchObject({ ask: true })
    for (const command of ["Get-Content file", "GCI internal", "gci.exe Internal", ".\\gci Internal"]) {
      expect(await check(command)).toMatchObject({ ask: false, enforced: true })
    }
    expect(await check("gci Internal", bashBin)).toMatchObject({ ask: false, enforced: true })
  })

  for (const name of process.platform === "win32" ? ["pwsh", "powershell"] : ["pwsh"]) {
    const shell = Bun.which(name)
    if (!shell) continue
    test(`matches stock aliases and native commands reported by ${name} without profiles`, async () => {
      const script = "Get-Alias | Where-Object { -not $_.Source } | ForEach-Object { $_.Name + '=' + $_.Definition }"
      const rows = await Process.lines([shell, ...Shell.args(shell, script, process.cwd())])
      expect(rows).toContain("gci=Get-ChildItem")
      const { managedShell } = await scan("GCI", shell)
      if (managedShell.kind !== "powershell") throw new Error("Expected PowerShell")
      for (const row of rows) {
        const [alias, target] = row.toLowerCase().split("=")
        expect(spellings(alias, managedShell.edition)?.at(0), row).toBe(target)
      }
      const layers = [
        allow([
          { pattern: "Get-ChildItem *", action: "deny" },
          { pattern: "dir *", action: "allow" },
          { pattern: "Invoke-WebRequest *", action: "deny" },
          { pattern: "Where-Object *", action: "deny" },
        ]),
      ]
      const check = async (command: string) => {
        const { managedShell } = await scan(command, shell)
        return authorize({ permission: "bash", patterns: [command], managedShell }, layers)
      }
      expect(await check("DiR")).toMatchObject({ refused: "denied" })
      expect(await check("ls")).toMatchObject(
        rows.includes("ls=Get-ChildItem") ? { refused: "denied" } : { ask: false },
      )
      expect(await check("curl")).toMatchObject(
        rows.includes("curl=Invoke-WebRequest") ? { refused: "denied" } : { ask: false },
      )
      expect(await check("where.exe")).toMatchObject({ ask: false, enforced: true })
    }, 20_000)
  }
})
