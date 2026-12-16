import { $ } from "bun"
import { expect, test } from "bun:test"
import { fixture } from "@kilocode/gateway-core/testing"
import { LanguageModel } from "@opencode/ai/effect"
import { OpenAIChat } from "@opencode/ai/protocols"
import { TestLLM } from "@opencode/ai/testing"
import { OpenCode } from "@opencode/client"
import { LayerNodePlatform } from "@opencode/core/effect/app-node-platform"
import { SessionRunnerModel } from "@opencode/core/session/runner/model"
import { KiloSessionDrainRpc } from "@opencode/schema/kilocode/session-drain"
import { KiloAgentManagerRpc } from "@opencode/schema/kilocode/agent-manager"
import { createRoutes } from "@opencode/server/routes"
import { Context, Effect, Layer, References } from "effect"
import { HttpEffect, HttpRouter, HttpServer } from "effect/http"
import path from "node:path"
import { tmpdir } from "../../core/test/fixture/tmpdir"
import { KiloHost } from "../src/host"
import { loadPlugins } from "./lib/plugins"

type Env = {
  readonly client: ReturnType<typeof OpenCode.make>
  readonly location: { readonly directory: string }
  readonly llm: Context.Service.Shape<typeof TestLLM.Test>
  readonly run: <A>(effect: Effect.Effect<A>) => Promise<A>
  readonly load: (directory: string) => Promise<void>
}

// The session drain end to end: the contract in @opencode/schema, the handler in the session-drain plugin, the plugin
// registered by the host overrides, and the call through the generated client's `rpc` entry point. A scripted model
// stands in for the provider, and a local stand-in for the Kilo API answers the Gateway.
const boot = (body: (env: Env) => Promise<void>, swarm = false) => async () => {
  using backend = fixture()
  // The shared fixture resolves Windows paths and explicitly retries EBUSY after process teardown.
  await using temporary = await tmpdir("kilo-drain-")
  const directory = temporary.path
  await Bun.write(
    path.join(directory, "kilo2.json"),
    JSON.stringify({
      permissions: [{ action: "*", resource: "*", effect: "allow" }],
    }),
  )
  const variables = {
    ...signedOut,
    KILO_API_URL: backend.url,
    ...(swarm ? { KILO_AGENT_MANAGER_HOST: "1", KILO_SWARM_WORKTREES: "1", OPENCODE_CLIENT: "vscode" } : {}),
  }
  const previous = Object.fromEntries(Object.keys(variables).map((key) => [key, process.env[key]]))
  apply(variables)
  try {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const model = yield* Layer.build(TestLLM.testLayer())
          const context = yield* Layer.build(
            createRoutes(
              {
                password: "secret",
                database: { path: ":memory:" },
                models: { fetch: false },
                fs: { filewatcher: false },
                config: { directory, project: false },
              },
              () => [],
              [
                ...KiloHost.overrides,
                LayerNodePlatform.llmClient.replace(Layer.succeedContext(model)),
                SessionRunnerModel.node.replace(
                  Layer.succeed(SessionRunnerModel.Service, {
                    select: (session) =>
                      Effect.fail(new SessionRunnerModel.ModelNotSelectedError({ sessionID: session.id })),
                    resolve: () =>
                      Effect.succeed(
                        SessionRunnerModel.resolved(
                          LanguageModel.make({ id: "drain", provider: "test", route: OpenAIChat.route }),
                          {
                            capabilities: { tools: true, input: ["text"], output: ["text"] },
                            cost: [],
                            limit: { context: 200_000, output: 32_000 },
                          },
                        ),
                      ),
                  }),
                ),
              ],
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
          // The server no longer waits for a Location's plugins in rpc.call, so a one-shot caller waits itself.
          yield* loadPlugins(context, directory)
          const run = Effect.runPromiseWith(yield* Effect.context<never>())
          yield* Effect.promise(() =>
            body({
              client,
              location: { directory },
              llm: Context.get(model, TestLLM.Test),
              run,
              load: (dir) => run(loadPlugins(context, dir)),
            }),
          )
        }),
      ).pipe(Effect.provideService(References.MinimumLogLevel, "Warn")),
    )
  } finally {
    apply(previous)
  }
}

const signedOut = {
  KILO_API_KEY: undefined,
  KILOCODE_TOKEN: undefined,
  KILO_AUTH_CONTENT: undefined,
  KILO_ORG_ID: undefined,
  KILO_AI_GATEWAY_URL: undefined,
}

