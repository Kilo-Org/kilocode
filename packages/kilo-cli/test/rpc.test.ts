import { expect, test } from "bun:test"
import { fixture } from "@kilocode/gateway-core/testing"
import { OpenCode } from "@opencode/client"
import { Database } from "@opencode/core/database/database"
import { KiloGatewayRpc } from "@opencode/schema/kilocode/gateway"
import { KiloRetentionRpc } from "@opencode/schema/kilocode/retention"
import { KiloSessionSyncRpc } from "@opencode/schema/kilocode/session-sync"
import { KiloTerminalActivityRpc } from "@opencode/schema/kilocode/terminal-activity"
import { ProviderUsage } from "@opencode/schema/kilocode/provider-usage"
import { createEmbeddedRoutes } from "@opencode/server/routes"
import { sql } from "drizzle-orm"
import { Context, Effect, Layer, References } from "effect"
import { HttpEffect, HttpRouter, HttpServer } from "effect/http"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { KiloHost } from "../src/host"
import { loadPlugins } from "./lib/plugins"

// Exercise the shipped handlers through the generated client without contacting a remote account. Embedded routes
// opt this in-process harness into local account trust; the network fence is proven in the server package.
const boot =
  (
    body: (
      rpc: ReturnType<typeof gateway>,
      backend: ReturnType<typeof fixture>,
      activate: (directory: string) => Promise<void>,
    ) => Promise<void>,
    retention?: KiloRetentionRpc.Status["policy"],
    env: Record<string, string | undefined> = {},
  ) =>
  async () => {
    using backend = fixture()
    const directory = await mkdtemp(path.join(os.tmpdir(), "kilo-rpc-"))
    const variables = {
      HOME: directory,
      LOCALAPPDATA: directory,
      USERPROFILE: directory,
      XDG_DATA_HOME: directory,
      KILO_API_URL: backend.url,
      // The old extension token and auth content never authenticate the managed Gateway.
      KILO_API_KEY: undefined,
      KILOCODE_TOKEN: "legacy-fixture-token",
      KILO_AUTH_CONTENT: undefined,
      KILO_ORG_ID: "legacy-fixture-org",
      KILO_AI_GATEWAY_URL: `${backend.url}/legacy`,
      KILO_CLI_UTS_ENVIRONMENT: "development",
      ...env,
    }
    const previous = Object.fromEntries(Object.keys(variables).map((key) => [key, process.env[key]]))
    apply(variables)
    try {
      if (retention) await Bun.write(path.join(directory, "kilo2.json"), JSON.stringify({ retention }))
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const context = yield* Layer.build(
              createEmbeddedRoutes(
                {
                  database: { path: ":memory:" },
                  models: { fetch: false },
                  fs: { filewatcher: false },
                  config: { directory, project: false },
                },
                KiloHost.overrides,
              ).pipe(Layer.provide(HttpServer.layerServices)),
            )
            const handler = Context.get(context, HttpRouter.HttpRouter)
              .asHttpEffect()
              .pipe(HttpEffect.toWebHandlerWith(context))
            const client = OpenCode.make({
              baseUrl: "http://kilo.local",
              fetch: Object.assign(
                async (input: string | URL | Request, init?: RequestInit) =>
                  handler(input instanceof Request ? input : new Request(input, init)),
                { preconnect: fetch.preconnect },
              ),
            })
            yield* loadPlugins(context, directory)
            const rpc = gateway(client, directory, Context.get(context, Database.Service).db)
            yield* Effect.promise(() => body(rpc, backend, (dir) => Effect.runPromise(loadPlugins(context, dir))))
          }),
        ).pipe(Effect.provideService(References.MinimumLogLevel, "Warn")),
      )
    } finally {
      apply(previous)
      await rm(directory, { recursive: true, force: true })
    }
  }

function apply(variables: Record<string, string | undefined>) {
  Object.entries(variables).forEach(([key, value]) => {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  })
}

function gateway(client: ReturnType<typeof OpenCode.make>, directory: string, db: Database.Interface["db"]) {
  return {
    client,
    db,
    rpc: client.rpc(KiloGatewayRpc.Definition),
    sync: client.rpc(KiloSessionSyncRpc.Definition),
    options: { location: { directory } },
    usage: client.rpc(ProviderUsage.Definition),
  }
}

test(
  "forcing cleanup cannot enable retention on a fresh store",
  boot(async ({ client, options }) => {
    const rpc = client.rpc(KiloRetentionRpc.Definition)
    expect(await rpc.run({ force: true }, options)).toEqual({ policy: { enabled: false, maxAgeDays: 30 } })
    expect(await rpc.cancel({}, options)).toEqual({ requested: false })
  }),
  30_000,
)

