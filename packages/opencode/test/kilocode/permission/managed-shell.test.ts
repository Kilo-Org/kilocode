import { expect, test } from "bun:test"
import { decide, MemberPolicySchema } from "@kilocode/kilo-gateway/permission-policy"
import { Shell } from "@opencode-ai/core/shell"
import { Wildcard } from "@opencode-ai/core/util/wildcard"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { Cause, Effect, Exit, Layer } from "effect"
import { mkdir, symlink } from "node:fs/promises"
import { existsSync } from "node:fs"
import path from "node:path"
import { Agent } from "@/agent/agent"
import { Config } from "@/config/config"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { BackgroundProcess } from "@/kilocode/background-process"
import { SkillInject } from "@/kilocode/skills/inject"
import { BackgroundProcessTool } from "@/kilocode/tool/background-process"
import { Plugin } from "@/plugin"
import { MessageID, SessionID } from "@/session/schema"
import { classifyShell, ShellPermission, ShellTool } from "@/tool/shell"
import type { Tool } from "@/tool/tool"
import { Truncate } from "@/tool/truncate"
import { TestInstance, testInstanceStoreLayer, tmpdirScoped } from "../../fixture/fixture"
import { testEffect } from "../../lib/effect"

const shells = {
  bash: { kind: "bash", name: "bash" },
  zsh: { kind: "zsh", name: "zsh" },
  sh: { kind: "sh", name: "sh" },
  dash: { kind: "dash", name: "dash" },
  ksh: { kind: "ksh", name: "ksh" },
  pwsh: { kind: "powershell", name: "pwsh", edition: process.platform === "win32" ? "windows" : "unix" },
  powershell: {
    kind: "powershell",
    name: "powershell",
    edition: process.platform === "win32" ? "desktop" : "unix",
  },
} as const

