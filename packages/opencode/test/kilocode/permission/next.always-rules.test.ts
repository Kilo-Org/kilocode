import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { expect, describe, afterAll } from "bun:test"
import fs from "fs/promises"
import path from "path"
import { Cause, Effect, Exit, Fiber, Layer } from "effect"
import { Bus } from "../../../src/bus"
import { Permission } from "../../../src/permission"
import { EventV2Bridge } from "../../../src/event-v2-bridge"
import { PermissionV1 } from "@opencode-ai/core/v1/permission"
import { Database } from "@opencode-ai/core/database/database"
import { SessionID } from "../../../src/session/schema"
import * as Config from "../../../src/config/config"
import { InstanceRuntime } from "../../../src/project/instance-runtime"
import { Global } from "@opencode-ai/core/global"
import * as CrossSpawnSpawner from "@opencode-ai/core/cross-spawn-spawner"
import { provideTmpdirInstance } from "../../fixture/fixture"
import { testEffect } from "../../lib/effect"

const bus = Bus.layer
const env = Layer.mergeAll(
  AppNodeBuilder.build(Permission.node),
  AppNodeBuilder.build(Config.node),
  bus,
  AppNodeBuilder.build(CrossSpawnSpawner.node),
)
const it = testEffect(env)

afterAll(async () => {
  const dir = Global.Path.config
  for (const file of ["kilo.jsonc", "kilo.json", "config.json", "opencode.json", "opencode.jsonc"]) {
    await fs.rm(path.join(dir, file), { force: true }).catch(() => {})
  }
  await Effect.runPromise(
    Config.Service.use((svc) => svc.invalidate()).pipe(
      Effect.scoped,
      Effect.provide(AppNodeBuilder.build(Config.node)),
    ),
  )
  await InstanceRuntime.disposeAllInstances()
})

const ask = (input: Parameters<Permission.Interface["ask"]>[0]) =>
  Effect.gen(function* () {
    const permission = yield* Permission.Service
    return yield* permission.ask(input)
  })

const reply = (input: Parameters<Permission.Interface["reply"]>[0]) =>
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

const waitForPending = (count: number) =>
  Effect.gen(function* () {
    const permission = yield* Permission.Service
    for (let i = 0; i < 100; i++) {
      const items = yield* permission.list()
      if (items.length >= count) return items
      yield* Effect.sleep("10 millis")
    }
    return yield* Effect.fail(new Error(`timed out waiting for ${count} pending permission request(s)`))
  })

function withDir(options: { git?: boolean } | undefined, self: (dir: string) => Effect.Effect<any, any, any>) {
  return provideTmpdirInstance(self, options)
}

const expectFailure = <E>(exit: Exit.Exit<unknown, E>, ErrorClass: new (...args: any[]) => unknown) => {
  expect(Exit.isFailure(exit)).toBe(true)
  if (Exit.isFailure(exit)) {
    expect(Cause.squash(exit.cause)).toBeInstanceOf(ErrorClass)
  }
}

