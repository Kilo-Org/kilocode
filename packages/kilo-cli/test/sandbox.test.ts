import { expect, test } from "bun:test"
import { backendSupport } from "@kilocode/sandbox"
import { KiloHost } from "../src/host"
import { OpenCode } from "@opencode/client"
import { LocationServiceMap } from "@opencode/core/location-service-map"
import { PersistentPty } from "@opencode/core/persistent-pty"
import { Tool } from "@opencode/core/tool"
import { Agent } from "@opencode/schema/agent"
import { KiloSandboxRpc } from "@opencode/schema/kilocode/sandbox"
import { Location } from "@opencode/schema/location"
import { AbsolutePath } from "@opencode/schema/schema"
import { Session } from "@opencode/schema/session"
import { SessionMessage } from "@opencode/schema/session-message"
import { createRoutes } from "@opencode/server/routes"
import { Context, Effect, Layer, References } from "effect"
import { HttpEffect, HttpRouter, HttpServer } from "effect/http"
import { mkdtemp, readlink, realpath, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { SandboxStore } from "../../kilo-plugin/src/sandbox/store"
import { loadPlugins } from "./lib/plugins"

type Closable = { readonly type: string; readonly data?: Record<string, unknown> }

type Fixture = {
  client: ReturnType<typeof OpenCode.make>
  directory: string
  context: Context.Context<LocationServiceMap.Service | PersistentPty.Service>
}

const boot = (body: (input: Fixture) => Promise<void>, options?: { git: boolean }) => async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "kilo-sandbox-rpc-")))
  const directory = path.join(root, "repo")
  await Bun.write(path.join(directory, "placeholder.txt"), "hello")
  const previous = {
    KILO_API_KEY: process.env.KILO_API_KEY,
    KILOCODE_TOKEN: process.env.KILOCODE_TOKEN,
    KILO_AUTH_CONTENT: process.env.KILO_AUTH_CONTENT,
    KILO_ORG_ID: process.env.KILO_ORG_ID,
  }
  Object.keys(previous).forEach((key) => delete process.env[key])
  try {
    if (options?.git) {
      const git = Bun.spawnSync(["git", "init", "-q"], { cwd: directory })
      expect(git.exitCode, git.stderr.toString()).toBe(0)
    }
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const context = yield* Layer.build(
            createRoutes(
              {
                password: "secret",
                database: { path: ":memory:" },
                pty: { root: path.join(root, "pty") },
                models: { fetch: false },
                fs: { filewatcher: false },
                config: { directory: path.join(root, "global"), project: false },
              },
              () => [],
              KiloHost.overrides,
            ).pipe(Layer.provide(HttpServer.layerServices)),
          )
          yield* loadPlugins(context, directory)
          const handler = Context.get(context, HttpRouter.HttpRouter)
            .asHttpEffect()
            .pipe(HttpEffect.toWebHandlerWith(context))
          const client = OpenCode.make({
            baseUrl: "http://kilo.local",
            headers: { authorization: `Basic ${btoa("opencode:secret")}` },
            fetch: Object.assign(
              async (input: string | URL | Request, init?: RequestInit) =>
                handler(input instanceof Request ? input : new Request(input, init)),
              { preconnect: fetch.preconnect },
            ),
          })
          yield* Effect.promise(() => body({ client, directory, context }))
        }),
      ).pipe(Effect.provideService(References.MinimumLogLevel, "Error")),
    )
  } finally {
    Object.entries(previous).forEach(([key, value]) => {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    })
    await rm(root, { recursive: true, force: true })
  }
}

async function until(condition: () => boolean, what: string, timeout = 5_000) {
  for (const start = Date.now(); Date.now() - start < timeout; await Bun.sleep(5)) {
    if (condition()) return
  }
  throw new Error(`Timed out waiting until ${what}`)
}

