import { KiloPermissionPolicy } from "@kilocode/gateway-core"
import { Agent } from "@opencode/core/agent"
import { Database } from "@opencode/core/database/database"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { Environment } from "@opencode/core/environment/index"
import { Location } from "@opencode/core/location"
import { Permission } from "@opencode/core/permission"
import { PluginHooks } from "@opencode/core/plugin/hooks"
import { ProjectTable } from "@opencode/core/project/sql"
import { SessionTable } from "@opencode/core/session/sql"
import { RelativePath } from "@opencode/schema/schema"
import { SessionID } from "@opencode/schema/session-id"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Context, Deferred, Effect, Fiber } from "effect"
import { TestClock } from "effect/testing"
import { writeFile } from "node:fs/promises"
import path from "node:path"
import { expect } from "bun:test"
import { tempLocationLayer } from "../../core/test/fixture/location"
import { testEffect } from "../../core/test/lib/effect"
import { KiloGatewayAccounts } from "../src/gateway/accounts"
import { evaluate, flagsOf } from "../src/gateway/organization-policy"
import { buildChangeGraph } from "../src/review/graph"
import { findExternalCallers } from "../src/review/graph-callers"
import { resolveCallerDiscoveryAccess } from "../src/review/permissions"

const it = testEffect(
  AppNodeBuilder.build(LayerNode.group([Permission.node, Agent.node, Database.node, PluginHooks.node, Location.node]), [
    Location.node.replace(tempLocationLayer),
  ]),
)
const sessionID = SessionID.make("ses_review_caller_permissions")

it.live("caller discovery honors live managed deny and ask decisions without creating permission requests", () =>
  Effect.gen(function* () {
    const location = yield* Location.Service
    const agents = yield* Agent.Service
    const database = yield* Database.Service
    const hooks = yield* PluginHooks.Service
    const permission = yield* Permission.Service
    const directory = location.directory
    const agentID = Agent.ID.make("test")
    yield* database.db
      .insert(ProjectTable)
      .values({
        id: location.project.id,
        worktree: directory,
        sandboxes: [],
      })
      .onConflictDoNothing()
      .run()
    yield* database.db
      .insert(SessionTable)
      .values({
        id: sessionID,
        project_id: location.project.id,
        slug: "test",
        directory,
        title: "test",
        version: "test",
        agent: agentID,
        permission: [{ action: "read", resource: "local-ask.ts", effect: "ask" }],
      })
      .run()
    yield* agents.transform((editor) =>
      editor.update(agentID, (agent) => {
        agent.permissions = [{ action: "*", resource: "*", effect: "allow" }]
      }),
    )

    const organizationID = crypto.randomUUID()
    const policy = KiloPermissionPolicy.parse({
      schema_version: 1,
      organization_id: organizationID,
      revision: 1,
      max_age_seconds: 300,
      managed: true,
      policy: {
        agent_permissions: {
          layers: [
            {
              schema_version: 1,
              tools: {
                read: {
                  rules: [
                    { pattern: "org-denied.ts", action: "deny" },
                    { pattern: "org-ask.ts", action: "ask" },
                  ],
                },
              },
            },
          ],
        },
      },
    })
    if (!policy) throw new Error("Expected the organization policy fixture to parse")
    const checkedReads: string[] = []
    let blockGrep = false
    yield* hooks.register("permission", "evaluate", (event) =>
      Effect.sync(() => {
        expect(event.sessionID).toBe(sessionID)
        expect(event.unattended).toEqual([])
        if (event.action === "read") checkedReads.push(event.resources[0]!)
        if (event.action === "grep" && blockGrep) event.effect = "ask"
        evaluate(
          {
            state: "active",
            organizationID,
            accountVersion: "fixture",
            policy,
            flags: flagsOf(policy),
            unrestricted: true,
          },
          event,
        )
      }),
    )

    const files = ["open.ts", "local-ask.ts", "org-ask.ts", "org-denied.ts", "sensitive.ENV.ts"]
    yield* Effect.promise(() =>
      Promise.all(
        files.map((file) =>
          writeFile(
            path.join(directory, file),
            'import { adjustScore } from "./score"\nexport const value = adjustScore(1)\n',
          ),
        ),
      ),
    )
    const patches = [
      {
        file: "score.ts",
        status: "deleted" as const,
        additions: 0,
        deletions: 1,
        patch:
          "--- a/score.ts\n+++ /dev/null\n@@ -1 +0,0 @@\n-export function adjustScore(x: number) { return x + 1 }\n",
      },
    ]
    const access = yield* resolveCallerDiscoveryAccess({ location }, sessionID, directory)
    const build = buildChangeGraph({ patches, directory, access }).pipe(
      Effect.provideService(Permission.Unattended, [{ action: "*", resource: "*", effect: "allow" }]),
    )
    const graph = yield* build
    expect([...new Set(Object.values(graph.externalCallers).map((caller) => caller.file))]).toEqual(["open.ts"])
    expect(checkedReads.sort()).toEqual(files.filter((file) => !file.includes("ENV")).sort())

    blockGrep = true
    checkedReads.length = 0
    expect((yield* build).externalCallers).toEqual({})
    expect(checkedReads).toEqual([])
    expect(yield* permission.list()).toEqual([])

    blockGrep = false
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        KiloGatewayAccounts.register(directory, {
          managed: true,
          read: () => Effect.succeed(undefined),
          mint: () => Effect.succeed(undefined),
        }),
      ),
      (unregister) => Effect.sync(unregister),
    )
    expect(yield* access.canSearch("adjustScore")).toBe(false)
  }),
)