const cases = [
  {
    shell: "bash",
    script: "printf ready | grep ready; cd .",
    commands: ["printf ready", "grep ready", "cd ."],
    uncertain: true,
  },
  { shell: "bash", script: "printf ready | grep ready", commands: ["printf ready", "grep ready"], uncertain: false },
  { shell: "bash", script: "cd .", commands: ["cd ."], uncertain: false },
  {
    shell: "bash",
    script: "printf $(printf nested); echo ready",
    commands: ["printf nested", "printf $(printf nested)", "echo ready"],
    uncertain: true,
  },
  {
    shell: "pwsh",
    script: "Write-Output 'hello world' | Write-Output",
    commands: ["Write-Output 'hello world'", "Write-Output"],
    uncertain: false,
  },
  {
    shell: "pwsh",
    script: "Write-Output ready; Write-Output hello -- value",
    commands: ["Write-Output ready"],
    uncertain: true,
  },
  {
    shell: "powershell",
    script: "Write-Output $(Write-Output nested)",
    commands: ["Write-Output nested", "Write-Output $(Write-Output nested)"],
    uncertain: true,
  },
  { shell: "pwsh", script: "SAJB task", commands: ["SAJB task"], uncertain: true },
  {
    shell: "pwsh",
    script: "pwsh -NoProfile -File build.ps1",
    commands: ["pwsh -NoProfile -File build.ps1"],
    uncertain: false,
  },
  {
    shell: "pwsh",
    script: "env LANG=C pwsh -File build.ps1",
    commands: ["env LANG=C pwsh -File build.ps1"],
    uncertain: false,
  },
  { shell: "pwsh", script: "set value", commands: ["set value"], uncertain: false },
  { shell: "sh", script: "printf ready", commands: ["printf ready"], uncertain: false },
  { shell: "dash", script: "printf ready | grep ready", commands: ["printf ready", "grep ready"], uncertain: false },
  { shell: "ksh", script: "print -r -- ok | grep ok", commands: ["print -r -- ok", "grep ok"], uncertain: false },
  { shell: "dash", script: "((echo nested))", commands: [], uncertain: true },
  { shell: "ksh", script: "((value = 1)); print -r -- ok", commands: ["print -r -- ok"], uncertain: true },
  { shell: "dash", script: "echo ok <<< nested", commands: ["echo ok"], uncertain: true },
  {
    shell: "dash",
    script: "cat <(echo nested)",
    commands: ["echo nested", "cat <(echo nested)"],
    uncertain: true,
  },
  {
    shell: "ksh",
    script: "typeset -i count=1; print $count",
    commands: ["typeset -i count=1", "print $count"],
    uncertain: true,
  },
  { shell: "ksh", script: "print ok |& cat", commands: ["print ok", "cat"], uncertain: true },
  {
    shell: "dash",
    script: "time -p git diff --stat",
    commands: ["time -p git diff --stat", "git diff --stat"],
    uncertain: true,
  },
  {
    shell: "ksh",
    script: "env LANG=C git diff --stat",
    commands: ["env LANG=C git diff --stat", "git diff --stat"],
    uncertain: true,
  },
  {
    shell: "sh",
    script: "command -p git diff --stat",
    commands: ["command -p git diff --stat", "git diff --stat"],
    uncertain: true,
  },
  {
    shell: "bash",
    script: "time -p git diff --stat",
    commands: ["time -p git diff --stat", "git diff --stat"],
    uncertain: true,
  },
  {
    shell: "bash",
    script: "env LANG=C git diff --stat",
    commands: ["env LANG=C git diff --stat", "git diff --stat"],
    uncertain: true,
  },
  {
    shell: "bash",
    script: "coproc git diff --stat",
    commands: ["coproc git diff --stat", "git diff --stat"],
    uncertain: true,
  },
  { shell: "dash", script: "export VALUE=ok", commands: ["export VALUE=ok"], uncertain: true },
  { shell: "ksh", script: "unset VALUE", commands: ["unset VALUE"], uncertain: true },
  { shell: "sh", script: "sh -c 'echo ok'", commands: ["sh -c 'echo ok'"], uncertain: true },
  { shell: "bash", script: "bash -c 'echo ok'", commands: ["bash -c 'echo ok'"], uncertain: true },
  { shell: "dash", script: "set -e; echo ok", commands: ["set -e", "echo ok"], uncertain: true },
  {
    shell: "zsh",
    script: "git status && print -r -- ok | grep ok",
    commands: ["git status", "print -r -- ok", "grep ok"],
    uncertain: false,
  },
  { shell: "zsh", script: "repeat 2 git diff", commands: ["git diff"], uncertain: true },
  { shell: "zsh", script: "cat =(git diff)", commands: ["git diff", "cat =(git diff)"], uncertain: true },
  { shell: "zsh", script: "noglob git diff", commands: ["noglob git diff", "git diff"], uncertain: true },
  { shell: "zsh", script: "git >file diff", commands: ["git diff"], uncertain: true },
  { shell: "zsh", script: "coproc git diff", commands: ["git diff"], uncertain: true },
] as const

test.each([...cases])(
  "classifies $shell with conservative coverage: $script",
  async ({ shell, script, commands, uncertain }) => {
    const result = await Effect.runPromise(classifyShell(script, shell))
    expect(result.managedShell).toEqual({ ...shells[shell], commands, uncertain })
  },
)

test.each([
  ["bash", "printf ready > ../note.txt"],
  ["dash", "printf ready > ../note.txt"],
  ["ksh", "print ready > ../note.txt"],
  ["sh", "printf ready > ../note.txt"],
  ["pwsh", "Write-Output ready > ../note.txt"],
  ["/bin/zsh", "print ready >! ../note.txt"],
])("retains a static file destination independently: %s", async (shell, script) => {
  const scan = await Effect.runPromise(classifyShell(script, shell))
  expect([...scan.paths]).toEqual(["../note.txt"])
  expect(scan.managedShell.uncertain).toBe(true)
})

