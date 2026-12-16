import { expect, test } from "bun:test"
import { OpenCode } from "@opencode/client"
import { Automation } from "@opencode/core/automation"
import { Location } from "@opencode/core/location"
import { LocationServiceMap } from "@opencode/core/location-service-map"
import { Plugin } from "@opencode/core/plugin"
import { AbsolutePath } from "@opencode/core/schema"
import { metadataKey } from "@opencode/core/kilocode/session/ownership"
import { KiloFlowRpc } from "@opencode/schema/kilocode/flow"
import { Session } from "@opencode/schema/session"
import { createRoutes } from "@opencode/server/routes"
import { Context, Effect, Layer, References } from "effect"
import { HttpEffect, HttpRouter, HttpServer } from "effect/http"
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises"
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
  "keeps a scheduled Flow run parentless with ownership lineage and independent of its source chat",
  async () => {
    const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "kilo-flow-lineage-")))
    const global = path.join(root, "global")
    const project = path.join(root, "project")
    try {
      await Promise.all([global, project].map((directory) => mkdir(directory, { recursive: true })))
      await writeFile(path.join(project, "kilo2.json"), JSON.stringify({ worktree: { directory: "../worktrees" } }))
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
            const raw = (method: string, pathname: string, body?: unknown) =>
              handler(
                new Request(`http://kilo.local${pathname}`, {
                  method,
                  headers: {
                    authorization: `Basic ${btoa("opencode:secret")}`,
                    ...(body === undefined ? {} : { "content-type": "application/json" }),
                  },
                  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
                }),
              )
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
                  worktree: "new",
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
              if (created.reference.type !== "managed") throw new Error("Expected a managed Flow")
              const flowID = created.reference.flowID

              await Bun.sleep(20)
              await Effect.runPromise(schedules.tick)

              const listed = await rpc.list({}, { location: { directory: project } })
              const fired = listed.flows.find((flow) => flow.name === "Ownership check")
              const runSessionID = fired?.latestRun?.sessionID
              if (!runSessionID) throw new Error("Expected a scheduled Flow run Session")

              const run = await client.session.get({ sessionID: runSessionID })
              expect(run.ownership).toEqual({ type: "flow-run", sourceSessionID: source.id })
              expect(run.parentID).toBeUndefined()
              expect(run.location.directory).not.toBe(source.location.directory)
              const sourceChildren = await client.session.list({
                project: source.projectID,
                parentID: source.id,
              })
              expect(sourceChildren.data).toEqual([])

              const createdEvents: Array<{ readonly ownership?: unknown; readonly parentID?: string }> = []
              for await (const item of client.experimental.session.log({
                sessionID: runSessionID,
                follow: false,
              })) {
                if (item.type === "session.created") createdEvents.push(item.data)
              }
              expect(createdEvents).toHaveLength(1)
              expect(createdEvents[0]).toMatchObject({
                ownership: { type: "flow-run", sourceSessionID: source.id },
              })
              expect(createdEvents[0]?.parentID).toBeUndefined()

              // A worktree=new run uses its own directory for shell commands.
              const cwdFile = path.join(root, "shell-cwd.txt")
              await client.session.shell({
                sessionID: runSessionID,
                command: `printf '%s' "$PWD" > ${JSON.stringify(cwdFile)}`,
              })
              const shellCwd = (await readFile(cwdFile, "utf8")).trim()
              expect(await realpath(shellCwd)).toBe(await realpath(run.location.directory))
              expect(await realpath(shellCwd)).not.toBe(await realpath(source.location.directory))

              const transcript = await client.message.list({ sessionID: runSessionID })
              expect(transcript.data.some((message) => message.type === "shell")).toBeTrue()

              // A fork never inherits Flow-run ownership.
              const forked = await client.session.fork({ sessionID: runSessionID })
              expect(forked.ownership).toBeUndefined()
              expect(forked.metadata ?? {}).not.toHaveProperty(metadataKey)

              // Public session writes cannot forge or replace the ownership link.
              const forgedCreate = await raw("POST", "/api/session", {
                title: "Forged create",
                location: { directory: project },
                ownership: { type: "flow-run", sourceSessionID: source.id },
              })
              if (forgedCreate.ok) {
                const forged = (await forgedCreate.json()).data
                expect(forged.ownership).toBeUndefined()
              } else {
                expect(forgedCreate.status).toBeGreaterThanOrEqual(400)
              }
              const forgedUpdate = await raw("PATCH", `/api/session/${sibling.id}`, {
                ownership: { type: "flow-run", sourceSessionID: source.id },
              })
              if (!forgedUpdate.ok) expect(forgedUpdate.status).toBeGreaterThanOrEqual(400)
              const forgedMetadata = await raw("PATCH", `/api/session/${runSessionID}`, {
                metadata: { keep: true, [metadataKey]: { type: "flow-run", sourceSessionID: sibling.id } },
              })
              expect(forgedMetadata.status).toBe(204)
              const updatedRun = await client.session.get({ sessionID: runSessionID })
              expect(updatedRun.ownership).toEqual({ type: "flow-run", sourceSessionID: source.id })
              expect(updatedRun.metadata).toEqual({ keep: true })
              const forgedSiblingMetadata = await raw("PATCH", `/api/session/${sibling.id}`, {
                metadata: { keep: true, [metadataKey]: { type: "flow-run", sourceSessionID: source.id } },
              })
              expect(forgedSiblingMetadata.status).toBe(204)
              const updatedSibling = await client.session.get({ sessionID: sibling.id })
              expect(updatedSibling.ownership).toBeUndefined()
              expect(updatedSibling.metadata).toEqual({ keep: true })
              expect(updatedSibling.metadata ?? {}).not.toHaveProperty(metadataKey)

              // Public import cannot smuggle ownership in either.
              const exportedResponse = await raw("GET", `/api/experimental/session/${sibling.id}/export`)
              expect(exportedResponse.ok).toBeTrue()
              const exported = (await exportedResponse.json()).data
              exported.info.id = Session.ID.create()
              exported.info.ownership = { type: "flow-run", sourceSessionID: source.id }
              const imported = await raw("POST", "/api/experimental/session/import", {
                info: exported.info,
                messages: exported.messages,
                location: { directory: project },
              })
              if (imported.ok) {
                const importedSession = (await imported.json()).data
                expect(importedSession.ownership).toBeUndefined()
              } else {
                expect(imported.status).toBeGreaterThanOrEqual(400)
              }

              // Deleting the source chat keeps the run Session and its transcript.
              await client.session.remove({ sessionID: source.id })
              expect(await client.session.get({ sessionID: runSessionID })).toMatchObject({
                id: runSessionID,
                ownership: { type: "flow-run", sourceSessionID: source.id },
              })
              expect((await client.message.list({ sessionID: runSessionID })).data).toEqual(transcript.data)

              // Run now still starts a parentless run when its source chat no longer exists.
              const rerun = await rpc.run({ flowID }, { location: { directory: project } })
              expect(rerun.status).toBe("running")
              if (!rerun.sessionID) throw new Error("Expected a manually started Flow run Session")
              expect(await client.session.get({ sessionID: rerun.sessionID })).toMatchObject({
                id: rerun.sessionID,
                ownership: { type: "flow-run", sourceSessionID: source.id },
              })
              expect((await client.session.get({ sessionID: rerun.sessionID })).parentID).toBeUndefined()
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
