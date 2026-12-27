import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { afterEach, describe, expect, test } from "bun:test"
import { Cause, Effect, Exit, Fiber, Layer, ManagedRuntime } from "effect"
import path from "path"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { Global } from "@opencode-ai/core/global"
import { Agent } from "../../../src/agent/agent"
import { Bus } from "../../../src/bus"
import { Config } from "../../../src/config/config"
import { RuntimeFlags } from "../../../src/effect/runtime-flags"
import { Permission } from "../../../src/permission"
import { EventV2Bridge } from "../../../src/event-v2-bridge"
import { PermissionV1 } from "@opencode-ai/core/v1/permission"
import { Database } from "@opencode-ai/core/database/database"
import { provideTestInstance } from "../../fixture/fixture"
import { MessageID, SessionID } from "../../../src/session/schema"
import { Shell } from "@opencode-ai/core/shell"
import { Truncate } from "../../../src/tool/truncate"
import { ShellTool } from "../../../src/tool/shell"
import { Plugin } from "../../../src/plugin"
import { disposeAllInstances, provideTmpdirInstance, tmpdir } from "../../fixture/fixture"
import { testEffect } from "../../lib/effect"
import { ConfigProtection } from "../../../src/kilocode/permission/config-paths"
import { KilocodePaths } from "../../../src/kilocode/paths"

const runtime = ManagedRuntime.make(
  Layer.mergeAll(
    AppNodeBuilder.build(CrossSpawnSpawner.node),
    AppNodeBuilder.build(FSUtil.node),
    AppNodeBuilder.build(Config.node),
    RuntimeFlags.layer(),
    AppNodeBuilder.build(Plugin.node),
    AppNodeBuilder.build(Truncate.node),
    AppNodeBuilder.build(Agent.node),
  ),
)

const ctx = {
  sessionID: SessionID.make("ses_external_directory_allow"),
  messageID: MessageID.make("msg_external_directory_allow"),
  callID: "call_external_directory_allow",
  agent: "code",
  abort: AbortSignal.any([]),
  messages: [],
  metadata: () => Effect.void,
  ask: () => Effect.void,
}

const ruleset: Permission.Ruleset = [{ permission: "external_directory", pattern: "*", action: "allow" }]
const psNames = new Set(["powershell", "pwsh"])
const ps =
  process.platform === "win32"
    ? [Bun.which("pwsh"), Bun.which("powershell")]
        .filter((shell): shell is string => Boolean(shell))
        .map((shell) => ({ label: Shell.name(shell), shell }))
        .filter((item) => psNames.has(item.label))
    : []

Shell.acceptable.reset()

const init = () => runtime.runPromise(ShellTool.pipe(Effect.flatMap((info) => info.init())))
const quote = (text: string) => `"${text.replaceAll('"', '\\"')}"`
const glob = (file: string) =>
  process.platform === "win32" ? FSUtil.normalizePathPattern(file) : file.replaceAll("\\", "/")
const variants = (dir: string) => {
  if (process.platform !== "win32") return [dir]
  const full = FSUtil.normalizePath(dir)
  const slash = full.replaceAll("\\", "/")
  const root = slash.replace(/^[A-Za-z]:/, "")
  return Array.from(new Set([full, slash, root, root.toLowerCase()]))
}
const config = path.resolve(Global.Path.config)
const configFile = path.join(config, "hello.txt")
const configGlob = glob(path.join(config, "*"))
const bus = Bus.layer
const env = Layer.mergeAll(AppNodeBuilder.build(Permission.node), bus, AppNodeBuilder.build(CrossSpawnSpawner.node))
const it = testEffect(env)

const ask = (input: Permission.AskInput) =>
  Effect.gen(function* () {
    const permission = yield* Permission.Service
    return yield* permission.ask(input)
  })

const reply = (input: Permission.ReplyInput) =>
  Effect.gen(function* () {
    const permission = yield* Permission.Service
    return yield* permission.reply(input)
  })

const saveAlwaysRules = (input: Parameters<Permission.Interface["saveAlwaysRules"]>[0]) =>
  Effect.gen(function* () {
    const permission = yield* Permission.Service
    return yield* permission.saveAlwaysRules(input)
  })