test.each([
  ["dash", "cat ../outside.txt", false, ["../outside.txt"]],
  ["ksh", "env LANG=C cat ../outside.txt", true, ["../outside.txt"]],
  ["sh", "command cat '../a b'", true, ["../a b"]],
  ["bash", "coproc cat '../a b'", true, ["../a b"]],
] as const)("keeps wrapped %s file operands for external-directory checks", async (shell, script, uncertain, paths) => {
  const scan = await Effect.runPromise(classifyShell(script, shell))
  expect(scan.managedShell.uncertain).toBe(uncertain)
  expect([...scan.paths]).toEqual([...paths])
})

test.each(["bash", "sh", "dash", "ksh"] as const)(
  "%s marks raw quoted arguments uncertain without dropping known targets",
  async (shell) => {
    const quoted = await Effect.runPromise(classifyShell('git diff "--output=a b"', shell))
    expect(quoted.managedShell).toEqual({
      ...shells[shell],
      commands: ['git diff "--output=a b"'],
      uncertain: true,
    })
    const partial = await Effect.runPromise(classifyShell('git diff --output="a b"', shell))
    expect(partial.managedShell).toEqual({
      ...shells[shell],
      commands: ['git diff --output="a b"'],
      uncertain: true,
    })
    const known = await Effect.runPromise(classifyShell(`git diff '--output=plain'`, shell))
    expect(known.managedShell).toEqual({
      ...shells[shell],
      commands: ["git diff --output=plain"],
      uncertain: false,
    })
  },
)

test.each([
  ["bash", true],
  ["zsh", true],
  ["pwsh", false],
] as const)("classifies quoted non-bare arguments for %s", async (shell, uncertain) => {
  const scan = await Effect.runPromise(classifyShell('git diff "--output=a b"', shell))
  expect(scan.managedShell).toEqual({
    ...shells[shell],
    commands: ['git diff "--output=a b"'],
    uncertain,
  })
})

test.each(['git commit -m "fix typo"', 'grep "foo bar" src'] as const)(
  "keeps routine quoted bash arguments deterministic: %s",
  async (script) => {
    const scan = await Effect.runPromise(classifyShell(script, "bash"))
    expect(scan.managedShell).toEqual({ ...shells.bash, commands: [script], uncertain: false })
  },
)

test.each([
  ["sh", "env -C ../outside cat notes.txt", ["../outside/notes.txt"]],
  ["dash", "env --chdir ../outside cat notes.txt", ["../outside/notes.txt"]],
  ["ksh", "env --chdir=../outside cat notes.txt", ["../outside/notes.txt"]],
  ["bash", "env -u LANG -C ../outside cat notes.txt", ["../outside/notes.txt"]],
  ["zsh", "env -iC ../outside cat notes.txt", ["../outside/notes.txt"]],
  ["sh", "env -C../outside cat notes.txt", ["../outside/notes.txt"]],
  ["dash", "env -C ../outside env -C sub cat notes.txt", ["../outside/sub/notes.txt"]],
  ["sh", "env -C ../outside cat notes.txt; cat inside.txt", ["../outside/notes.txt", "inside.txt"]],
  ["sh", "env -C ../outside cat '~/notes.txt'", ["../outside/~/notes.txt"]],
  ["dash", `env -C "$(pwd)" cat ../outside/notes.txt`, ["../outside/notes.txt"]],
  ["ksh", `env -C "$DIR" cat ../outside/notes.txt`, ["../outside/notes.txt"]],
  ["sh", `env -C "$DIR" -C /tmp cat notes.txt`, ["/tmp/notes.txt"]],
  ["sh", "env -S '-C ${PWD} cat ../outside/notes.txt'", ["../outside/notes.txt"]],
  ["dash", "env -S '-C ${PWD} cat notes.txt'", ["notes.txt"]],
  ["sh", "env --chd=/outside cat notes.txt", ["/outside/notes.txt"]],
  ["dash", "env --chd /outside cat notes.txt", ["/outside/notes.txt"]],
  ["ksh", "env --c ../outside cat notes.txt", ["../outside/notes.txt"]],
  ["sh", "env --ch ../outside cat notes.txt", ["../outside/notes.txt"]],
] as const)("resolves env -C relative operands for %s: %s", async (shell, script, expected) => {
  const scan = await Effect.runPromise(classifyShell(script, shell))
  expect(scan.managedShell.uncertain).toBe(true)
  expect([...scan.paths]).toEqual([...expected])
})