function apply(variables: Record<string, string | undefined>) {
  Object.entries(variables).forEach(([key, value]) => {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  })
}

const session = (env: Env) =>
  env.client.session.create({
    location: env.location,
    title: "Drain",
    agent: "build",
    model: { providerID: "test", id: "drain" },
  })

test(
  "a self-restarting worker finishes the RPC in its old checkout and writes from the next step in the new one",
  boot(async ({ client, location, load, llm, run }) => {
    const root = location.directory
    const old = path.join(root, "previous")
    const fresh = path.join(root, "next")
    await $`git init -q -b main ${root}`.quiet()
    await $`git -C ${root} -c user.name=t -c user.email=t@t -c commit.gpgsign=false commit -q --allow-empty -m init`.quiet()
    await $`git -C ${root} worktree add -q -b previous ${old}`.quiet()
    await $`git -C ${root} worktree add -q -b next ${fresh}`.quiet()
    await load(old)
    await load(fresh)
    const worker = await client.session.create({
      location: { directory: old },
      title: "Worker",
      agent: "code",
      metadata: { "kilocode.platform": "agent-manager" },
      permissions: [{ action: "agent_manager", resource: "restart", effect: "allow" }],
      model: { providerID: "test", id: "drain" },
    })
    const sessionID = worker.id
    await run(
      llm.push(
        TestLLM.toolCall("restart", "agent_manager", { action: "restart", sessionID }),
        TestLLM.toolCall("follow-up", "write", { path: "follow-up.ts", content: "export const next = true\n" }),
        TestLLM.text("Done", "done"),
      ),
    )
    const controller = new AbortController()
    const events = client.event.subscribe({ signal: controller.signal })
    const order: string[] = []
    try {
      for await (const event of events) {
        if (event.type === "server.connected")
          await client.session.prompt({ sessionID, text: "Restart for the follow-up and write it." })
        if (!("sessionID" in event.data) || event.data.sessionID !== sessionID) continue
        if (event.type === "session.step.started" || event.type === "session.moved") order.push(event.type)
        if (event.type === "rpc.kilocode.agent-manager.requested") {
          expect(event.data).toMatchObject({ operation: "restart", targetSessionID: sessionID })
          await client.session.move({ sessionID, directory: fresh })
          expect((await client.session.get({ sessionID })).location.directory).toBe(old)
          await client.rpc(KiloAgentManagerRpc.Definition).reply(
            {
              requestID: event.data.id,
              result: { operation: "restart", sessionID, worktreeID: "new", branch: "next", queued: true },
            },
            { location: { directory: old } },
          )
        }
        if (event.type === "session.execution.succeeded" || event.type === "session.execution.failed") break
      }
    } finally {
      controller.abort()
    }
    expect(order).toEqual(["session.step.started", "session.moved", "session.step.started", "session.step.started"])
    expect(await Bun.file(path.join(fresh, "follow-up.ts")).text()).toContain("export const next")
    expect(await Bun.file(path.join(old, "follow-up.ts")).exists()).toBe(false)
    expect((await client.message.list({ sessionID, type: "user" })).data).toHaveLength(1)
  }, true),
  90_000,
)

test(
  "drains a session through the generated client and publishes the token event",
  boot(async (env) => {
    const created = await session(env)
    const rpc = env.client.rpc(KiloSessionDrainRpc.Definition)
    const controller = new AbortController()
    const events = env.client.event.subscribe({ signal: controller.signal })[Symbol.asyncIterator]()
    try {
      expect((await events.next()).value?.type).toBe("server.connected")
      const received = (async () => {
        for await (const event of { [Symbol.asyncIterator]: () => events }) {
          if (event.type === "rpc.kilocode.session-drain.drained") return event.data
        }
        throw new Error("Event stream disconnected before the token event")
      })()
      expect(await rpc.drain({ sessionID: created.id, token: "round-trip" }, { location: env.location })).toBe(true)
      expect(await received).toEqual({ sessionID: created.id, token: "round-trip" })
    } finally {
      controller.abort()
      await events.return?.(undefined)
    }
    expect(await rpc.drain({ sessionID: created.id }, { location: env.location })).toBe(true)
    await expect(rpc.drain({ sessionID: "ses_missing" }, { location: env.location })).rejects.toMatchObject({
      type: "not_found",
    })
    await expect(rpc.drain({ sessionID: created.id, token: "" }, { location: env.location })).rejects.toMatchObject({
      type: "rpc.invalid_input",
    })
  }),
  30_000,
)
