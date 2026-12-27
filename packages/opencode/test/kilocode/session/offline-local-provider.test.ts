import { createServer, type Server } from "node:net"
import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { Effect, Exit } from "effect"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { AppRuntime } from "@/effect/app-runtime"
import { InstanceRef } from "@/effect/instance-ref"
import { Provider } from "@/provider/provider"
import { QuestionID } from "@/question/schema"
import { KiloSessionProcessor } from "@/kilocode/session/processor"
import { SessionNetwork } from "@/session/network"
import { SessionID } from "@/session/schema"
import { provideTestInstance, tmpdir } from "../../fixture/fixture"

const hosts = ["https://kilo.ai", "https://example.com", "https://cloudflare.com"]
const real = globalThis.fetch

afterEach(() => {
  globalThis.fetch = real
})

function block<T>(run: () => Promise<T>) {
  const prev = globalThis.fetch
  const wrapped = Object.assign((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const target = input instanceof Request ? input.url : String(input)
    if (hosts.some((host) => target.startsWith(host))) return Promise.reject(new Error("offline"))
    return prev(input, init)
  }, prev)
  globalThis.fetch = wrapped
  return run().finally(() => {
    globalThis.fetch = prev
  })
}

function listen() {
  const hits = { n: 0 }
  const server = createServer((socket) => {
    hits.n += 1
    socket.on("error", () => undefined)
    socket.end()
  })
  return new Promise<{ server: Server; port: number; hits: { n: number } }>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address()
      if (addr == null || typeof addr === "string") {
        reject(new Error("expected a tcp port"))
        return
      }
      resolve({ server, port: addr.port, hits })
    })
  })
}

describe("offline local provider", () => {
  test("stall probe dials options.baseURL and recovery uses it when the catalog url is empty", async () => {
    const live = await listen()
    const url = `http://127.0.0.1:${live.port}/v1`
    await using tmp = await tmpdir({
      git: true,
      config: {
        provider: {
          "offline-local": {
            name: "Offline Local",
            npm: "@ai-sdk/openai-compatible",
            env: [],
            models: { test: { name: "Test", tool_call: true, limit: { context: 8192, output: 2048 } } },
            options: { baseURL: url },
          },
        },
      },
    })
    try {
      // Load outside the guard. provideTestInstance enters async-local storage only for its
      // callback, so the guard below has InstanceRef on the fiber and nothing else — the same
      // shape as a live session, where the probe's await drops the fiber.
      const ctx = await provideTestInstance({
        directory: tmp.path,
        fn: (value) => value,
      })
      const id = ProviderV2.ID.make("offline-local")
      const info = await AppRuntime.runPromise(
        Effect.gen(function* () {
          const svc = yield* Provider.Service
          return yield* svc.getProvider(id)
        }).pipe(Effect.provideService(InstanceRef, ctx)),
      )
      expect(info?.options.baseURL).toBe(url)
      expect(info?.models["test"]?.api.url ?? "").toBe("")

      await block(async () => {
        const guard = KiloSessionProcessor.offlineGuard({
          stallMs: 200,
          tickMs: 20,
          providerID: id,
          apiUrl: "",
        })
        const exit = await Effect.runPromiseExit(
          guard.watch.pipe(Effect.provideService(InstanceRef, ctx), Effect.raceFirst(Effect.sleep("2 seconds"))),
        )
        expect(Exit.isSuccess(exit)).toBe(true)
        expect(live.hits.n).toBeGreaterThan(0)

        const seen: Array<string | undefined> = []
        const spy = spyOn(SessionNetwork, "ask").mockImplementation(async (input) => {
          seen.push(input.baseURL)
          return { id: QuestionID.ascending(), promise: Promise.resolve() }
        })
        try {
          const opts = KiloSessionProcessor.retryOpts({
            sessionID: SessionID.make("ses_offline_local"),
            abort: new AbortController().signal,
            set: () => Effect.void,
            providerID: id,
            apiUrl: "",
          })
          const result = await Effect.runPromise(
            opts
              .offline({
                error: new KiloSessionProcessor.DisconnectedError(),
                message: "Network connection failed",
              })
              .pipe(Effect.provideService(InstanceRef, ctx)),
          )
          expect(result).toBe("retry")
          expect(seen).toEqual([url])
        } finally {
          spy.mockRestore()
        }
      })
    } finally {
      live.server.close()
    }
  }, 60_000)

  test("a reachable provider restores the session while public probes fail", async () => {
    const live = await listen()
    const url = `http://127.0.0.1:${live.port}/v1`
    await using tmp = await tmpdir({ git: true })
    try {
      await block(async () => {
        await provideTestInstance({
          directory: tmp.path,
          fn: async () => {
            const abort = new AbortController()
            const { promise } = await SessionNetwork.ask({
              sessionID: SessionID.make("ses_offline_local"),
              message: "Network connection failed",
              abort: abort.signal,
              baseURL: url,
            })
            await Bun.sleep(5_000)
            const pending = await SessionNetwork.list()
            expect(pending[0]?.restored).toBe(true)
            abort.abort()
            const err = await promise.catch((item: unknown) => item)
            expect(err).toBeInstanceOf(DOMException)
          },
        })
      })
    } finally {
      live.server.close()
    }
  }, 20_000)

  test("a closed provider stays offline while public probes fail", async () => {
    await using tmp = await tmpdir({ git: true })
    await block(async () => {
      await provideTestInstance({
        directory: tmp.path,
        fn: async () => {
          const abort = new AbortController()
          const { promise } = await SessionNetwork.ask({
            sessionID: SessionID.make("ses_offline_local"),
            message: "Network connection failed",
            abort: abort.signal,
            baseURL: "http://127.0.0.1:1/v1",
          })
          await Bun.sleep(5_000)
          const pending = await SessionNetwork.list()
          expect(pending).toHaveLength(1)
          expect(pending[0]?.restored).toBe(false)
          abort.abort()
          const err = await promise.catch((item: unknown) => item)
          expect(err).toBeInstanceOf(DOMException)
        },
      })
    })
  }, 20_000)
})