test.each([
  ["sh", "time -o out.log git diff --stat", ["out.log"]],
  ["dash", "time -oout.log git diff --stat", ["out.log"]],
  ["ksh", "time -po out.log git diff --stat", ["out.log"]],
  ["sh", "time --output=out.log git diff --stat", ["out.log"]],
  ["bash", "time --output out.log git diff --stat", ["out.log"]],
  ["sh", "time -o /dev/null git diff --stat", []],
  ["sh", "time --out out.log git diff --stat", ["out.log"]],
  ["dash", "time --outp=out.log git diff --stat", ["out.log"]],
  ["ksh", "time --fo %e git diff --stat", []],
  ["sh", "time --form=%e git diff --stat", []],
  ["sh", "time --o out.log git diff --stat", ["out.log"]],
  ["zsh", "time -f %e git diff --stat", []],
  ["dash", "time -p git diff --stat", []],
  ["ksh", "time -v git diff --stat", []],
] as const)("decomposes GNU time operands for %s: %s", async (shell, script, paths) => {
  const scan = await Effect.runPromise(classifyShell(script, shell))
  expect(scan.managedShell.uncertain).toBe(true)
  expect(scan.managedShell.commands).toEqual([script, "git diff --stat"])
  expect([...scan.paths]).toEqual([...paths])
})

test.each([
  ["pwsh", "time -o out.log git diff --stat", ["time -o out.log git diff --stat"]],
  ["pwsh", "env -C ../outside cat notes.txt", ["env -C ../outside cat notes.txt"]],
] as const)("keeps PowerShell %s precommand classification unchanged", async (shell, script, commands) => {
  const scan = await Effect.runPromise(classifyShell(script, shell))
  expect(scan.managedShell).toEqual({ ...shells[shell], commands: [...commands], uncertain: false })
  expect([...scan.paths]).toEqual([])
})

test.each([
  ["git >../file diff", ["../file"]],
  ["print ok 2>&1", []],
  ["cat '../a b'", ["../a b"]],
  ["noglob cat ../input", ["../input"]],
  ["command ../bin/tool", ["../bin/tool"]],
  ["print ok >! ../one >>! ../two", ["../one", "../two"]],
] as const)("retains only static zsh paths for background checks: %s", async (script, paths) => {
  const scan = await Effect.runPromise(classifyShell(script, "zsh"))
  expect([...scan.paths]).toEqual([...paths])
})

const it = testEffect(
  Layer.mergeAll(
    LayerNode.compile(
      LayerNode.group([
        CrossSpawnSpawner.node,
        FSUtil.node,
        Plugin.node,
        Truncate.node,
        Config.node,
        Agent.node,
        RuntimeFlags.node,
      ]),
    ),
    testInstanceStoreLayer,
  ),
)

type Request = Parameters<Tool.Context["ask"]>[0]

function context(asks: Request[], events: string[]) {
  return {
    sessionID: SessionID.descending(),
    messageID: MessageID.make("msg_managed_shell"),
    agent: "code",
    abort: AbortSignal.any([]),
    messages: [],
    metadata: () => Effect.void,
    ask: (req) => Effect.sync(() => void (asks.push(req), events.push(req.permission))),
    recheck: () =>
      Effect.sync(() => {
        events.push("recheck")
        throw new Error("authorization changed")
      }),
  } satisfies Tool.Context
}