const list = () =>
  Effect.gen(function* () {
    const permission = yield* Permission.Service
    return yield* permission.list()
  })

const capture = (requests: Array<Omit<Permission.Request, "id" | "sessionID" | "tool">>, stop?: Error) => ({
  ...ctx,
  ask: (req: Omit<Permission.Request, "id" | "sessionID" | "tool">) =>
    Effect.sync(() => {
      requests.push(req)
      if (stop) throw stop
    }),
})

const withShell = (item: { shell: string }, fn: () => Promise<void>) => async () => {
  const prev = process.env.SHELL
  process.env.SHELL = item.shell
  Shell.acceptable.reset()
  Shell.preferred.reset()
  try {
    await fn()
  } finally {
    if (prev === undefined) delete process.env.SHELL
    else process.env.SHELL = prev
    Shell.acceptable.reset()
    Shell.preferred.reset()
  }
}

const reject = () =>
  Effect.gen(function* () {
    for (const req of yield* list()) {
      yield* reply({ requestID: req.id, reply: "reject" })
    }
  })

const immediate = (pending: Effect.Effect<void, Permission.Error, Permission.Service>) =>
  Effect.gen(function* () {
    const exit = yield* pending.pipe(Effect.timeout("2 seconds"), Effect.exit)
    if (Exit.isFailure(exit)) {
      const items = yield* list()
      if (items.length > 0) {
        yield* reject()
      }
      return yield* exit
    }
    expect(yield* list()).toHaveLength(0)
  })

const wait = (count: number) =>
  Effect.gen(function* () {
    for (const _ of Array.from({ length: 500 })) {
      const items = yield* list()
      if (items.length === count) return items
      yield* Effect.sleep("10 millis")
    }
    return yield* Effect.fail(new Error(`timed out waiting for ${count} pending permission request(s)`))
  })

afterEach(async () => {
  await disposeAllInstances()
})