it.live("caller discovery skips enumeration when policy or the local filesystem boundary is unknown", () =>
  Effect.gen(function* () {
    const location = yield* Location.Service
    const resolve = resolveCallerDiscoveryAccess({ location }, sessionID, location.directory)
    const missing = yield* resolve.pipe(Effect.updateContext<never, never>(() => Context.empty()))
    const nonlocal = yield* resolve.pipe(
      Effect.provideService(Environment.CurrentWorkingDirectory, {
        absolute: location.directory,
        environment: Environment.bare(),
      }),
    )
    for (const access of [undefined, missing, nonlocal]) {
      const callers = yield* findExternalCallers({
        directory: location.directory,
        path: undefined,
        symbols: new Set(["adjustScore"]),
        hunks: [],
        access,
        environment: { ...Environment.bare(), local: true },
        ripgrep: {
          find: () => Effect.die("Unapproved path enumeration"),
          glob: () => Effect.die("Unexpected glob"),
          grep: () => Effect.die("Unapproved content search"),
        },
        collectReferences: () => [],
      })
      expect(callers).toEqual([])
    }
  }),
)

it.effect("caller discovery keeps verified callers when a pending read authorization times out", () =>
  Effect.gen(function* () {
    const { directory } = yield* Location.Service
    const files = ["a-denied.ts", "b-open.ts", "c-pending.ts"]
    yield* Effect.promise(() =>
      Promise.all(files.map((file, i) => writeFile(path.join(directory, file), `adjustScore(${i})\n`))),
    )

    const verified = yield* Deferred.make<void>()
    const pending = yield* Deferred.make<void>()
    let interrupted = false
    let searchAllowed = false
    const scan = yield* findExternalCallers({
      directory,
      path: undefined,
      symbols: new Set(["adjustScore"]),
      hunks: [],
      environment: { ...Environment.bare(), local: true },
      ripgrep: {
        find: () =>
          Effect.sync(() => {
            expect(searchAllowed).toBe(true)
            return files.map((file) => ({ path: RelativePath.make(file), type: "file" as const }))
          }),
        glob: () => Effect.die("Unexpected glob"),
        grep: () => Effect.die("Unexpected content search"),
      },
      access: {
        canSearch: () =>
          Effect.sync(() => {
            searchAllowed = true
            return true
          }),
        canRead: (file) => {
          if (file !== "c-pending.ts") return Effect.succeed(file === "b-open.ts")
          return Deferred.succeed(pending, undefined).pipe(
            Effect.andThen(Effect.never),
            Effect.onInterrupt(() =>
              Effect.sync(() => {
                interrupted = true
              }),
            ),
          )
        },
      },
      collectReferences: (root) => {
        expect(root.text).toBe("adjustScore(1)\n")
        Deferred.doneUnsafe(verified, Effect.void)
        return root.descendantsOfType("identifier").flatMap((node) =>
          node ? [{ name: node.text, line: node.startPosition.row + 1 }] : [],
        )
      },
    }).pipe(Effect.forkChild)

    yield* Deferred.await(verified)
    yield* Deferred.await(pending)
    yield* TestClock.adjust("4 seconds")
    expect(scan.pollUnsafe()).toBeUndefined()
    yield* TestClock.adjust("1 second")

    expect(yield* Fiber.join(scan)).toEqual([
      { id: "E1", file: "b-open.ts", symbol: "adjustScore", line: 1, snippet: "adjustScore(1)" },
    ])
    expect(interrupted).toBe(true)
  }),
)