const bash = Bun.which("bash") ?? Shell.gitbash()
const pwsh = Bun.which("pwsh") ?? Bun.which("powershell") ?? undefined
const zsh = process.platform === "darwin" ? "/bin/zsh" : (Bun.which("zsh") ?? undefined)
const unixShell = (name: string) =>
  process.platform === "win32"
    ? undefined
    : (Bun.which(name) ?? (existsSync(`/bin/${name}`) ? `/bin/${name}` : undefined))
const sh = unixShell("sh")
const dash = unixShell("dash")
const ksh = unixShell("ksh")

it.instance("keeps directory checks and the PowerShell interpreter in managed skill batches", () =>
  Effect.gen(function* () {
    const cwd = (yield* TestInstance).directory
    const scan = yield* ShellPermission
    const requests: Request[] = []
    const result = yield* SkillInject.render({
      shell: "pwsh",
      cwd,
      content: "!`GC ../outside.txt` !`gci .`",
      trusted: true,
      disabled: false,
      skill: "example",
      ctx: context(requests, []),
      decompose: scan.decompose,
    }).pipe(Effect.exit)
    expect(Exit.isFailure(result)).toBe(true)
    expect(requests).toMatchObject([
      { permission: "external_directory", managedOnly: true },
      {
        permission: "bash",
        managedShell: {
          kind: "powershell",
          edition: process.platform === "win32" ? "windows" : "unix",
          commands: ["GC ../outside.txt", "gci ."],
        },
      },
    ])
  }),
)

for (const name of process.platform === "win32" ? ["pwsh", "powershell"] : ["pwsh"]) {
  const shell = Bun.which(name)
  if (!shell) continue
  it.instance(
    `enforces alias conflicts before dispatch and runs distinct executables in ${name}`,
    () =>
      Effect.gen(function* () {
        const cwd = (yield* TestInstance).directory
        const tool = yield* (yield* ShellTool).init()
        const windows = process.platform === "win32"
        const native = windows ? "where.exe where.exe" : "bin/echo native"
        yield* Effect.promise(async () => {
          await Bun.write(path.join(cwd, "Input"), "original")
          if (windows) return
          await mkdir(path.join(cwd, "bin"))
          await symlink("/bin/echo", path.join(cwd, "bin", "echo"))
        })
        const rules = [
          { pattern: "Microsoft.PowerShell.Management\\Copy-Item Input Blocked", action: "deny" },
          { pattern: "cpi *", action: "allow" },
          { pattern: "Where-Object *", action: "deny" },
          { pattern: "Write-Output *", action: "deny" },
          { pattern: native, action: "allow" },
        ]
        const layer = { schema_version: 2, shell: { allowed_shells: ["powershell"], fallback: "deny", rules } }
        const policy = MemberPolicySchema.parse({
          schema_version: 2,
          managed: true,
          organization_id: "9d278969-5453-4ae3-a51f-a8d2274a7b56",
          revision: 1,
          max_age_seconds: 300,
          policy: { agent_permissions: { layers: [layer] } },
        })
        const denied = new Error("denied")
        const run = (command: string) =>
          tool.execute(
            { command },
            {
              ...context([], []),
              ask: (request) =>
                Effect.sync(() => {
                  const decision = decide(
                    policy,
                    { tool: request.permission, shell: request.managedShell },
                    Wildcard.match,
                  )
                  if (decision === "deny") throw denied
                  expect(decision).toBe("allow")
                }),
              recheck: () => Effect.void,
            },
          )
        const blocked = yield* run("cPi Input Blocked").pipe(Effect.exit)
        expect(Exit.isFailure(blocked) && Cause.squash(blocked.cause)).toBe(denied)
        expect(yield* Effect.promise(() => Bun.file(path.join(cwd, "Blocked")).exists())).toBe(false)
        for (const command of ["Copy-Item", "CpI"]) {
          expect((yield* run(`${command} Input ${command}.txt`)).metadata.exit).toBe(0)
          expect(yield* Effect.promise(() => Bun.file(path.join(cwd, `${command}.txt`)).text())).toBe("original")
        }
        const result = yield* run(native)
        expect(result.metadata.exit).toBe(0)
        expect(result.output.toLowerCase()).toContain(windows ? "where.exe" : "native")
      }),
    { git: true, config: { shell } },
    30_000,
  )
}