describe("external_directory allow config protection", () => {
  it.live("allows file-tool external_directory requests for global config paths", () =>
    provideTmpdirInstance(
      () =>
        immediate(
          ask({
            id: PermissionV1.ID.make("permission_file_external_read"),
            sessionID: SessionID.make("session_file_external_read"),
            permission: "external_directory",
            patterns: [configGlob],
            metadata: { filepath: configFile, parentDir: config },
            always: [configGlob],
            ruleset,
          }),
        ),
      { git: true },
    ),
  )

  it.live("allows read-only bash external_directory requests for global config paths", () =>
    provideTmpdirInstance(
      () =>
        immediate(
          ask({
            id: PermissionV1.ID.make("permission_bash_external_read"),
            sessionID: SessionID.make("session_bash_external_read"),
            permission: "external_directory",
            patterns: [configGlob],
            metadata: { command: `cat ${quote(configFile)}`, access: "read" },
            always: [configGlob],
            ruleset,
          }),
        ),
      { git: true },
    ),
  )

  it.live("downgrades always replies for protected global config requests without persisting rules", () =>
    provideTmpdirInstance(
      () =>
        Effect.gen(function* () {
          const input = {
            sessionID: SessionID.make("session_bash_external_always"),
            permission: "external_directory",
            patterns: [configGlob],
            metadata: { command: `rm ${quote(configFile)}` },
            always: [configGlob],
            ruleset,
          } as const
          const firstID = PermissionV1.ID.make("permission_bash_external_always")
          const first = yield* ask({ ...input, id: firstID }).pipe(Effect.forkScoped)
          const requests = yield* wait(1)
          expect(requests[0]).toMatchObject({ id: firstID, always: [], approval: { capabilities: { always: false } } })
          expect(yield* saveAlwaysRules({ requestID: firstID, approvedAlways: [configGlob] })).toBe(false)
          expect(yield* reply({ requestID: firstID, reply: "always" })).toBe(true)
          yield* Fiber.join(first)

          const secondID = PermissionV1.ID.make("permission_bash_external_always_again")
          const second = yield* ask({ ...input, id: secondID }).pipe(Effect.forkScoped)
          const again = yield* wait(1)
          expect(again[0]?.id).toBe(secondID)
          yield* reply({ requestID: secondID, reply: "reject" })
          const exit = yield* Fiber.await(second)
          expect(Exit.isFailure(exit)).toBe(true)
        }),
      { git: true },
    ),
  )

  for (const pattern of variants(configGlob)) {
    test(`detects unknown bash external_directory requests for global config paths [${pattern}]`, () => {
      expect(
        ConfigProtection.isRequest({
          permission: "external_directory",
          patterns: [pattern],
          metadata: { command: `rm ${quote(configFile)}` },
        }),
      ).toBe(true)
    })
  }

  it.live("keeps unknown bash external_directory requests for global config paths protected", () =>
    provideTmpdirInstance(
      () =>
        Effect.gen(function* () {
          const pending = yield* ask({
            id: PermissionV1.ID.make("permission_bash_external_write"),
            sessionID: SessionID.make("session_bash_external_write"),
            permission: "external_directory",
            patterns: [configGlob],
            metadata: { command: `rm ${quote(configFile)}` },
            always: [configGlob],
            ruleset,
          }).pipe(Effect.forkScoped)

          const requests = yield* wait(1)
          expect(requests[0]).toMatchObject({
            id: PermissionV1.ID.make("permission_bash_external_write"),
            permission: "external_directory",
            always: [],
            approval: { provenance: "local", capabilities: { always: false, automatic: true } },
            metadata: { disableAlways: true, configProtected: true },
          })

          yield* reply({ requestID: PermissionV1.ID.make("permission_bash_external_write"), reply: "reject" })
          const exit = yield* Fiber.await(pending)
          expect(Exit.isFailure(exit)).toBe(true)
          if (Exit.isFailure(exit)) {
            expect(Cause.squash(exit.cause)).toBeInstanceOf(Permission.RejectedError)
          }
        }),
      { git: true },
    ),
  )

  it.live("persists approval for one exact global skill directory", () =>
    provideTmpdirInstance(
      () =>
        Effect.gen(function* () {
          const pattern = glob(path.join(KilocodePaths.globalDirs()[0], "skills", "axiom-sre", "*"))
          const input = {
            sessionID: SessionID.make("session_global_skill"),
            permission: "external_directory",
            patterns: [pattern],
            metadata: { command: "node scripts/query.mjs", rules: ["*"] },
            always: [pattern],
            ruleset,
          } as const
          const pending = yield* ask({
            ...input,
            id: PermissionV1.ID.make("permission_global_skill"),
          }).pipe(Effect.forkScoped)

          const requests = yield* wait(1)
          expect(requests[0]).toMatchObject({
            id: PermissionV1.ID.make("permission_global_skill"),
            permission: "external_directory",
            patterns: [pattern],
          })
          const always = (requests[0]?.always ?? []) as string[]
          expect(always).toHaveLength(1)
          expect(always[0]).toMatch(/skills\/axiom-sre\/\*$/)
          const rules = (requests[0]?.metadata?.rules ?? []) as string[]
          expect(rules).toHaveLength(1)
          expect(rules[0]).toMatch(/skills\/axiom-sre\/\*$/)
          expect(requests[0]?.metadata).not.toMatchObject({ disableAlways: true, configProtected: true })

          yield* reply({ requestID: PermissionV1.ID.make("permission_global_skill"), reply: "always" })
          yield* Fiber.join(pending)
          yield* immediate(ask(input))

          const sibling = glob(path.join(KilocodePaths.globalDirs()[0], "skills", "other", "*"))
          const next = yield* ask({
            ...input,
            id: PermissionV1.ID.make("permission_other_skill"),
            patterns: [sibling],
            always: [sibling],
          }).pipe(Effect.forkScoped)
          expect(yield* wait(1)).toMatchObject([{ id: PermissionV1.ID.make("permission_other_skill") }])
          yield* reply({ requestID: PermissionV1.ID.make("permission_other_skill"), reply: "reject" })
          expect(Exit.isFailure(yield* Fiber.await(next))).toBe(true)
        }),
      { git: true },
    ),
  )

  it.live("limits selected approval rules to the exact global skill directory", () =>
    provideTmpdirInstance(
      () =>
        Effect.gen(function* () {
          const pattern = glob(path.join(KilocodePaths.globalDirs()[0], "skills", "selected-skill", "*"))
          const id = PermissionV1.ID.make("permission_selected_skill")
          const input = {
            sessionID: SessionID.make("session_selected_skill"),
            permission: "external_directory",
            patterns: [pattern],
            metadata: { command: "node scripts/query.mjs", rules: ["*"] },
            always: ["*"],
            ruleset,
          } as const
          const pending = yield* ask({ ...input, id }).pipe(Effect.forkScoped)

          const reqs = yield* wait(1)
          expect(reqs[0]).toMatchObject({ id })
          const always = (reqs[0]?.always ?? []) as string[]
          expect(always).toHaveLength(1)
          expect(always[0]).toMatch(/skills\/selected-skill\/\*$/)
          const rules = (reqs[0]?.metadata?.rules ?? []) as string[]
          expect(rules).toHaveLength(1)
          expect(rules[0]).toMatch(/skills\/selected-skill\/\*$/)
          yield* saveAlwaysRules({ requestID: id, approvedAlways: ["*", rules[0]] })
          yield* reply({ requestID: id, reply: "once" })
          yield* Fiber.join(pending)
          yield* immediate(ask(input))
        }),
      { git: true },
    ),
  )

  it.live("always approval drains another pending request for the same global skill", () =>
    provideTmpdirInstance(
      () =>
        Effect.gen(function* () {
          const name = String(PermissionV1.ID.ascending())
          const pattern = glob(path.join(KilocodePaths.globalDirs()[0], "skills", name, "*"))
          const input = {
            permission: "external_directory",
            patterns: [pattern],
            metadata: { command: "node scripts/query.mjs" },
            always: [pattern],
            ruleset,
          } as const
          const first = yield* ask({
            ...input,
            id: PermissionV1.ID.make("permission_drain_first"),
            sessionID: SessionID.make("session_drain_first"),
          }).pipe(Effect.forkScoped)
          const second = yield* ask({
            ...input,
            id: PermissionV1.ID.make("permission_drain_second"),
            sessionID: SessionID.make("session_drain_second"),
          }).pipe(Effect.forkScoped)

          expect(yield* wait(2)).toHaveLength(2)
          yield* reply({ requestID: PermissionV1.ID.make("permission_drain_first"), reply: "always" })
          yield* Fiber.join(first)
          yield* Fiber.join(second)
          expect(yield* list()).toEqual([])
        }),
      { git: true },
    ),
  )

  it.live("selected approval drains another pending request for the same global skill", () =>
    provideTmpdirInstance(
      () =>
        Effect.gen(function* () {
          const name = String(PermissionV1.ID.ascending())
          const pattern = glob(path.join(KilocodePaths.globalDirs()[0], "skills", name, "*"))
          const input = {
            permission: "external_directory",
            patterns: [pattern],
            metadata: { command: "node scripts/query.mjs" },
            always: [pattern],
            ruleset,
          } as const
          const firstID = PermissionV1.ID.make("permission_selected_drain_first")
          const first = yield* ask({
            ...input,
            id: firstID,
            sessionID: SessionID.make("session_selected_drain_first"),
          }).pipe(Effect.forkScoped)
          const second = yield* ask({
            ...input,
            id: PermissionV1.ID.make("permission_selected_drain_second"),
            sessionID: SessionID.make("session_selected_drain_second"),
          }).pipe(Effect.forkScoped)

          const requests = yield* wait(2)
          const rule = (requests.find((item) => item.id === firstID)?.metadata?.rules as string[])[0]
          yield* saveAlwaysRules({ requestID: firstID, approvedAlways: [rule] })
          yield* Fiber.join(second)
          expect(yield* list()).toMatchObject([{ id: firstID }])
          yield* reply({ requestID: firstID, reply: "once" })
          yield* Fiber.join(first)
        }),
      { git: true },
    ),
  )

  it.live("does not drain a global skill from an exact project rule", () =>
    provideTmpdirInstance(
      () =>
        Effect.gen(function* () {
          const target = glob(
            path.join(KilocodePaths.globalDirs()[0], "skills", String(PermissionV1.ID.ascending()), "*"),
          )
          const approved = glob(
            path.join(KilocodePaths.globalDirs()[0], "skills", String(PermissionV1.ID.ascending()), "*"),
          )
          const targetID = PermissionV1.ID.make("permission_project_rule_target")
          const targetPending = yield* ask({
            id: targetID,
            sessionID: SessionID.make("session_project_rule_target"),
            permission: "external_directory",
            patterns: [target],
            metadata: { command: "node scripts/query.mjs" },
            always: [target],
            ruleset: [{ permission: "external_directory", pattern: target, action: "allow" }],
          }).pipe(Effect.forkScoped)
          const approvedID = PermissionV1.ID.make("permission_project_rule_approved")
          const approvedPending = yield* ask({
            id: approvedID,
            sessionID: SessionID.make("session_project_rule_approved"),
            permission: "external_directory",
            patterns: [approved],
            metadata: { command: "node scripts/query.mjs" },
            always: [approved],
            ruleset,
          }).pipe(Effect.forkScoped)

          expect(yield* wait(2)).toHaveLength(2)
          yield* reply({ requestID: approvedID, reply: "always" })
          yield* Fiber.join(approvedPending)
          expect(yield* list()).toMatchObject([{ id: targetID }])
          yield* reply({ requestID: targetID, reply: "reject" })
          expect(Exit.isFailure(yield* Fiber.await(targetPending))).toBe(true)
        }),
      { git: true },
    ),
  )
})