test(
  "the sandbox RPC reports, toggles, persists, and publishes a session status through the generated client",
  boot(async ({ client, directory }) => {
    const session = await client.session.create({ location: { directory }, title: "Sandbox RPC" })
    const sessionID = Session.ID.make(session.id)
    const location = { directory: session.location.directory }
    const options = { location }
    const rpc = client.rpc(KiloSandboxRpc.Definition)

    const collected: Closable[] = []
    const controller = new AbortController()
    const subscription = (async () => {
      for await (const event of client.event.subscribe({ signal: controller.signal })) collected.push(event as Closable)
    })()
    const changed = () => collected.filter((event) => event.type === "rpc.kilocode.sandbox.changed")

    try {
      await until(() => collected.some((event) => event.type === "server.connected"), "the client is connected")

      const support = await rpc.support({}, options)
      expect(support.available).toBe(backendSupport({ mode: "deny", allowedHosts: [] }).available)

      const initial = await rpc.status({ sessionID }, options)
      expect(initial).toMatchObject({
        directory: session.location.directory,
        enabled: false,
        available: support.available,
        network: false,
        version: 0,
      })

      const toggled = await rpc.toggle({ sessionID }, options)
      expect(toggled.version).toBe(support.available ? 1 : 0)
      expect(toggled.enabled).toBe(support.available)
      expect(toggled.network).toBe(support.available)

      if (!support.available) {
        // Without a backend the toggle refuses to enable and publishes nothing; the caller reads the reply.
        expect(changed()).toHaveLength(0)
      } else {
        await until(() => changed().length > 0, "the sandbox status event arrives")
        expect(changed().at(-1)?.data).toMatchObject({
          sessionID,
          directory: session.location.directory,
          enabled: true,
          version: 1,
        })
        expect(await SandboxStore.read(session.location.directory, sessionID)).toEqual({
          enabled: true,
          mode: "deny",
          allowedHosts: [],
          writablePaths: [],
          version: 1,
        })

        const disabled = await rpc.toggle({ sessionID }, options)
        expect(disabled).toMatchObject({ enabled: false, network: false, version: 2 })
        expect(await SandboxStore.read(session.location.directory, sessionID)).toMatchObject({
          enabled: false,
          mode: "deny",
          version: 2,
        })
      }

      await expect(rpc.status({ sessionID: Session.ID.make("ses_sandbox_missing") }, options)).rejects.toMatchObject({
        type: "not_found",
      })
      await expect(rpc.toggle({ sessionID: Session.ID.make("ses_sandbox_missing") }, options)).rejects.toMatchObject({
        type: "not_found",
      })
    } finally {
      controller.abort()
      await subscription.catch(() => undefined)
    }
  }),
  30_000,
)

// Seatbelt is required on macOS, and the Linux sandbox CI job provisions Bubblewrap.
test.skipIf(
  process.platform !== "darwin" &&
    process.env.KILO_REQUIRE_LINUX_SANDBOX !== "1" &&
    !backendSupport({ mode: "deny", allowedHosts: [] }).available,
)(
  "the hosted shell completes its command inside the OS sandbox",
  boot(
    async ({ client, directory, context }) => {
      const linux = process.platform === "linux"
      const command = linux
        ? "readlink /proc/self/ns/pid /proc/self/ns/net && findmnt -rn -o VFS-OPTIONS -T .git && cat placeholder.txt"
        : "cat placeholder.txt"
      const session = await client.session.create({
        location: { directory },
        permissions: [{ action: "shell", resource: "*", effect: "allow" }],
      })
      const sessionID = Session.ID.make(session.id)
      const location = Location.Ref.make({ directory: AbsolutePath.make(session.location.directory) })
      const sandbox = client.rpc(KiloSandboxRpc.Definition)
      expect(await sandbox.toggle({ sessionID }, { location })).toMatchObject({ enabled: true, network: true })

      const daemon = Context.get(context, PersistentPty.Service)
      const locations = Context.get(context, LocationServiceMap.Service)
      try {
        const result = await Effect.runPromise(
          Effect.gen(function* () {
            const tools = yield* Tool.Service
            const snapshot = yield* tools.snapshot(undefined, { tools: { direct: new Set(["shell"]) } })
            return yield* snapshot.execute({
              sessionID,
              agent: Agent.ID.make("build"),
              messageID: SessionMessage.ID.make("msg_sandbox_shell"),
              call: { type: "tool-call", id: "call-sandbox-shell", name: "shell", input: { command } },
            })
          }).pipe(Effect.provide(locations.get(location))),
        )
        const pipes = await Effect.runPromise(daemon.listPipes())
        if (linux) {
          expect(result.output).toMatchObject({ exitCode: 0, output: expect.any(String) })
          const output = (result.output as { output: string }).output.split("\n")
          expect(output).toEqual([
            expect.stringMatching(/^pid:\[\d+\]$/),
            expect.stringMatching(/^net:\[\d+\]$/),
            expect.any(String),
            "hello",
          ])
          expect(output[0]).not.toBe(await readlink("/proc/self/ns/pid"))
          expect(output[1]).not.toBe(await readlink("/proc/self/ns/net"))
          expect(output[2]!.split(",")).toContain("ro")
          expect(pipes).toHaveLength(0)
          return
        }
        expect(result.output).toMatchObject({ exitCode: 0, output: "hello" })
        // On macOS inspect the daemon's actual Seatbelt launch, not just the tool's output.
        expect(pipes).toHaveLength(1)
        const pipe = pipes[0]!
        expect(pipe).toMatchObject({ cwd: location.directory, lifecycle: { status: "exited", exitCode: 0 } })
        expect(pipe.command).toContain(command)
        const [program, flag, profile] = pipe.command
        expect(program).toBe("/usr/bin/sandbox-exec")
        expect(flag).toBe("-p")
        expect(profile).toContain("(deny default)")
        const writable = pipe.command.flatMap((arg) => /^-DALLOW_WRITE_\d+=(.*)$/.exec(arg)?.[1] ?? [])
        expect(writable).toContain(location.directory)
      } finally {
        await Effect.runPromise(daemon.shutdown())
      }
    },
    { git: true },
  ),
  30_000,
)