for (const [shell, kind, script] of [
  [bash, "bash", "printf approved > marker.txt"],
  [dash, "dash", "printf approved > marker.txt"],
  [ksh, "ksh", "printf approved > marker.txt"],
  [pwsh, "powershell", "Write-Output approved > marker.txt"],
  [sh, "sh", "printf approved > marker.txt"],
  [zsh, "zsh", "print -r -- ${(L):-APPROVED} >! marker.txt"],
] as const) {
  const run = shell ? it.instance : it.instance.skip
  run(
    `rechecks ${kind} after the external directory approval and before a real spawn`,
    () =>
      Effect.gen(function* () {
        const outside = yield* tmpdirScoped()
        const apps = yield* ShellTool
        const tool = yield* apps.init()
        const requests: Request[] = []
        const events: string[] = []
        const ctx = context(requests, events)
        const args = { command: script, workdir: outside }
        const result = yield* tool.execute(args, ctx).pipe(Effect.exit)
        expect(Exit.isFailure(result)).toBe(true)
        expect(events).toEqual(["external_directory", "bash", "recheck"])
        expect(requests.at(1)?.managedShell?.kind).toBe(kind)
        const marker = path.join(outside, "marker.txt")
        expect(yield* Effect.promise(() => Bun.file(marker).exists())).toBe(false)

        const ok = yield* tool.execute(args, { ...ctx, recheck: () => Effect.void })
        expect(ok.metadata.exit).toBe(0)
        expect(yield* Effect.promise(() => Bun.file(marker).text())).toContain("approved")
      }),
    { git: true, config: { shell } },
  )
}

const unix = process.platform !== "win32" && bash ? it.instance : it.instance.skip

it.instance("keeps external zsh glob arguments and multios destinations in the skill scan", () =>
  Effect.gen(function* () {
    const inst = yield* TestInstance
    const scan = yield* ShellPermission
    const result = yield* scan.decompose({
      shell: "/bin/zsh",
      command: "cat ../*.txt(.N) >! ../../one >! ../../two",
      cwd: inst.directory,
    })
    expect(result.managedShell).toMatchObject({ kind: "zsh", uncertain: true })
    expect(result.dirs).toContain(FSUtil.normalizePathPattern(path.resolve(inst.directory, "../*")))
    expect(result.managedDirs).toEqual([FSUtil.normalizePathPattern(path.resolve(inst.directory, "../../*"))])
  }),
)

for (const [shell, command] of [
  ["sh", "env -C ../outside cat notes.txt"],
  ["dash", "env --chdir ../outside cat notes.txt"],
  ["ksh", "env --chdir=../outside cat notes.txt"],
  ["sh", "env --chd=../outside cat notes.txt"],
  ["dash", "env --chd ../outside cat notes.txt"],
  ["ksh", "env -S '-C ${PWD} cat ../outside/notes.txt'"],
  ["sh", `env -C "$(pwd)" cat ../outside/notes.txt`],
] as const) {
  it.instance(`${shell} resolves env -C relative operands outside the instance: ${command}`, () =>
    Effect.gen(function* () {
      const inst = yield* TestInstance
      const scan = yield* ShellPermission
      const result = yield* scan.decompose({ shell, command, cwd: inst.directory })
      expect(result.managedShell).toMatchObject({ kind: shell, uncertain: true })
      expect(result.managedShell.commands.some((item) => item.startsWith("cat "))).toBe(true)
      expect(result.managedDirs).toEqual([FSUtil.normalizePathPattern(path.resolve(inst.directory, "../outside/*"))])
    }),
  )
}