describe("data protection with allow rules", () => {
  const ruleset: Permission.Ruleset = [{ permission: "*", pattern: "*", action: "allow" }]

  for (const permission of ["edit", "external_directory"]) {
    it.live(`requires one-shot approval for ${permission} on internal data`, () =>
      provideTmpdirInstance(
        () =>
          Effect.gen(function* () {
            const target = path.join(Global.Path.data, permission === "edit" ? "auth.json" : "*")
            const input = {
              sessionID: SessionID.make(`session_data_${permission}`),
              permission,
              patterns: [target],
              always: ["*"],
              metadata: {},
              ruleset,
            }
            const id = PermissionV1.ID.ascending()
            const pending = yield* ask({ ...input, id }).pipe(Effect.forkScoped)
            expect(yield* wait(1)).toMatchObject([{ id, metadata: { disableAlways: true, configProtected: true } }])
            yield* saveAlwaysRules({ requestID: id, approvedAlways: ["*"] })
            yield* reply({ requestID: id, reply: "always" })
            yield* Fiber.join(pending)

            const next = PermissionV1.ID.ascending()
            const again = yield* ask({ ...input, id: next }).pipe(Effect.forkScoped)
            expect(yield* wait(1)).toMatchObject([{ id: next }])
            const service = yield* Permission.Service
            yield* service.allowEverything({ enable: true, sessionID: input.sessionID })
            expect(yield* list()).toMatchObject([{ id: next }])
            yield* reply({ requestID: next, reply: "reject" })
            expect(Exit.isFailure(yield* Fiber.await(again))).toBe(true)
          }),
        { git: true },
      ),
    )
  }

  it.live("preserves normal approval rules for data plans and worktree source edits", () =>
    provideTmpdirInstance(
      () =>
        Effect.gen(function* () {
          for (const file of [
            path.join(Global.Path.data, "plans", "123-plan.md"),
            path.join(Global.Path.data, "worktree", "project", "checkout", "package.json"),
            path.join(Global.Path.data, "worktree", "project", "checkout", "src", "index.ts"),
            path.join(Global.Path.data, "worktree", "project", "checkout", ".kilo", "plans", "plan.md"),
          ]) {
            yield* immediate(
              ask({
                sessionID: SessionID.make("session_data_allowed"),
                permission: "edit",
                patterns: [file],
                metadata: { filepath: file },
                always: ["*"],
                ruleset,
              }),
            )
          }
        }),
      { git: true },
    ),
  )
})

