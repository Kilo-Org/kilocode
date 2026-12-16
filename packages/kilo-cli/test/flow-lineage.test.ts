import { expect, test } from "bun:test"
import { OpenCode } from "@opencode/client"
import { Automation } from "@opencode/core/automation"
import { Location } from "@opencode/core/location"
import { LocationServiceMap } from "@opencode/core/location-service-map"
import { Plugin } from "@opencode/core/plugin"
import { AbsolutePath } from "@opencode/core/schema"
import { KiloFlowRpc } from "@opencode/schema/kilocode/flow"
import { createRoutes } from "@opencode/server/routes"
import { Context, Effect, Layer, References } from "effect"
import { HttpEffect, HttpRouter, HttpServer } from "effect/http"
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { KiloHost } from "../src/host"

async function eventually<A>(read: () => Promise<A>, ready: (value: A) => boolean) {
  const deadline = performance.now() + 10_000
  while (performance.now() < deadline) {
    const value = await read()
    if (ready(value)) return value
    await Bun.sleep(20)
  }
  throw new Error("The Flow permission request did not appear")
}

test(
  "links a scheduled Flow run to its source chat while a sibling chat in the same runtime cannot claim it",
  async () => {
    const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "kilo-flow-lineage-")))
    const global = path.join(root, "global")
    const project = path.join(root, "project")
    try {
      await Promise.all([global, project].map((directory) => mkdir(directory, { recursive: true })))
      expect(await Bun.spawn(["git", "init", "-q", project]).exited).toBe(0)
      await writeFile(path.join(project, "README.md"), "lineage\n")
      expect(await Bun.spawn(["git", "-C", project, "add", "."]).exited).toBe(0)
      expect(
        await Bun.spawn([
          "git",
          "-C",
          project,
          "-c",
          "user.name=Flow Test",
          "-c",
          "user.email=flow@example.test",
          "commit",
          "-qm",
          "fixture",
        ]).exited,
      ).toBe(0)
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const context = yield* Layer.build(
              createRoutes(
                {
                  password: "secret",
                  database: { path: ":memory:" },
                  events: { persist: true },
                  models: { fetch: false },
                  fs: { filewatcher: false },
                  config: { directory: global, project: true },
                },
                () => [],
                KiloHost.overrides,
              ).pipe(Layer.provide(HttpServer.layerServices)),
            )
            const locations = Context.get(context, LocationServiceMap.Service)
            const ref = LocationServiceMap.canonical(
              Location.Ref.make({ directory: AbsolutePath.make(project) }),
            )
            const location = yield* locations.contextEffect(ref)
            yield* Context.get(location, Plugin.Service).awaitActivation
            const handler = Context.get(context, HttpRouter.HttpRouter)
              .asHttpEffect()
              .pipe(HttpEffect.toWebHandlerWith(context))
            const schedules = Context.get(context, Automation.Service)
            const client = OpenCode.make({
              baseUrl: "http://kilo.local",
              headers: { authorization: `Basic ${btoa("opencode:secret")}` },
              fetch: Object.assign(
                async (input: string | URL | Request, init?: RequestInit) =>
                  handler(input instanceof Request ? input : new Request(input, init)),
                { preconnect: fetch.preconnect },
              ),
            })
            const model = { providerID: "kilo", id: "kilo-auto/free" }

            yield* Effect.promise(async () => {
              const source = await client.session.create({
                title: "Source chat",
                location: { directory: project },
                agent: "build",
                model,
              })
              const sibling = await client.session.create({
                title: "Sibling chat",
                location: { directory: project },
                agent: "build",
                model,
              })
              const rpc = client.rpc(KiloFlowRpc.Definition)
              const creating = rpc.create(
                {
                  sourceSessionID: source.id,
                  name: "Ownership check",
                  when: { in: "10 millis" },
                  prompt: "Check lineage",
                  worktree: "reuse",
                  permissions: [],
                },
                { location: { directory: project } },
              )
              const pending = await eventually(
                () => client.permission.request.list({ location: { directory: project } }),
                (result) => result.data.some((request) => request.action === "flow"),
              )
              const approval = pending.data.find((request) => request.action === "flow")
              if (!approval) throw new Error("Expected a pending Flow permission request")
              await client.permission.reply({
                sessionID: approval.sessionID,
                requestID: approval.id,
                decision: "once",
              })
              const created = await creating
              expect(created.status).toBe("active")

              await Bun.sleep(20)
              await Effect.runPromise(schedules.tick)

              const listed = await rpc.list({}, { location: { directory: project } })
              const fired = listed.flows.find((flow) => flow.name === "Ownership check")
              const runSessionID = fired?.latestRun?.sessionID
              if (!runSessionID) throw new Error("Expected a scheduled Flow run Session")

              const run = await client.session.get({ sessionID: runSessionID })
              expect(run.parentID).toBe(source.id)
              expect(run.parentID).not.toBe(sibling.id)

              // Ownership walks the parent links the Cloud wrapper stores for an uploaded descendant.
              const owners = async (sessionID: string) => {
                const chain: string[] = []
                let current = await client.session.get({ sessionID })
                while (current.parentID) {
                  chain.push(current.parentID)
                  current = await client.session.get({ sessionID: current.parentID })
                }
                return { root: current.id, chain }
              }
              const lineage = await owners(runSessionID)
              expect(lineage.root).toBe(source.id)
              expect(lineage.chain).toContain(source.id)
              expect(lineage.chain).not.toContain(sibling.id)

              const claimedBySibling = await client.session.list({
                directory: project,
                parentID: sibling.id,
              })
              expect(claimedBySibling.data).toEqual([])
              const ownedBySource = await client.session.list({
                directory: project,
                parentID: source.id,
              })
              expect(ownedBySource.data.map((session) => session.id)).toContain(runSessionID)

              // The creation event keeps the verified parent for a late reader after the run settles.
              await client.session.wait({ sessionID: runSessionID })
              const createdEvents: Array<{ readonly parentID?: string }> = []
              for await (const item of client.experimental.session.log({
                sessionID: runSessionID,
                follow: false,
              })) {
                if (item.type === "session.created") createdEvents.push(item.data)
              }
              expect(createdEvents).toHaveLength(1)
              expect(createdEvents[0]?.parentID).toBe(source.id)
            })
          }),
        ).pipe(Effect.provideService(References.MinimumLogLevel, "Warn")),
      )
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  },
  30_000,
)
