import { expect, test } from "bun:test"
import { LocationServiceMap } from "@opencode/core/location-service-map"
import { Session } from "@opencode/core/session"
import { Tool } from "@opencode/core/tool"
import { Agent } from "@opencode/schema/agent"
import { Location } from "@opencode/schema/location"
import { AbsolutePath } from "@opencode/schema/schema"
import { createRoutes } from "@opencode/server/routes"
import { Context, Effect, Layer, References } from "effect"
import { HttpServer } from "effect/http"
import path from "node:path"
import { tmpdir } from "../../core/test/fixture/tmpdir"
import { executeTool, toolIdentity } from "../../core/test/lib/tool"
import { KiloHost } from "../src/host"
import { loadPlugins } from "./lib/plugins"

test("hosted read, write and multi-file patch honor ignore denies above session allows", async () => {
  await using repo = await tmpdir("kilo-ignore-host-")
  await Bun.$`git init --quiet ${repo.path}`
  await Bun.write(path.join(repo.path, ".kilocodeignore"), "fixtures/*.txt\n!fixtures/control.txt\n")
  await Bun.write(path.join(repo.path, "fixtures/blocked.txt"), "blocked marker")
  await Bun.write(path.join(repo.path, "fixtures/control.txt"), "control marker")
  const location = Location.Ref.make({ directory: AbsolutePath.make(repo.path) })
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const context = yield* Layer.build(
          createRoutes(
            { database: { path: ":memory:" }, models: { fetch: false }, fs: { filewatcher: false } },
            () => [],
            KiloHost.overrides,
          ).pipe(Layer.provide(HttpServer.layerServices)),
        )
        yield* loadPlugins(context, repo.path)
        const sessions = Context.get(context, Session.Service)
        const session = yield* sessions.create({
          location,
          permissions: [
            { action: "*", resource: "*", effect: "allow" },
            { action: "edit", resource: "fixtures/control.txt", effect: "deny" },
          ],
        })
        const locations = Context.get(context, LocationServiceMap.Service)
        const tools = yield* Tool.Service.pipe(Effect.provide(locations.get(location)))
        const run = (name: string, input: Record<string, unknown>) =>
          executeTool(tools, {
            ...toolIdentity,
            agent: Agent.ID.make("code"),
            sessionID: session.id,
            call: { type: "tool-call", name, input, id: crypto.randomUUID() },
          })
        const read = yield* run("read", { path: "fixtures/blocked.txt" })
        expect(read.status).toBe("error")
        expect(JSON.stringify(read.error)).toContain(".kilocodeignore")
        const control = yield* run("read", { path: "fixtures/control.txt" })
        expect(JSON.stringify(control.content)).toContain("control marker")
        const write = yield* run("write", { path: "fixtures/blocked.txt", content: "changed" })
        expect(JSON.stringify(write.error)).toContain(".kilocodeignore")
        const edit = yield* run("edit", { path: "fixtures/blocked.txt", oldString: "marker", newString: "changed" })
        expect(JSON.stringify(edit.error)).toContain(".kilocodeignore")
        const protectedControl = yield* run("edit", {
          path: "fixtures/control.txt",
          oldString: "marker",
          newString: "changed",
        })
        expect(protectedControl.status).toBe("error")
        const patch = yield* run("patch", {
          patchText:
            "*** Begin Patch\n*** Add File: allowed.md\n+allowed\n*** Add File: fixtures/new.txt\n+blocked\n*** End Patch",
        })
        expect(JSON.stringify(patch.error)).toContain(".kilocodeignore")
      }),
    ).pipe(Effect.provideService(References.MinimumLogLevel, "Warn")),
  )
  expect(await Bun.file(path.join(repo.path, "fixtures/blocked.txt")).text()).toBe("blocked marker")
  expect(await Bun.file(path.join(repo.path, "fixtures/control.txt")).text()).toBe("control marker")
  expect(await Bun.file(path.join(repo.path, "allowed.md")).exists()).toBe(false)
  expect(await Bun.file(path.join(repo.path, "fixtures/new.txt")).exists()).toBe(false)
}, 30_000)
