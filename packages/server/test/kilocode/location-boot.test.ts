import { expect } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Environment } from "@opencode/core/environment/index"
import { Location } from "@opencode/core/location"
import { AbsolutePath } from "@opencode/schema/schema"
import { Effect } from "effect"
import { location } from "../../../core/test/fixture/location"
import { tmpdirScoped } from "../../../core/test/fixture/tmpdir"
import { it } from "../../../core/test/lib/effect"
import { ServerFetch } from "../../src/fetch"
import { checkLocationDirectory } from "../../src/kilocode/location-directory"

it.effect("only probes local directories and does not treat a failed stat as a missing folder", () =>
  Effect.gen(function* () {
    const directory = AbsolutePath.make("/project")
    const bare = Environment.bare()
    const probes: string[] = []
    const files = {
      ...bare.files,
      stat(file: string) {
        probes.push(file)
        return Effect.fail(new Environment.Failed({ path: file, cause: new Error("Permission denied") }))
      },
    }
    const check = checkLocationDirectory.pipe(Effect.provideService(Location.Service, location({ directory })))
    yield* check.pipe(Effect.provideService(Environment.Service, { ...bare, files }))
    expect(probes).toEqual([])
    yield* check.pipe(Effect.provideService(Environment.Service, { ...Environment.local(bare.spawner), files }))
    expect(probes).toEqual([directory])
  }),
)

it.live("location.get reports a moved directory even while its services are cached", () =>
  Effect.gen(function* () {
    const handler = yield* ServerFetch.make({
      app: { version: "test" },
      database: { path: ":memory:" },
      fs: { filewatcher: false },
      models: { fetch: false },
    })
    const root = yield* tmpdirScoped()
    const directory = path.join(root.path, "project")
    const moved = path.join(root.path, "moved")
    const get = (dir: string) =>
      Effect.promise(() =>
        handler(new Request(`http://opencode.local/api/location?location[directory]=${encodeURIComponent(dir)}`)),
      )
    yield* Effect.promise(() => fs.mkdir(directory))
    expect((yield* get(directory)).status).toBe(200)
    yield* Effect.promise(() => fs.rename(directory, moved))
    const missing = yield* get(directory)
    expect(missing.status).toBe(404)
    expect(yield* Effect.promise(() => missing.json())).toMatchObject({
      _tag: "LocationNotFoundError",
      location: { directory },
    })
    expect((yield* get(moved)).status).toBe(200)
  }).pipe(Effect.scoped),
)

it.live("lists no pending requests for a Location that is not loaded, without loading it", () =>
  Effect.gen(function* () {
    const handler = yield* ServerFetch.make({
      app: { version: "test" },
      database: { path: ":memory:" },
      fs: { filewatcher: false },
      models: { fetch: false },
    })
    const request = (path: string, body?: unknown) =>
      Effect.promise(async () => {
        const response = await handler(
          new Request(`http://opencode.local${path}`, {
            method: body === undefined ? "GET" : "POST",
            headers: { "content-type": "application/json" },
            body: body === undefined ? undefined : JSON.stringify(body),
          }),
        )
        return { status: response.status, body: await response.json() }
      })
    const directory = yield* tmpdirScoped()
    const query = `location[directory]=${encodeURIComponent(directory.path)}`

    expect(yield* request(`/api/permission/request?${query}`)).toEqual({
      status: 200,
      body: { location: { directory: directory.path }, data: [] },
    })
    expect(yield* request(`/api/form?${query}`)).toEqual({
      status: 200,
      body: { location: { directory: directory.path }, data: [] },
    })
    expect((yield* request("/api/debug/location")).body).toEqual([])

    // A deleted directory still reports that its Location does not exist.
    const missing = `location[directory]=${encodeURIComponent(`${directory.path}-deleted`)}`
    expect((yield* request(`/api/permission/request?${missing}`)).status).toBe(404)
    expect((yield* request(`/api/form?${missing}`)).status).toBe(404)

    // Once the Location is loaded, the lists read its pending state.
    const session = yield* request("/api/session", { location: { directory: directory.path } })
    const sessionID = (session.body as { data: { id: string } }).data.id
    const created = yield* request(`/api/session/${sessionID}/form`, {
      title: "Pick one",
      fields: [{ key: "answer", type: "string" }],
    })
    expect(created.status).toBe(200)
    const listed = yield* request(`/api/form?${query}`)
    expect(listed.status).toBe(200)
    expect((listed.body as { data: unknown[] }).data).toEqual([(created.body as { data: unknown }).data])
  }).pipe(Effect.scoped),
)