unix("resolves env -C symlink bases physically before normalizing relative operands", () =>
  Effect.gen(function* () {
    const inst = yield* TestInstance
    const root = FSUtil.resolve(inst.directory)
    yield* Effect.promise(() => symlink(".", path.join(root, "link")))
    const scan = yield* ShellPermission
    const result = yield* scan.decompose({
      shell: "sh",
      command: "env -C link cat ../outside/notes.txt",
      cwd: inst.directory,
    })
    expect(result.managedShell).toMatchObject({ kind: "sh", uncertain: true })
    expect(result.managedDirs).toEqual([FSUtil.normalizePathPattern(path.resolve(root, "../outside/*"))])
  }),
)

unix("resolves quoted tilde env -C operands against the effective directory", () =>
  Effect.gen(function* () {
    const inst = yield* TestInstance
    const scan = yield* ShellPermission
    const result = yield* scan.decompose({
      shell: "sh",
      command: "env -C ../outside cat '~/notes.txt'",
      cwd: inst.directory,
    })
    expect(result.managedShell).toMatchObject({ kind: "sh", uncertain: true })
    const target = path.dirname(path.resolve(inst.directory, "../outside/~/notes.txt"))
    expect(result.managedDirs).toEqual([FSUtil.normalizePathPattern(path.join(target, "*"))])
  }),
)

unix("does not follow a final symlink operand for env -C file commands", () =>
  Effect.gen(function* () {
    const inst = yield* TestInstance
    const root = FSUtil.resolve(inst.directory)
    yield* Effect.promise(() => symlink("/etc/passwd", path.join(root, "link")))
    const scan = yield* ShellPermission
    const result = yield* scan.decompose({
      shell: "sh",
      command: "env -C . rm link",
      cwd: inst.directory,
    })
    expect(result.managedShell).toMatchObject({ kind: "sh", uncertain: true })
    expect(result.managedDirs).toEqual([])
  }),
)

unix(
  "denies env -C relative operands before spawning under an external-directory deny",
  () =>
    Effect.gen(function* () {
      const inst = yield* TestInstance
      const tool = yield* (yield* ShellTool).init()
      const outside = FSUtil.normalizePathPattern(path.resolve(inst.directory, "../outside/*"))
      const policy = MemberPolicySchema.parse({
        schema_version: 2,
        managed: true,
        organization_id: "9d278969-5453-4ae3-a51f-a8d2274a7b56",
        revision: 1,
        max_age_seconds: 300,
        policy: {
          agent_permissions: {
            layers: [
              {
                schema_version: 2,
                tools: {
                  external_directory: {
                    rules: [{ pattern: outside, action: "deny" }],
                    fallback: "allow",
                  },
                },
                shell: { allowed_shells: ["bash"], fallback: "allow", rules: [] },
              },
            ],
          },
        },
      })
      const denied = new Error("denied")
      const result = yield* tool
        .execute(
          { command: "env -C ../outside cat notes.txt" },
          {
            ...context([], []),
            ask: (request) =>
              Effect.sync(() => {
                const decision = decide(
                  policy,
                  {
                    tool: request.permission,
                    resources: request.patterns,
                    shell: request.managedShell,
                  },
                  Wildcard.match,
                )
                if (decision === "deny") throw denied
                expect(decision).toBe("allow")
              }),
            recheck: () => Effect.void,
          },
        )
        .pipe(Effect.exit)
      expect(Exit.isFailure(result) && Cause.squash(result.cause)).toBe(denied)
    }),
  { git: true, config: { shell: bash ?? "bash" } },
)

