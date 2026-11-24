import { expect, test } from "bun:test"
import { fixture } from "@kilocode/gateway-core/testing"
import { OpenCode } from "@opencode/client"
import { KiloGatewayRpc } from "@opencode/schema/kilocode/gateway"
import { KiloSessionSyncRpc } from "@opencode/schema/kilocode/session-sync"
import { ProviderUsage } from "@opencode/schema/kilocode/provider-usage"
import { createEmbeddedRoutes } from "@opencode/server/routes"
import { Context, Effect, Layer, References } from "effect"
import { HttpEffect, HttpRouter, HttpServer } from "effect/http"
import { mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { KiloHost } from "../src/host"
import { loadPlugins } from "./lib/plugins"

// Exercise the shipped handlers through the generated client without contacting a remote account. Embedded routes
// opt this in-process harness into local account trust; the network fence is proven in the server package.
const boot =
  (body: (rpc: ReturnType<typeof gateway>, backend: ReturnType<typeof fixture>) => Promise<void>) => async () => {
    using backend = fixture()
    const directory = await mkdtemp(path.join(os.tmpdir(), "kilo-rpc-"))
    const variables = {
      HOME: directory,
      LOCALAPPDATA: directory,
      USERPROFILE: directory,
      XDG_DATA_HOME: directory,
      KILO_API_URL: backend.url,
      KILO_API_KEY: "legacy-fixture-token",
      KILOCODE_TOKEN: undefined,
      KILO_AUTH_CONTENT: undefined,
      KILO_ORG_ID: "legacy-fixture-org",
      KILO_AI_GATEWAY_URL: `${backend.url}/legacy`,
      KILO_CLI_UTS_ENVIRONMENT: "development",
    }
    const previous = Object.fromEntries(Object.keys(variables).map((key) => [key, process.env[key]]))
    apply(variables)
    try {
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const context = yield* Layer.build(
              createEmbeddedRoutes(
                {
                  password: "secret",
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
              headers: { authorization: `Basic ${btoa("opencode:secret")}` },
              fetch: Object.assign(
                async (input: string | URL | Request, init?: RequestInit) =>
                  handler(input instanceof Request ? input : new Request(input, init)),
                { preconnect: fetch.preconnect },
              ),
            })
            yield* loadPlugins(context, directory)
            yield* Effect.promise(() => body(gateway(client, directory), backend))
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

function gateway(client: ReturnType<typeof OpenCode.make>, directory: string) {
  return {
    rpc: client.rpc(KiloGatewayRpc.Definition),
    sync: client.rpc(KiloSessionSyncRpc.Definition),
    options: { location: { directory } },
    usage: client.rpc(ProviderUsage.Definition),
  }
}

test(
  "a legacy environment token does not authenticate or populate the managed Gateway",
  boot(async (gateway, backend) => {
    expect(await gateway.rpc.authStatus({}, gateway.options)).toEqual({
      authenticated: false,
      legacyAccount: false,
      organizationID: null,
      server: "uts",
      uts: { state: "signed_out", version: null },
    })
    expect(await gateway.rpc.models({}, gateway.options)).toEqual([])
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

test(
  "autoModel.preview returns an illustrative Auto Model routing preview and rejects empty prompts",
  boot(async (gateway) => {
    const preview = await gateway.rpc["autoModel.preview"](
      {
        prompt: "Refactor the authentication helper to handle expired tokens and add tests.",
        agent: "code",
        currentModel: { providerID: "kilo", id: "anthropic/claude-opus-4.6", name: "Claude Opus 4.6" },
      },
      gateway.options,
    )
    expect(preview.profile).toBe("efficient")
    expect(preview.task.category).toBe("Code refactoring & tests")
    expect(preview.attributes.risk).toEqual({ level: "high", detail: "authentication" })
    expect(preview.selection.modelName).toBe("Claude Sonnet")
    expect(preview.candidates.some((item) => item.predicted && item.modelName === "Claude Sonnet")).toBe(true)
    expect(preview.candidates.some((item) => item.current && item.modelName === "Claude Opus")).toBe(true)
    expect(preview.recommendation?.suggestedProfile).toBe("frontier")
    expect(preview.illustrative).toBe(true)

    // Repeating the same prompt + model returns the cached preview cleanly.
    const repeated = await gateway.rpc["autoModel.preview"](
      {
        prompt: "  Refactor the authentication helper to handle expired tokens and add tests.  ",
        agent: "code",
        currentModel: { providerID: "kilo", id: "anthropic/claude-opus-4.6", name: "Claude Opus 4.6" },
      },
      gateway.options,
    )
    expect(repeated).toEqual(preview)

    await expect(gateway.rpc["autoModel.preview"]({ prompt: "   " }, gateway.options)).rejects.toMatchObject({
      type: "failed",
    })
  }),
  30_000,
)
