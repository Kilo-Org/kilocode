import { expect, test } from "bun:test"
import { LanguageModel, LLMEvent } from "@opencode/ai/effect"
import { OpenAIChat } from "@opencode/ai/protocols"
import { TestLLM } from "@opencode/ai/testing"
import { OpenCode } from "@opencode/client"
import { Bus } from "@opencode/core/bus"
import { LayerNodePlatform } from "@opencode/core/effect/app-node-platform"
import { SessionRunnerModel } from "@opencode/core/session/runner/model"
import { Model } from "@opencode/schema/model"
import { Provider } from "@opencode/schema/provider"
import { createRoutes } from "@opencode/server/routes"
import { Context, Effect, Layer, References } from "effect"
import { HttpEffect, HttpRouter, HttpServer } from "effect/http"
import path from "node:path"
import { tmpdir } from "../../core/test/fixture/tmpdir"
import { KiloHost } from "../src/host"

test("a server booted with KiloHost.overrides streams session.tool.input.delta while a write call streams", async () => {
  await using temporary = await tmpdir("kilo-tool-stream-")
  const directory = temporary.path
  await Bun.write(
    path.join(directory, "kilo2.json"),
    JSON.stringify({ permissions: [{ action: "*", resource: "*", effect: "allow" }] }),
  )
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const model = yield* Layer.build(TestLLM.testLayer())
        const llm = Context.get(model, TestLLM.Test)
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
                  select: () => Effect.succeed({
                    info: Model.Info.default(Provider.ID.make("test"), Model.ID.make("stream-test")),
                    variant: undefined,
                  }),
                  resolve: () =>
                    Effect.succeed(
                      SessionRunnerModel.resolved(
                        LanguageModel.make({ id: "stream-test", provider: "test", route: OpenAIChat.route }),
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
        const bus = Context.get(context, Bus.Service)
        const deltas: Array<{ id: string; delta: string }> = []
        const unsubscribe = yield* bus.listen((event) =>
          Effect.sync(() => {
            if (event.type !== "session.tool.input.delta") return
            deltas.push(event.data as { id: string; delta: string })
          }),
        )
        yield* Effect.addFinalizer(() => unsubscribe)

        yield* llm.push([
          LLMEvent.toolInputStart({ id: "call-write", name: "write" }),
          LLMEvent.toolInputDelta({ id: "call-write", name: "write", text: '{"path":"notes.md",' }),
          LLMEvent.toolInputDelta({ id: "call-write", name: "write", text: '"content":"one\\ntwo\\n"}' }),
          LLMEvent.toolInputEnd({ id: "call-write", name: "write" }),
          LLMEvent.toolCall({
            id: "call-write",
            name: "write",
            input: { path: "notes.md", content: "one\ntwo\n" },
          }),
          LLMEvent.stepFinish({
            index: 0,
            reason: { normalized: "tool-calls" },
          }),
        ])
        yield* llm.push([
          LLMEvent.textStart({ id: "txt" }),
          LLMEvent.textDelta({ id: "txt", text: "Done." }),
          LLMEvent.textEnd({ id: "txt" }),
          LLMEvent.stepFinish({
            index: 0,
            reason: { normalized: "stop" },
          }),
        ])

        const handler = Context.get(context, HttpRouter.HttpRouter)
          .asHttpEffect()
          .pipe(HttpEffect.toWebHandlerWith(context))
        const client = OpenCode.make({
          baseUrl: "http://kilo.local",
          headers: { authorization: `Basic ${btoa("opencode:secret")}` },
          fetch: ((input: RequestInfo | URL, init?: RequestInit) =>
            handler(new Request(input, init))) as typeof fetch,
        })

        const controller = new AbortController()
        const events = client.event.subscribe({ signal: controller.signal })[Symbol.asyncIterator]()
        const sseDeltas: string[] = []
        const sseDiffs: unknown[] = []
        try {
          expect((yield* Effect.promise(() => events.next())).value?.type).toBe("server.connected")
          const collect = (async () => {
            for await (const event of { [Symbol.asyncIterator]: () => events }) {
              if (event.type === "session.tool.input.delta" && event.data.id === "call-write") {
                sseDeltas.push(event.data.delta)
              }
              if (event.type === "session.tool.success" && event.data.id === "call-write") {
                sseDiffs.push(event.data.metadata?.files)
                break
              }
            }
          })()

          const created = yield* Effect.promise(() =>
            client.session.create({ title: "Tool input stream", location: { directory } }),
          )
          yield* Effect.promise(() => client.session.prompt({ sessionID: created.id, text: "Write notes.md" }))
          yield* Effect.promise(() => client.session.wait({ sessionID: created.id }))
          yield* Effect.promise(() => collect)

          expect(deltas.some((item) => item.id === "call-write")).toBe(true)
          expect(sseDeltas.join("")).toBe('{"path":"notes.md","content":"one\\ntwo\\n"}')
          expect(sseDiffs[0]).toMatchObject([{ file: "notes.md", additions: 2, deletions: 0, status: "added" }])
        } finally {
          controller.abort()
          yield* Effect.promise(async () => {
            await events.return?.(undefined)
          })
        }
      }),
    ).pipe(Effect.provideService(References.MinimumLogLevel, "Warn")),
  )
}, 30_000)