test(
  "a project's config cannot enable cleanup in its own Location",
  boot(async ({ client, db, options }, _backend, activate) => {
    const directory = path.join(options.location.directory, "project")
    await mkdir(directory)
    const policy = JSON.stringify({ retention: { enabled: true, maxAgeDays: 1 } })
    await Bun.write(path.join(directory, "kilo2.json"), policy)
    await Bun.write(path.join(directory, "kilo2.jsonc"), policy)
    await activate(directory)
    const location = { location: { directory } }
    const session = await client.session.create(location)
    const old = Date.now() - 90 * 86_400_000
    await Effect.runPromise(
      db.run(sql`UPDATE session_v2 SET time_created = ${old}, time_updated = ${old} WHERE id = ${session.id}`),
    )
    const rpc = client.rpc(KiloRetentionRpc.Definition)
    expect(await rpc.run({ force: true }, location)).toEqual({ policy: { enabled: false, maxAgeDays: 30 } })
    expect((await client.session.list()).data.map((row) => row.id)).toEqual([session.id])
  }),
  30_000,
)

test(
  "global opt-out and longer retention take effect with the file watcher disabled",
  boot(
    async ({ client, db, options }) => {
      const rpc = client.rpc(KiloRetentionRpc.Definition)
      const session = await client.session.create(options)
      const old = Date.now() - 3 * 86_400_000
      await Effect.runPromise(
        db.run(sql`UPDATE session_v2 SET time_created = ${old}, time_updated = ${old}
        WHERE id = ${session.id}`),
      )
      expect((await rpc.status({}, options)).policy).toEqual({ enabled: true, maxAgeDays: 2 })

      const file = path.join(options.location.directory, "kilo2.jsonc")
      await Bun.write(file, '{ // keep longer\n"retention": {"maxAgeDays": 90,}, }')
      const extended = await rpc.run({ force: true }, options)
      expect(extended.policy).toEqual({ enabled: true, maxAgeDays: 90 })
      expect(extended.last?.deleted).toBe(0)

      for (const text of [
        '{"retention": {"enabled": false}}',
        '{"retention": {"enabled": false, "maxAgeDays": "90"}}',
        '{"retention": {"enabled": false',
      ]) {
        await Bun.write(file, text)
        const status = await rpc.run({ force: true }, options)
        expect(status.policy.enabled).toBe(false)
        expect(status.last).toEqual(extended.last)
      }
      expect((await client.session.list()).data.map((row) => row.id)).toEqual([session.id])
    },
    { enabled: true, maxAgeDays: 2 },
  ),
  30_000,
)

test(
  "retention deletes expired sessions, protects claimed and recent sessions, and spaces unforced runs",
  boot(
    async ({ client, db, options }) => {
      const rpc = client.rpc(KiloRetentionRpc.Definition)
      const expired = await client.session.create(options)
      const claimed = await client.session.create(options)
      const recent = await client.session.create(options)
      const remaining = async () => (await client.session.list()).data.map((session) => session.id).sort()
      // Backdate two sessions and give one a durable execution claim in the host's private database.
      const old = Date.now() - 3 * 86_400_000
      await Effect.runPromise(
        db.run(sql`UPDATE session_v2 SET time_created = ${old}, time_updated = ${old},
      time_suspended = CASE WHEN id = ${claimed.id} THEN ${old} END WHERE id IN (${expired.id}, ${claimed.id})`),
      )

      const first = await rpc.run({}, options)
      expect(first.last).toMatchObject({ scanned: 3, deleted: 1, skippedActive: 1, failed: 0 })
      expect(await remaining()).toEqual([claimed.id, recent.id].sort())

      await Effect.runPromise(db.run(sql`UPDATE session_v2 SET time_suspended = NULL WHERE id = ${claimed.id}`))
      expect(await rpc.run({}, options)).toEqual(first)
      expect(await remaining()).toEqual([claimed.id, recent.id].sort())
      expect((await rpc.run({ force: true }, options)).last).toMatchObject({ scanned: 2, deleted: 1, skippedActive: 0 })
      expect(await remaining()).toEqual([recent.id])
    },
    { enabled: true, maxAgeDays: 2 },
  ),
  30_000,
)