describe("bash external_directory access metadata", () => {
  test("emits read access metadata for cat external files", async () => {
    await using outer = await tmpdir({ init: (dir) => Bun.write(path.join(dir, "hello.txt"), "hello") })
    await using tmp = await tmpdir({ git: true })
    await provideTestInstance({
      directory: tmp.path,
      fn: async () => {
        const bash = await init()
        const err = new Error("stop after external permission")
        const requests: Array<Omit<Permission.Request, "id" | "sessionID" | "tool">> = []
        const file = path.join(outer.path, "hello.txt")
        const command = `cat ${quote(file)}`

        await expect(
          Effect.runPromise(bash.execute({ command, description: "Read external file" }, capture(requests, err))),
        ).rejects.toThrow(err.message)

        const req = requests.find((item) => item.permission === "external_directory")
        expect(req).toMatchObject({
          patterns: [glob(path.join(outer.path, "*"))],
          metadata: { command, access: "read" },
        })
      },
    })
  })

  for (const item of ps) {
    test(
      `emits read access metadata for Get-Content external files [${item.label}]`,
      withShell(item, async () => {
        await using outer = await tmpdir({ init: (dir) => Bun.write(path.join(dir, "hello.txt"), "hello") })
        await using tmp = await tmpdir({ git: true })
        await provideTestInstance({
          directory: tmp.path,
          fn: async () => {
            const bash = await init()
            const err = new Error("stop after external permission")
            const requests: Array<Omit<Permission.Request, "id" | "sessionID" | "tool">> = []
            const file = path.join(outer.path, "hello.txt")
            const command = `Get-Content ${quote(file)}`

            await expect(
              Effect.runPromise(bash.execute({ command, description: "Read external file" }, capture(requests, err))),
            ).rejects.toThrow(err.message)

            const req = requests.find((item) => item.permission === "external_directory")
            expect(req).toMatchObject({
              patterns: [glob(path.join(outer.path, "*"))],
              metadata: { command, access: "read" },
            })
          },
        })
      }),
    )
  }

  test("does not emit read access metadata for mutating external file commands", async () => {
    await using outer = await tmpdir({ init: (dir) => Bun.write(path.join(dir, "hello.txt"), "hello") })
    await using tmp = await tmpdir({ git: true })
    await provideTestInstance({
      directory: tmp.path,
      fn: async () => {
        const bash = await init()
        const file = path.join(outer.path, "hello.txt")
        const target = path.join(tmp.path, "target.txt")
        const commands = [
          `rm ${quote(file)}`,
          `mv ${quote(file)} ${quote(target)}`,
          `cp ${quote(file)} ${quote(target)}`,
          `touch ${quote(file)}`,
        ]

        for (const command of commands) {
          const err = new Error("stop after external permission")
          const requests: Array<Omit<Permission.Request, "id" | "sessionID" | "tool">> = []
          await expect(
            Effect.runPromise(bash.execute({ command, description: "Mutate external file" }, capture(requests, err))),
          ).rejects.toThrow(err.message)

          const req = requests.find((item) => item.permission === "external_directory")
          expect(req).toBeDefined()
          expect(req?.metadata).not.toMatchObject({ access: "read" })
        }
      },
    })
  })

  test("does not emit read access metadata for mixed read and write external commands", async () => {
    await using outer = await tmpdir({ init: (dir) => Bun.write(path.join(dir, "hello.txt"), "hello") })
    await using tmp = await tmpdir({ git: true })
    await provideTestInstance({
      directory: tmp.path,
      fn: async () => {
        const bash = await init()
        const file = path.join(outer.path, "hello.txt")
        const commands = [`cat ${quote(file)} && rm ${quote(file)}`, `cat ${quote(file)} && printf x > ${quote(file)}`]

        for (const command of commands) {
          const err = new Error("stop after external permission")
          const requests: Array<Omit<Permission.Request, "id" | "sessionID" | "tool">> = []

          await expect(
            Effect.runPromise(
              bash.execute({ command, description: "Read then write external file" }, capture(requests, err)),
            ),
          ).rejects.toThrow(err.message)

          const req = requests.find((item) => item.permission === "external_directory")
          expect(req).toBeDefined()
          expect(req?.metadata).not.toMatchObject({ access: "read" })
        }
      },
    })
  })
})