unix(
  "rechecks the full shell operation after sandbox escalation",
  () =>
    Effect.gen(function* () {
      const inst = yield* TestInstance
      yield* Effect.promise(() => Bun.write(path.join(inst.directory, "note.txt"), "hello"))
      const tool = yield* (yield* ShellTool).init()
      const events: string[] = []
      const result = yield* tool
        .execute(
          { command: "git add note.txt; printf ok > marker.txt" },
          { ...context([], events), extra: { sandboxed: true } },
        )
        .pipe(Effect.exit)
      expect(Exit.isFailure(result)).toBe(true)
      expect(events).toEqual(["bash", "sandbox_escalation", "recheck"])
      expect(yield* Effect.promise(() => Bun.file(path.join(inst.directory, "marker.txt")).exists())).toBe(false)
    }),
  { git: true, config: { shell: bash } },
)

unix("rechecks a skill batch before each approved command", () =>
  Effect.gen(function* () {
    const inst = yield* TestInstance
    const scan = yield* ShellPermission
    const requests: Request[] = []
    const events: string[] = []
    const ctx = context(requests, events)
    const result = yield* SkillInject.render({
      shell: bash ?? "bash",
      cwd: inst.directory,
      content: "!`printf first > first.txt` !`printf second > second.txt`",
      trusted: true,
      disabled: false,
      skill: "example",
      ctx: {
        ...ctx,
        recheck: () =>
          events.includes("first recheck") ? ctx.recheck() : Effect.sync(() => void events.push("first recheck")),
      },
      decompose: scan.decompose,
    }).pipe(Effect.exit)
    expect(Exit.isFailure(result)).toBe(true)
    expect(events).toEqual(["bash", "first recheck", "recheck"])
    expect(requests.at(0)?.managedShell).toEqual({
      kind: "bash",
      name: "bash",
      commands: ["printf first", "printf second"],
      uncertain: true,
    })
    expect(yield* Effect.promise(() => Bun.file(path.join(inst.directory, "first.txt")).text())).toBe("first")
    expect(yield* Effect.promise(() => Bun.file(path.join(inst.directory, "second.txt")).exists())).toBe(false)
  }),
)

unix("rechecks a model-driven background launch before spawning", () =>
  Effect.gen(function* () {
    const inst = yield* TestInstance
    const tool = yield* (yield* BackgroundProcessTool).init()
    const requests: Request[] = []
    const events: string[] = []
    const ctx = context(requests, events)
    const result = yield* tool.execute({ action: "start", command: "printf ready > marker.txt" }, ctx).pipe(Effect.exit)
    expect(Exit.isFailure(result)).toBe(true)
    expect(events).toEqual(["bash", "recheck"])
    expect(requests.at(0)?.managedShell?.uncertain).toBe(true)
    expect(yield* Effect.promise(() => BackgroundProcess.list({ sessionID: ctx.sessionID }))).toEqual([])
    expect(yield* Effect.promise(() => Bun.file(path.join(inst.directory, "marker.txt")).exists())).toBe(false)
  }),
)

unix(
  "a refused model-driven restart leaves the existing background process running",
  () =>
    Effect.gen(function* () {
      const inst = yield* TestInstance
      const tool = yield* (yield* BackgroundProcessTool).init()
      const asks: Request[] = []
      const events: string[] = []
      const ctx = context(asks, events)
      const info = yield* Effect.promise(() =>
        BackgroundProcess.start(
          {
            sessionID: ctx.sessionID,
            command: "printf 'ready\\n'; sleep 30",
            cwd: inst.directory,
            ready: { pattern: "ready" },
          },
          { shell: bash ?? "bash" },
        ),
      )
      try {
        const result = yield* tool.execute({ action: "restart", id: info.id }, ctx).pipe(Effect.exit)
        expect(Exit.isFailure(result)).toBe(true)
        expect(events).toEqual(["bash", "recheck"])
        expect(asks.at(0)).toMatchObject({ managedOnly: true, managedShell: { uncertain: true } })
        const current = yield* Effect.promise(() => BackgroundProcess.get(info.id))
        expect(current).toMatchObject({ pid: info.pid, status: "ready" })
      } finally {
        yield* Effect.promise(() => BackgroundProcess.stop(info.id))
      }
    }),
  20_000,
)