test(
  "terminal agent activity uses the PTY's owning location and does not need a display socket",
  boot(async ({ client, options }, _backend, activate) => {
    const directory = options.location.directory
    const other = path.join(directory, "other")
    await mkdir(other)
    await activate(other)
    const script = path.join(directory, "pi.js")
    const signal = path.join(directory, "activity")
    await Bun.write(signal, "busy")
    await Bun.write(
      script,
      `
      const file = Bun.file(process.argv[2]);
      setInterval(async () => process.stdout.write(
        "\\x1b]777;pi;activity;1;" + (await file.text()) + ";" + Date.now() + "\\x07"
      ), 50);
    `,
    )
    const { data: pty } = await client.pty.create({
      ...options,
      cwd: other,
      command: process.execPath,
      args: [script, signal],
      env: { KILO_TERMINAL_ACTIVITY: "1" },
    })
    const read = () => client.rpc(KiloTerminalActivityRpc.Definition).snapshot({ ids: [pty.id] }, options)
    const wait = async (state: KiloTerminalActivityRpc.State = "idle") => {
      const deadline = Date.now() + 5_000
      while (Date.now() < deadline) {
        if (((await read())[pty.id] ?? "idle") === state) return
        await Bun.sleep(50)
      }
      expect((await read())[pty.id] ?? "idle").toBe(state)
    }
    try {
      await wait("busy")
      expect(
        await client
          .rpc(KiloTerminalActivityRpc.Definition)
          .snapshot({ ids: [pty.id] }, { location: { directory: other } }),
      ).toEqual({})
      await Bun.write(signal, "waiting")
      await wait("waiting")
      await Bun.write(signal, "idle")
      await wait()
    } finally {
      await client.pty.remove({ ...options, ptyID: pty.id })
    }
    expect(await read()).toEqual({})
  }),
  30_000,
)

test(
  "a KILO_API_KEY that is not a Kilo key is refused locally, naming the key, with no request",
  boot(
    async (gateway, backend) => {
      const error = await gateway.rpc.models({}, gateway.options).then(
        () => undefined,
        (cause: { type?: string; message?: string; data?: unknown }) => cause,
      )
      expect(error).toMatchObject({ type: "failed", data: { kind: "unauthenticated", credential: "key" } })
      expect(error?.message).toStartWith("KILO_API_KEY is not a Kilo personal access token")
      await expect(gateway.rpc.profile({}, gateway.options)).rejects.toMatchObject({
        type: "not_available_in_this_mode",
      })
      expect(backend.requests).toEqual([])
    },
    undefined,
    { KILO_API_KEY: "legacy-fixture-token" },
  ),
  30_000,
)

test(
  "the old extension token does not authenticate or populate the managed Gateway",
  boot(async (gateway, backend) => {
    expect(await gateway.rpc.authStatus({}, gateway.options)).toEqual({
      authenticated: false,
      legacyAccount: false,
      organizationID: null,
      server: "uts",
      uts: { state: "signed_out", version: null },
    })
    // The environment also selects an organization, so the anonymous catalog must not stand in for it.
    await expect(gateway.rpc.models({}, gateway.options)).rejects.toMatchObject({
      type: "failed",
      data: { kind: "unauthenticated" },
    })
    expect(await gateway.rpc.sessionSyncPolicy({}, gateway.options)).toBeNull()
    await expect(gateway.rpc.profile({}, gateway.options)).rejects.toMatchObject({
      type: "unauthorized",
      message: "Not signed in to the Kilo personal account.",
    })
    expect(backend.requests).toEqual([])
  }),
  30_000,
)

test(
  "signed-out account features refuse as unauthorized and unserved features keep their typed refusal through the generated client",
  boot(async ({ rpc, usage, options }, backend) => {
    // Organization selection and custom routers are served in managed mode now; signed out they refuse as
    // unauthorized, exactly like the legacy Gateway. Modes stay unserved in this mode.
    await expect(rpc["organization.set"]({ organizationID: "first" }, options)).rejects.toMatchObject({
      type: "unauthorized",
    })
    await expect(rpc["routers.list"]({}, options)).rejects.toMatchObject({ type: "unauthorized" })
    await expect(rpc.modes({}, options)).rejects.toMatchObject({ type: "not_available_in_this_mode" })
    expect((await usage.get({}, options)).items).toEqual([])
    expect(backend.requests).toEqual([])
  }),
  30_000,
)

test(
  "signed-out sync RPC status and flush do not enroll a workspace",
  boot(async (gateway) => {
    const directory = gateway.options.location.directory
    expect((await gateway.sync.status({ directory }, gateway.options)).enabled).toBe(false)
    await expect(gateway.sync.flush({ directory }, gateway.options)).rejects.toMatchObject({
      type: "failed",
      data: { code: "sync_disabled" },
    })
  }),
  30_000,
)

test(
  "sync RPC refuses to enable workspace sync in managed mode",
  boot(async (gateway) => {
    const directory = gateway.options.location.directory
    await expect(
      gateway.sync.enable(
        {
          directory,
          organizationID: null,
        },
        gateway.options,
      ),
    ).rejects.toMatchObject({
      type: "failed",
      data: { code: "sync_disabled" },
    })
    expect((await gateway.sync.status({ directory }, gateway.options)).enabled).toBe(false)
  }),
  30_000,
)