describe("saveAlwaysRules", () => {
  it.live("approved rules auto-allow future requests", () =>
    withDir({ git: true }, () =>
      Effect.gen(function* () {
        const asking = yield* ask({
          id: PermissionV1.ID.make("permission_1"),
          sessionID: SessionID.make("session_test"),
          permission: "bash",
          patterns: ["npm install"],
          metadata: { rules: ["npm *", "npm install"] },
          always: ["npm install *"],
          ruleset: [],
        }).pipe(Effect.forkScoped)

        yield* waitForPending(1)
        yield* saveAlwaysRules({
          requestID: PermissionV1.ID.make("permission_1"),
          approvedAlways: ["npm install"],
        })
        yield* reply({ requestID: PermissionV1.ID.make("permission_1"), reply: "once" })
        yield* Fiber.join(asking)

        const result = yield* ask({
          sessionID: SessionID.make("session_test"),
          permission: "bash",
          patterns: ["npm install"],
          metadata: {},
          always: [],
          ruleset: [],
        })
        expect(result.manual).toBe(false)
      }),
    ),
  )

  it.live("denied rules auto-deny future requests", () =>
    withDir({ git: true }, () =>
      Effect.gen(function* () {
        const asking = yield* ask({
          id: PermissionV1.ID.make("permission_2"),
          sessionID: SessionID.make("session_test"),
          permission: "bash",
          patterns: ["rm -rf /"],
          metadata: { rules: ["rm *", "rm -rf /"] },
          always: ["rm *"],
          ruleset: [],
        }).pipe(Effect.forkScoped)

        yield* waitForPending(1)
        yield* saveAlwaysRules({
          requestID: PermissionV1.ID.make("permission_2"),
          deniedAlways: ["rm -rf /"],
        })
        yield* reply({ requestID: PermissionV1.ID.make("permission_2"), reply: "once" })
        yield* Fiber.join(asking)

        const exit = yield* ask({
          sessionID: SessionID.make("session_test"),
          permission: "bash",
          patterns: ["rm -rf /"],
          metadata: {},
          always: [],
          ruleset: [],
        }).pipe(Effect.exit)
        expectFailure(exit, Permission.DeniedError)
      }),
    ),
  )

  it.live("fails for unknown request ID", () =>
    withDir({ git: true }, () =>
      Effect.gen(function* () {
        const exit = yield* saveAlwaysRules({
          requestID: PermissionV1.ID.make("permission_nonexistent"),
          approvedAlways: ["npm install"],
        }).pipe(Effect.exit)
        expect(Exit.isFailure(exit)).toBe(true)
        if (Exit.isFailure(exit)) {
          expect(Cause.squash(exit.cause)).toMatchObject({
            _tag: "Permission.NotFoundError",
            requestID: "permission_nonexistent",
          })
        }
      }),
    ),
  )

  it.live("clears always capability and downgrades always approval when metadata disables persistence", () =>
    withDir({ git: true }, () =>
      Effect.gen(function* () {
        const id = PermissionV1.ID.make("permission_disable_always")
        const input = {
          sessionID: SessionID.make("session_test"),
          permission: "bash",
          patterns: ["npm install"],
          metadata: { rules: ["npm *"], disableAlways: true },
          always: ["npm *"],
          ruleset: [],
        } as const
        const asking = yield* ask({ ...input, id }).pipe(Effect.forkScoped)

        const items = yield* waitForPending(1)
        expect(items[0]).toMatchObject({
          id,
          always: [],
          approval: { provenance: "local", capabilities: { always: false, automatic: true } },
          metadata: { rules: ["npm *"], disableAlways: true },
        })
        expect(items[0]?.managed).toBeUndefined()
        expect(yield* saveAlwaysRules({ requestID: id, approvedAlways: ["npm *"] })).toBe(false)
        expect(yield* reply({ requestID: id, reply: "always" })).toBe(true)
        yield* Fiber.join(asking)

        const againID = PermissionV1.ID.make("permission_disable_always_again")
        const again = yield* ask({ ...input, id: againID }).pipe(Effect.forkScoped)
        const next = yield* waitForPending(1)
        expect(next[0]?.id).toBe(againID)
        expect(next[0]).toMatchObject({
          always: [],
          approval: { provenance: "local", capabilities: { always: false, automatic: true } },
        })
        yield* reply({ requestID: againID, reply: "reject" })
        const exit = yield* Fiber.await(again)
        expect(Exit.isFailure(exit)).toBe(true)
      }),
    ),
  )

  it.live("ignores patterns not in metadata.rules or always", () =>
    withDir({ git: true }, () =>
      Effect.gen(function* () {
        const asking = yield* ask({
          id: PermissionV1.ID.make("permission_3"),
          sessionID: SessionID.make("session_test"),
          permission: "bash",
          patterns: ["npm install"],
          metadata: { rules: ["npm *", "npm install"] },
          always: ["npm install *"],
          ruleset: [],
        }).pipe(Effect.forkScoped)

        yield* waitForPending(1)
        // "curl" is not in metadata.rules or always — should be silently ignored
        yield* saveAlwaysRules({
          requestID: PermissionV1.ID.make("permission_3"),
          approvedAlways: ["npm install", "curl http://evil.com"],
        })

        yield* reply({ requestID: PermissionV1.ID.make("permission_3"), reply: "once" })
        yield* Fiber.join(asking)

        // npm install was in rules — auto-allowed
        const result = yield* ask({
          sessionID: SessionID.make("session_test"),
          permission: "bash",
          patterns: ["npm install"],
          metadata: {},
          always: [],
          ruleset: [],
        })
        expect(result.manual).toBe(false)

        // curl was NOT in rules — still requires permission
        const curlFiber = yield* ask({
          id: PermissionV1.ID.make("permission_curl"),
          sessionID: SessionID.make("session_test"),
          permission: "bash",
          patterns: ["curl http://evil.com"],
          metadata: {},
          always: [],
          ruleset: [],
        }).pipe(Effect.forkScoped)

        yield* waitForPending(1)
        yield* reply({ requestID: PermissionV1.ID.make("permission_curl"), reply: "reject" })
        expectFailure(yield* Fiber.await(curlFiber), Permission.RejectedError)
      }),
    ),
  )

  it.live("accepts patterns from always array (non-bash tools)", () =>
    withDir({ git: true }, () =>
      Effect.gen(function* () {
        const asking = yield* ask({
          id: PermissionV1.ID.make("permission_nonbash"),
          sessionID: SessionID.make("session_test"),
          permission: "read",
          patterns: ["src/main.ts"],
          metadata: {},
          always: ["*"],
          ruleset: [],
        }).pipe(Effect.forkScoped)

        yield* waitForPending(1)
        // "*" is in always — should be accepted even without metadata.rules
        yield* saveAlwaysRules({
          requestID: PermissionV1.ID.make("permission_nonbash"),
          approvedAlways: ["*"],
        })
        yield* reply({ requestID: PermissionV1.ID.make("permission_nonbash"), reply: "once" })
        yield* Fiber.join(asking)

        // "*" wildcard should auto-allow any read
        const result = yield* ask({
          sessionID: SessionID.make("session_test"),
          permission: "read",
          patterns: ["any/file.ts"],
          metadata: {},
          always: [],
          ruleset: [],
        })
        expect(result.manual).toBe(false)
      }),
    ),
  )

  it.live("saved always approval does not override hard deny ruleset", () =>
    withDir({ git: true }, () =>
      Effect.gen(function* () {
        const asking = yield* ask({
          id: PermissionV1.ID.make("permission_hard_deny_seed"),
          sessionID: SessionID.make("session_test"),
          permission: "bash",
          patterns: ["printf seed"],
          metadata: {},
          always: ["printf *"],
          ruleset: [{ permission: "bash", pattern: "*", action: "ask" }],
        }).pipe(Effect.forkScoped)

        yield* waitForPending(1)
        yield* reply({ requestID: PermissionV1.ID.make("permission_hard_deny_seed"), reply: "always" })
        yield* Fiber.join(asking)

        const exit = yield* ask({
          sessionID: SessionID.make("session_test"),
          permission: "bash",
          patterns: ["printf bypass > ask-saved-bypass.txt"],
          metadata: {},
          always: [],
          ruleset: [{ permission: "bash", pattern: "*", action: "ask" }],
          hardRuleset: [
            { permission: "bash", pattern: "*", action: "deny" },
            { permission: "bash", pattern: "printf *", action: "allow" },
            { permission: "bash", pattern: "*>*", action: "deny" },
            { permission: "bash", pattern: "* > *", action: "deny" },
          ],
        }).pipe(Effect.exit)
        expectFailure(exit, Permission.DeniedError)
      }),
    ),
  )

  it.live("saved always approval still works when hard ruleset does not deny", () =>
    withDir({ git: true }, () =>
      Effect.gen(function* () {
        const asking = yield* ask({
          id: PermissionV1.ID.make("permission_hard_ask_seed"),
          sessionID: SessionID.make("session_test"),
          permission: "bash",
          patterns: ["gh issue list"],
          metadata: {},
          always: ["gh *"],
          ruleset: [{ permission: "bash", pattern: "*", action: "ask" }],
        }).pipe(Effect.forkScoped)

        yield* waitForPending(1)
        yield* reply({ requestID: PermissionV1.ID.make("permission_hard_ask_seed"), reply: "always" })
        yield* Fiber.join(asking)

        const result = yield* ask({
          sessionID: SessionID.make("session_test"),
          permission: "bash",
          patterns: ["gh pr list"],
          metadata: {},
          always: [],
          ruleset: [{ permission: "bash", pattern: "*", action: "ask" }],
          hardRuleset: [
            { permission: "bash", pattern: "*", action: "deny" },
            { permission: "bash", pattern: "gh *", action: "ask" },
          ],
        })
        expect(result.manual).toBe(false)
      }),
    ),
  )

  it.live("explicit external directory allows are not shadowed by ask plan broad denies", () =>
    withDir({ git: true }, (dir) =>
      Effect.gen(function* () {
        const root = path.resolve(path.dirname(dir), "legacy")
        const glob = path.join(root, "*")
        const ruleset: Permission.Ruleset = [
          { permission: "external_directory", pattern: "*", action: "ask" },
          { permission: "external_directory", pattern: glob, action: "allow" },
          { permission: "*", pattern: "*", action: "deny" },
        ]

        const result = yield* ask({
          sessionID: SessionID.make("session_test"),
          permission: "external_directory",
          patterns: [glob],
          metadata: { filepath: path.join(root, "main.ts"), parentDir: root },
          always: [glob],
          ruleset,
          hardRuleset: ruleset,
        })
        expect(result.manual).toBe(false)
      }),
    ),
  )

  it.live("saved external directory approvals survive ask plan hard rules", () =>
    withDir({ git: true }, (dir) =>
      Effect.gen(function* () {
        const root = path.resolve(path.dirname(dir), "legacy")
        const glob = path.join(root, "*")
        const asking = yield* ask({
          id: PermissionV1.ID.make("permission_external_seed"),
          sessionID: SessionID.make("session_test"),
          permission: "external_directory",
          patterns: [glob],
          metadata: { filepath: path.join(root, "main.ts"), parentDir: root },
          always: [glob],
          ruleset: [{ permission: "external_directory", pattern: "*", action: "ask" }],
        }).pipe(Effect.forkScoped)

        yield* waitForPending(1)
        yield* reply({ requestID: PermissionV1.ID.make("permission_external_seed"), reply: "always" })
        yield* Fiber.join(asking)

        const result = yield* ask({
          sessionID: SessionID.make("session_test"),
          permission: "external_directory",
          patterns: [glob],
          metadata: { filepath: path.join(root, "main.ts"), parentDir: root },
          always: [glob],
          ruleset: [
            { permission: "external_directory", pattern: "*", action: "ask" },
            { permission: "*", pattern: "*", action: "deny" },
          ],
          hardRuleset: [{ permission: "*", pattern: "*", action: "deny" }],
        })
        expect(result.manual).toBe(false)
      }),
    ),
  )

  it.live("explicit external directory denies still win over ask plan exceptions", () =>
    withDir({ git: true }, (dir) =>
      Effect.gen(function* () {
        const root = path.resolve(path.dirname(dir), "legacy")
        const glob = path.join(root, "*")
        const exit = yield* ask({
          sessionID: SessionID.make("session_test"),
          permission: "external_directory",
          patterns: [glob],
          metadata: { filepath: path.join(root, "main.ts"), parentDir: root },
          always: [glob],
          ruleset: [
            { permission: "external_directory", pattern: glob, action: "allow" },
            { permission: "external_directory", pattern: glob, action: "deny" },
            { permission: "*", pattern: "*", action: "deny" },
          ],
          hardRuleset: [
            { permission: "*", pattern: "*", action: "deny" },
            { permission: "external_directory", pattern: glob, action: "deny" },
          ],
        }).pipe(Effect.exit)
        expectFailure(exit, Permission.DeniedError)
      }),
    ),
  )

  it.live("accepts hierarchy patterns from metadata.rules", () =>
    withDir({ git: true }, () =>
      Effect.gen(function* () {
        const asking = yield* ask({
          id: PermissionV1.ID.make("permission_4"),
          sessionID: SessionID.make("session_test"),
          permission: "bash",
          patterns: ["npm install lodash"],
          metadata: { rules: ["npm *", "npm install *", "npm install lodash"] },
          always: ["npm install *"],
          ruleset: [],
        }).pipe(Effect.forkScoped)

        yield* waitForPending(1)
        // Approve the broadest hierarchy level
        yield* saveAlwaysRules({
          requestID: PermissionV1.ID.make("permission_4"),
          approvedAlways: ["npm *"],
        })
        yield* reply({ requestID: PermissionV1.ID.make("permission_4"), reply: "once" })
        yield* Fiber.join(asking)

        // "npm *" wildcard should auto-allow any npm command
        const result = yield* ask({
          sessionID: SessionID.make("session_test"),
          permission: "bash",
          patterns: ["npm test"],
          metadata: {},
          always: [],
          ruleset: [],
        })
        expect(result.manual).toBe(false)
      }),
    ),
  )

  it.live("mixed allow/deny preserves metadata.rules order", () =>
    withDir({ git: true }, () =>
      Effect.gen(function* () {
        const asking = yield* ask({
          id: PermissionV1.ID.make("permission_5"),
          sessionID: SessionID.make("session_test"),
          permission: "bash",
          patterns: ["npm install lodash"],
          metadata: { rules: ["npm *", "npm install *"] },
          always: ["npm install *"],
          ruleset: [],
        }).pipe(Effect.forkScoped)

        yield* waitForPending(1)
        // Deny broad, allow specific — specific should win
        yield* saveAlwaysRules({
          requestID: PermissionV1.ID.make("permission_5"),
          approvedAlways: ["npm install *"],
          deniedAlways: ["npm *"],
        })
        yield* reply({ requestID: PermissionV1.ID.make("permission_5"), reply: "once" })
        yield* Fiber.join(asking)

        // "npm install foo" matches both rules; "npm install *" (allow) comes
        // after "npm *" (deny) in metadata.rules order, so allow wins
        const result = yield* ask({
          sessionID: SessionID.make("session_test"),
          permission: "bash",
          patterns: ["npm install foo"],
          metadata: {},
          always: [],
          ruleset: [],
        })
        expect(result.manual).toBe(false)
      }),
    ),
  )

  it.live("deny broad + allow specific: specific allow wins", () =>
    withDir({ git: true }, () =>
      Effect.gen(function* () {
        const asking = yield* ask({
          id: PermissionV1.ID.make("permission_6"),
          sessionID: SessionID.make("session_test"),
          permission: "bash",
          patterns: ["git log --oneline"],
          metadata: { rules: ["git *", "git log *"] },
          always: ["git log *"],
          ruleset: [],
        }).pipe(Effect.forkScoped)

        yield* waitForPending(1)
        yield* saveAlwaysRules({
          requestID: PermissionV1.ID.make("permission_6"),
          approvedAlways: ["git log *"],
          deniedAlways: ["git *"],
        })
        yield* reply({ requestID: PermissionV1.ID.make("permission_6"), reply: "once" })
        yield* Fiber.join(asking)

        // "git log --oneline" should be allowed (specific allow after broad deny)
        const allowed = yield* ask({
          sessionID: SessionID.make("session_test"),
          permission: "bash",
          patterns: ["git log --oneline"],
          metadata: {},
          always: [],
          ruleset: [],
        })
        expect(allowed.manual).toBe(false)

        // "git status" should be denied (only matches broad deny)
        const exit = yield* ask({
          sessionID: SessionID.make("session_test"),
          permission: "bash",
          patterns: ["git status"],
          metadata: {},
          always: [],
          ruleset: [],
        }).pipe(Effect.exit)
        expectFailure(exit, Permission.DeniedError)
      }),
    ),
  )

  it.live("rules not in metadata.rules are silently ignored", () =>
    withDir({ git: true }, () =>
      Effect.gen(function* () {
        const asking = yield* ask({
          id: PermissionV1.ID.make("permission_7"),
          sessionID: SessionID.make("session_test"),
          permission: "bash",
          patterns: ["npm install"],
          metadata: { rules: ["npm *"] },
          always: ["npm *"],
          ruleset: [],
        }).pipe(Effect.forkScoped)

        yield* waitForPending(1)
        // "curl" is not in metadata.rules — should be silently ignored
        yield* saveAlwaysRules({
          requestID: PermissionV1.ID.make("permission_7"),
          approvedAlways: ["npm *", "curl *"],
        })
        yield* reply({ requestID: PermissionV1.ID.make("permission_7"), reply: "once" })
        yield* Fiber.join(asking)

        // curl should still require permission (not auto-allowed)
        const curlFiber = yield* ask({
          id: PermissionV1.ID.make("permission_curl2"),
          sessionID: SessionID.make("session_test"),
          permission: "bash",
          patterns: ["curl http://example.com"],
          metadata: {},
          always: [],
          ruleset: [],
        }).pipe(Effect.forkScoped)

        yield* waitForPending(1)
        yield* reply({ requestID: PermissionV1.ID.make("permission_curl2"), reply: "reject" })
        expectFailure(yield* Fiber.await(curlFiber), Permission.RejectedError)
      }),
    ),
  )

  it.live("auto-resolves pending permission from sibling session", () =>
    withDir({ git: true }, () =>
      Effect.gen(function* () {
        const fiberA = yield* ask({
          id: PermissionV1.ID.make("permission_a"),
          sessionID: SessionID.make("session_a"),
          permission: "bash",
          patterns: ["npm install"],
          metadata: { rules: ["npm *"] },
          always: ["npm *"],
          ruleset: [],
        }).pipe(Effect.forkScoped)

        const fiberB = yield* ask({
          id: PermissionV1.ID.make("permission_b"),
          sessionID: SessionID.make("session_b"),
          permission: "bash",
          patterns: ["npm test"],
          metadata: {},
          always: [],
          ruleset: [],
        }).pipe(Effect.forkScoped)

        yield* waitForPending(2)
        // User approves "npm *" on subagent A's permission
        yield* saveAlwaysRules({
          requestID: PermissionV1.ID.make("permission_a"),
          approvedAlways: ["npm *"],
        })

        // Subagent B should auto-resolve because "npm test" matches "npm *"
        yield* reply({ requestID: PermissionV1.ID.make("permission_a"), reply: "once" })
        yield* Fiber.join(fiberA)
        yield* Fiber.join(fiberB)
      }),
    ),
  )

  it.live("auto-resolves multiple pending permissions from different sessions", () =>
    withDir({ git: true }, () =>
      Effect.gen(function* () {
        const fiberA = yield* ask({
          id: PermissionV1.ID.make("permission_a2"),
          sessionID: SessionID.make("session_a"),
          permission: "bash",
          patterns: ["npm install lodash"],
          metadata: { rules: ["npm *", "npm install *"] },
          always: ["npm *"],
          ruleset: [],
        }).pipe(Effect.forkScoped)

        const fiberB = yield* ask({
          id: PermissionV1.ID.make("permission_b2"),
          sessionID: SessionID.make("session_b"),
          permission: "bash",
          patterns: ["npm run build"],
          metadata: {},
          always: [],
          ruleset: [],
        }).pipe(Effect.forkScoped)

        const fiberC = yield* ask({
          id: PermissionV1.ID.make("permission_c2"),
          sessionID: SessionID.make("session_c"),
          permission: "bash",
          patterns: ["npm test"],
          metadata: {},
          always: [],
          ruleset: [],
        }).pipe(Effect.forkScoped)

        yield* waitForPending(3)
        // Approve "npm *" on session A — should auto-resolve B and C
        yield* saveAlwaysRules({
          requestID: PermissionV1.ID.make("permission_a2"),
          approvedAlways: ["npm *"],
        })
        yield* reply({ requestID: PermissionV1.ID.make("permission_a2"), reply: "once" })

        yield* Fiber.join(fiberA)
        yield* Fiber.join(fiberB)
        yield* Fiber.join(fiberC)
      }),
    ),
  )

  it.live("does not auto-resolve pending permission with non-matching pattern", () =>
    withDir({ git: true }, () =>
      Effect.gen(function* () {
        const fiberA = yield* ask({
          id: PermissionV1.ID.make("permission_a3"),
          sessionID: SessionID.make("session_a"),
          permission: "bash",
          patterns: ["npm install"],
          metadata: { rules: ["npm *"] },
          always: ["npm *"],
          ruleset: [],
        }).pipe(Effect.forkScoped)

        const fiberB = yield* ask({
          id: PermissionV1.ID.make("permission_b3"),
          sessionID: SessionID.make("session_b"),
          permission: "bash",
          patterns: ["curl http://example.com"],
          metadata: {},
          always: [],
          ruleset: [],
        }).pipe(Effect.forkScoped)

        yield* waitForPending(2)
        // Approve "npm *" — should NOT resolve B (curl doesn't match npm *)
        yield* saveAlwaysRules({
          requestID: PermissionV1.ID.make("permission_a3"),
          approvedAlways: ["npm *"],
        })
        yield* reply({ requestID: PermissionV1.ID.make("permission_a3"), reply: "once" })
        yield* Fiber.join(fiberA)

        // B should still be pending — reject it to clean up
        yield* reply({ requestID: PermissionV1.ID.make("permission_b3"), reply: "reject" })
        expectFailure(yield* Fiber.await(fiberB), Permission.RejectedError)
      }),
    ),
  )

  it.live("does not auto-resolve the request being replied to", () =>
    withDir({ git: true }, () =>
      Effect.gen(function* () {
        const fiberA = yield* ask({
          id: PermissionV1.ID.make("permission_a4"),
          sessionID: SessionID.make("session_a"),
          permission: "bash",
          patterns: ["npm install"],
          metadata: { rules: ["npm *"] },
          always: ["npm *"],
          ruleset: [],
        }).pipe(Effect.forkScoped)

        yield* waitForPending(1)
        // Save rules but don't reply yet — the request itself should not be auto-resolved
        yield* saveAlwaysRules({
          requestID: PermissionV1.ID.make("permission_a4"),
          approvedAlways: ["npm *"],
        })

        // The original request should still be pending (needs explicit reply)
        const pending = yield* list()
        expect(pending.some((p) => String(p.id) === "permission_a4")).toBe(true)

        yield* reply({ requestID: PermissionV1.ID.make("permission_a4"), reply: "once" })
        yield* Fiber.join(fiberA)
      }),
    ),
  )

  it.live("saveAlwaysRules then reply(always) does not duplicate saved rules", () =>
    withDir({ git: true }, () =>
      Effect.gen(function* () {
        const fiber = yield* ask({
          id: PermissionV1.ID.make("permission_saved_always"),
          sessionID: SessionID.make("session_saved_always"),
          permission: "bash",
          patterns: ["kilo-permission-8353 test"],
          metadata: { rules: ["kilo-permission-8353 *", "kilo-permission-8353 test"] },
          always: ["kilo-permission-8353 *", "kilo-permission-8353 test"],
          ruleset: [],
        }).pipe(Effect.forkScoped)

        yield* waitForPending(1)
        yield* saveAlwaysRules({
          requestID: PermissionV1.ID.make("permission_saved_always"),
          approvedAlways: ["kilo-permission-8353 test"],
        })
        yield* reply({ requestID: PermissionV1.ID.make("permission_saved_always"), reply: "always" })
        yield* Fiber.join(fiber)

        const config = yield* Config.Service
        const cfg = yield* config.get()
        expect(cfg.permission?.bash).toMatchObject({ "kilo-permission-8353 test": "allow" })
        expect(cfg.permission?.bash).not.toMatchObject({ "kilo-permission-8353 *": "allow" })

        const broad = yield* ask({
          id: PermissionV1.ID.make("permission_saved_always_broad"),
          sessionID: SessionID.make("session_saved_always"),
          permission: "bash",
          patterns: ["kilo-permission-8353 install"],
          metadata: {},
          always: [],
          ruleset: [],
        }).pipe(Effect.forkScoped)

        yield* waitForPending(1)
        yield* reply({ requestID: PermissionV1.ID.make("permission_saved_always_broad"), reply: "reject" })
        expectFailure(yield* Fiber.await(broad), Permission.RejectedError)
      }),
    ),
  )

  it.live("auto-rejects pending permission from sibling session when denied", () =>
    withDir({ git: true }, () =>
      Effect.gen(function* () {
        const fiberA = yield* ask({
          id: PermissionV1.ID.make("permission_a5"),
          sessionID: SessionID.make("session_a"),
          permission: "bash",
          patterns: ["git log --oneline -5"],
          metadata: { rules: ["git *", "git log *"] },
          always: ["git log *"],
          ruleset: [],
        }).pipe(Effect.forkScoped)

        const fiberB = yield* ask({
          id: PermissionV1.ID.make("permission_b5"),
          sessionID: SessionID.make("session_b"),
          permission: "bash",
          patterns: ["git log --oneline -10"],
          metadata: {},
          always: [],
          ruleset: [],
        }).pipe(Effect.forkScoped)

        yield* waitForPending(2)
        // User denies "git log *" on subagent A
        yield* saveAlwaysRules({
          requestID: PermissionV1.ID.make("permission_a5"),
          deniedAlways: ["git log *"],
        })

        // Subagent B should auto-reject because "git log --oneline -10" matches denied "git log *"
        yield* reply({ requestID: PermissionV1.ID.make("permission_a5"), reply: "once" })
        yield* Fiber.join(fiberA)
        expectFailure(yield* Fiber.await(fiberB), Permission.RejectedError)
      }),
    ),
  )

  it.live("a cleared rule asks again in the same process", () =>
    withDir({ git: true }, () =>
      Effect.gen(function* () {
        const saved = yield* ask({
          id: PermissionV1.ID.make("permission_remove_seed"),
          sessionID: SessionID.make("session_test"),
          permission: "bash",
          patterns: ["npm install"],
          metadata: { rules: ["npm *", "npm install"] },
          always: ["npm install *"],
          ruleset: [],
        }).pipe(Effect.forkScoped)
        yield* waitForPending(1)
        yield* saveAlwaysRules({
          requestID: PermissionV1.ID.make("permission_remove_seed"),
          approvedAlways: ["npm install"],
        })
        yield* reply({ requestID: PermissionV1.ID.make("permission_remove_seed"), reply: "once" })
        yield* Fiber.join(saved)

        const auto = yield* ask({
          sessionID: SessionID.make("session_test"),
          permission: "bash",
          patterns: ["npm install"],
          metadata: {},
          always: [],
          ruleset: [],
        })
        expect(auto.manual).toBe(false)

        // A later prompt for another command of the same tool shows the saved rule.
        // Clearing it there applies to the running process at once.
        const cleared = yield* ask({
          id: PermissionV1.ID.make("permission_remove_offer"),
          sessionID: SessionID.make("session_test"),
          permission: "bash",
          patterns: ["npm test"],
          metadata: { rules: ["npm *", "npm install", "npm test"] },
          always: ["npm install *"],
          ruleset: [],
        }).pipe(Effect.forkScoped)
        yield* waitForPending(1)
        yield* saveAlwaysRules({
          requestID: PermissionV1.ID.make("permission_remove_offer"),
          removedAlways: ["npm install"],
        })
        yield* reply({ requestID: PermissionV1.ID.make("permission_remove_offer"), reply: "once" })
        yield* Fiber.join(cleared)

        const next = yield* ask({
          id: PermissionV1.ID.make("permission_remove_after"),
          sessionID: SessionID.make("session_test"),
          permission: "bash",
          patterns: ["npm install"],
          metadata: {},
          always: [],
          ruleset: [],
        }).pipe(Effect.forkScoped)
        const items = yield* waitForPending(1)
        expect(items.some((p) => String(p.id) === "permission_remove_after")).toBe(true)
        yield* reply({ requestID: PermissionV1.ID.make("permission_remove_after"), reply: "once" })
        yield* Fiber.join(next)
      }),
    ),
  )

  it.live("clearing one pattern edits only that entry in the config", () =>
    withDir({ git: true }, () =>
      Effect.gen(function* () {
        const asking = yield* ask({
          id: PermissionV1.ID.make("permission_remove_partial"),
          sessionID: SessionID.make("session_test"),
          permission: "bash",
          patterns: ["npm install"],
          metadata: { rules: ["npm *", "npm install"] },
          always: ["npm install *"],
          ruleset: [],
        }).pipe(Effect.forkScoped)
        yield* waitForPending(1)
        yield* saveAlwaysRules({
          requestID: PermissionV1.ID.make("permission_remove_partial"),
          approvedAlways: ["npm *", "npm install"],
        })
        yield* saveAlwaysRules({
          requestID: PermissionV1.ID.make("permission_remove_partial"),
          removedAlways: ["npm install"],
        })
        yield* reply({ requestID: PermissionV1.ID.make("permission_remove_partial"), reply: "once" })
        yield* Fiber.join(asking)

        const config = yield* Config.Service
        const cfg = yield* config.get()
        expect(cfg.permission?.bash).toMatchObject({ "npm *": "allow" })
        expect(cfg.permission?.bash).not.toMatchObject({ "npm install": "allow" })
      }),
    ),
  )

  it.live("a clearance only reaches patterns the request carries", () =>
    withDir({ git: true }, () =>
      Effect.gen(function* () {
        const owner = yield* ask({
          id: PermissionV1.ID.make("permission_remove_owner"),
          sessionID: SessionID.make("session_test"),
          permission: "bash",
          patterns: ["npm install"],
          metadata: { rules: ["npm *"] },
          always: ["npm *"],
          ruleset: [],
        }).pipe(Effect.forkScoped)
        yield* waitForPending(1)
        yield* saveAlwaysRules({
          requestID: PermissionV1.ID.make("permission_remove_owner"),
          approvedAlways: ["npm *"],
        })
        yield* reply({ requestID: PermissionV1.ID.make("permission_remove_owner"), reply: "once" })
        yield* Fiber.join(owner)

        // A different prompt for the same tool, whose own rule list does not carry
        // "npm *", asks to clear it. The saved rule for the other pattern stays.
        const other = yield* ask({
          id: PermissionV1.ID.make("permission_remove_foreign"),
          sessionID: SessionID.make("session_test"),
          permission: "bash",
          patterns: ["git status"],
          metadata: { rules: ["git *"] },
          always: ["git *"],
          ruleset: [],
        }).pipe(Effect.forkScoped)
        yield* waitForPending(1)
        yield* saveAlwaysRules({
          requestID: PermissionV1.ID.make("permission_remove_foreign"),
          removedAlways: ["npm *"],
        })
        yield* reply({ requestID: PermissionV1.ID.make("permission_remove_foreign"), reply: "once" })
        yield* Fiber.join(other)

        const cfg = yield* Config.Service
        expect((yield* cfg.get()).permission?.bash).toMatchObject({ "npm *": "allow" })
      }),
    ),
  )

  it.live("clearing a tool-wide rule removes its scalar config entry", () =>
    withDir({ git: true }, () =>
      Effect.gen(function* () {
        const seed = yield* ask({
          id: PermissionV1.ID.make("permission_remove_wild_seed"),
          sessionID: SessionID.make("session_test"),
          permission: "webfetch",
          patterns: ["https://example.com/a"],
          metadata: {},
          always: ["*"],
          ruleset: [],
        }).pipe(Effect.forkScoped)
        yield* waitForPending(1)
        yield* saveAlwaysRules({
          requestID: PermissionV1.ID.make("permission_remove_wild_seed"),
          approvedAlways: ["*"],
        })
        yield* reply({ requestID: PermissionV1.ID.make("permission_remove_wild_seed"), reply: "once" })
        yield* Fiber.join(seed)

        const cfg = yield* Config.Service
        expect((yield* cfg.get()).permission?.webfetch).toBe("allow")

        // A sensitive request prompts even while the tool is allowed, which is the
        // only way the dock can show a saved tool-wide rule for this permission.
        const offer = yield* ask({
          id: PermissionV1.ID.make("permission_remove_wild_offer"),
          sessionID: SessionID.make("session_test"),
          permission: "webfetch",
          patterns: ["https://example.com/b"],
          metadata: { sandboxEscalation: true },
          always: ["*"],
          ruleset: [],
        }).pipe(Effect.forkScoped)
        yield* waitForPending(1)
        yield* saveAlwaysRules({
          requestID: PermissionV1.ID.make("permission_remove_wild_offer"),
          removedAlways: ["*"],
        })
        yield* reply({
          requestID: PermissionV1.ID.make("permission_remove_wild_offer"),
          reply: "once",
          interactive: true,
        })
        yield* Fiber.join(offer)

        expect((yield* cfg.get()).permission?.webfetch).toBeUndefined()

        // The cleared entry also stops deciding requests in this process.
        const after = yield* ask({
          id: PermissionV1.ID.make("permission_remove_wild_after"),
          sessionID: SessionID.make("session_test"),
          permission: "webfetch",
          patterns: ["https://example.com/c"],
          metadata: {},
          always: [],
          ruleset: [],
        }).pipe(Effect.forkScoped)
        const items = yield* waitForPending(1)
        expect(items.some((p) => String(p.id) === "permission_remove_wild_after")).toBe(true)
        yield* reply({ requestID: PermissionV1.ID.make("permission_remove_wild_after"), reply: "reject" })
        yield* Fiber.await(after)
      }),
    ),
  )

  it.live("removing a named pattern from a scalar entry keeps the entry and writes no sentinel", () =>
    withDir({ git: true }, () =>
      Effect.gen(function* () {
        // A settings save can persist a permission as a bare scalar, which is the
        // tool-wide default. The prompt then offers a named pattern the scalar does not
        // list, and clearing that pattern must leave the saved default in place without
        // a leftover key.
        const dir = Global.Path.config
        yield* Effect.promise(() =>
          fs.writeFile(path.join(dir, "kilo.jsonc"), JSON.stringify({ permission: { read: "allow" } }, null, 2)),
        )
        const cfg = yield* Config.Service
        yield* cfg.invalidate()
        expect((yield* cfg.get()).permission?.read).toBe("allow")

        const asking = yield* ask({
          id: PermissionV1.ID.make("permission_scalar_remove"),
          sessionID: SessionID.make("session_test"),
          permission: "read",
          patterns: ["/tmp/b.txt"],
          metadata: { rules: ["/tmp/b.txt"] },
          always: [],
          ruleset: [],
        }).pipe(Effect.forkScoped)
        yield* waitForPending(1)
        yield* saveAlwaysRules({
          requestID: PermissionV1.ID.make("permission_scalar_remove"),
          removedAlways: ["/tmp/b.txt"],
        })
        yield* reply({ requestID: PermissionV1.ID.make("permission_scalar_remove"), reply: "once" })
        yield* Fiber.join(asking)

        // The saved default stays, and the file holds no literal sentinel.
        const text = yield* Effect.promise(() => fs.readFile(path.join(dir, "kilo.jsonc"), "utf8"))
        expect(text).not.toContain("null")
        expect(text).not.toContain("/tmp/b.txt")
        yield* cfg.invalidate()
        expect((yield* cfg.get()).permission?.read).toEqual({ "*": "allow" })
      }),
    ),
  )

  it.live("a rule the config cannot express leaves the saved entry alone", () =>
    withDir({ git: true }, () =>
      Effect.gen(function* () {
        // Seed the tool-wide action, then approve a concrete pattern this format
        // cannot store. The concrete approval must not disturb the saved entry.
        const seed = yield* ask({
          id: PermissionV1.ID.make("permission_unexpressible_seed"),
          sessionID: SessionID.make("session_test"),
          permission: "webfetch",
          patterns: ["https://example.com/a"],
          metadata: { sandboxEscalation: true },
          always: ["*"],
          ruleset: [],
        }).pipe(Effect.forkScoped)
        yield* waitForPending(1)
        yield* saveAlwaysRules({
          requestID: PermissionV1.ID.make("permission_unexpressible_seed"),
          approvedAlways: ["*"],
        })
        yield* reply({
          requestID: PermissionV1.ID.make("permission_unexpressible_seed"),
          reply: "once",
          interactive: true,
        })
        yield* Fiber.join(seed)

        const cfg = yield* Config.Service
        expect((yield* cfg.get()).permission?.webfetch).toBe("allow")

        const asking = yield* ask({
          id: PermissionV1.ID.make("permission_unexpressible"),
          sessionID: SessionID.make("session_test"),
          permission: "webfetch",
          patterns: ["https://example.com/b"],
          metadata: { sandboxEscalation: true },
          always: ["https://example.com/b"],
          ruleset: [],
        }).pipe(Effect.forkScoped)
        yield* waitForPending(1)
        yield* saveAlwaysRules({
          requestID: PermissionV1.ID.make("permission_unexpressible"),
          approvedAlways: ["https://example.com/b"],
        })
        yield* reply({ requestID: PermissionV1.ID.make("permission_unexpressible"), reply: "once", interactive: true })
        yield* Fiber.join(asking)

        expect((yield* cfg.get()).permission?.webfetch).toBe("allow")
      }),
    ),
  )

  it.live("multi-pattern: auto-resolves when new rule covers blocking pattern and ruleset covers the rest", () =>
    withDir({ git: true }, () =>
      Effect.gen(function* () {
        // Subagent B has "git status && npm install" — two patterns.
        // Its ruleset already allows "npm install" but "git status" is "ask".
        const fiberB = yield* ask({
          id: PermissionV1.ID.make("permission_multi_b"),
          sessionID: SessionID.make("session_b"),
          permission: "bash",
          patterns: ["git status", "npm install"],
          metadata: {},
          always: [],
          ruleset: [
            { permission: "bash", pattern: "*", action: "ask" },
            { permission: "bash", pattern: "npm install", action: "allow" },
          ],
        }).pipe(Effect.forkScoped)

        // Subagent A gets "git status" approved
        const fiberA = yield* ask({
          id: PermissionV1.ID.make("permission_multi_a"),
          sessionID: SessionID.make("session_a"),
          permission: "bash",
          patterns: ["git status"],
          metadata: { rules: ["git *"] },
          always: ["git *"],
          ruleset: [{ permission: "bash", pattern: "*", action: "ask" }],
        }).pipe(Effect.forkScoped)

        yield* waitForPending(2)
        // User approves "git *" on subagent A
        yield* saveAlwaysRules({
          requestID: PermissionV1.ID.make("permission_multi_a"),
          approvedAlways: ["git *"],
        })
        yield* reply({ requestID: PermissionV1.ID.make("permission_multi_a"), reply: "once" })

        // B should auto-resolve: "git status" covered by new rule, "npm install" covered by original ruleset
        yield* Fiber.join(fiberA)
        yield* Fiber.join(fiberB)
      }),
    ),
  )

  it.live("multi-pattern: stays pending when new rule covers one pattern but ruleset doesn't cover the other", () =>
    withDir({ git: true }, () =>
      Effect.gen(function* () {
        // Subagent B has "git status && curl http://evil.com" — two patterns.
        // Neither is allowed by the ruleset.
        const fiberB = yield* ask({
          id: PermissionV1.ID.make("permission_multi_b2"),
          sessionID: SessionID.make("session_b"),
          permission: "bash",
          patterns: ["git status", "curl http://evil.com"],
          metadata: {},
          always: [],
          ruleset: [{ permission: "bash", pattern: "*", action: "ask" }],
        }).pipe(Effect.forkScoped)

        const fiberA = yield* ask({
          id: PermissionV1.ID.make("permission_multi_a2"),
          sessionID: SessionID.make("session_a"),
          permission: "bash",
          patterns: ["git status"],
          metadata: { rules: ["git *"] },
          always: ["git *"],
          ruleset: [{ permission: "bash", pattern: "*", action: "ask" }],
        }).pipe(Effect.forkScoped)

        yield* waitForPending(2)
        // User approves "git *" — covers "git status" but NOT "curl"
        yield* saveAlwaysRules({
          requestID: PermissionV1.ID.make("permission_multi_a2"),
          approvedAlways: ["git *"],
        })
        yield* reply({ requestID: PermissionV1.ID.make("permission_multi_a2"), reply: "once" })
        yield* Fiber.join(fiberA)

        // B should still be pending (curl not covered)
        const pending = yield* list()
        expect(pending.some((p) => String(p.id) === "permission_multi_b2")).toBe(true)

        yield* reply({ requestID: PermissionV1.ID.make("permission_multi_b2"), reply: "reject" })
        expectFailure(yield* Fiber.await(fiberB), Permission.RejectedError)
      }),
    ),
  )
})
