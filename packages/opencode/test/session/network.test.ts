// kilocode_change - new file
import { afterEach, describe, expect, test } from "bun:test"
import { Bus } from "../../src/bus"
import { provideTestInstance, tmpdir } from "../fixture/fixture"
import { SessionNetwork } from "../../src/session/network"
import { SessionID } from "../../src/session/schema"

const timer = globalThis.setTimeout
const clear = globalThis.clearTimeout

afterEach(() => {
  globalThis.setTimeout = timer
  globalThis.clearTimeout = clear
})

function manual() {
  const state = {
    next: 0,
    jobs: new Map<number, TimerHandler>(),
  }
  globalThis.setTimeout = ((cb: TimerHandler) => {
    const id = state.next + 1
    state.next = id
    state.jobs.set(id, cb)
    return id as unknown as ReturnType<typeof setTimeout>
  }) as unknown as typeof setTimeout
  globalThis.clearTimeout = ((id: ReturnType<typeof setTimeout>) => {
    state.jobs.delete(id as unknown as number)
  }) as unknown as typeof clearTimeout
  return () => {
    const jobs = Array.from(state.jobs.values())
    state.jobs.clear()
    for (const job of jobs) {
      if (typeof job === "function") job()
    }
  }
}

describe("session.network", () => {
  test("detects common network disconnect codes", () => {
    expect(SessionNetwork.disconnected({ code: "ECONNREFUSED" })).toBe(true)
    expect(SessionNetwork.disconnected({ code: "ENOTFOUND" })).toBe(true)
    expect(SessionNetwork.disconnected({ code: "EAI_AGAIN" })).toBe(true)
    expect(SessionNetwork.disconnected({ code: "EHOSTUNREACH" })).toBe(true)
    expect(SessionNetwork.disconnected({ code: "UND_ERR_CONNECT_TIMEOUT" })).toBe(true)
    expect(SessionNetwork.disconnected({ code: "EPIPE" })).toBe(false)
    expect(SessionNetwork.disconnected({ code: "ENOENT" })).toBe(false)
  })

  test("detects browser-style transient network messages", () => {
    expect(SessionNetwork.disconnected(new Error("Load failed"))).toBe(true)
    expect(SessionNetwork.disconnected(new Error("Network connection was lost"))).toBe(true)
    expect(SessionNetwork.disconnected(new Error("socket hang up"))).toBe(true)
  })

  test("detects aggregate network causes", () => {
    const err = new AggregateError([new Error("top"), { code: "ENETDOWN" }], "request failed")
    expect(SessionNetwork.disconnected(err)).toBe(true)
    expect(SessionNetwork.message(err)).toBe("Network is down")
  })

  test("detects provider unable to connect message", () => {
    const err = new Error("Unable to connect. Is the computer able to access the url?")
    expect(SessionNetwork.disconnected(err)).toBe(true)
    expect(SessionNetwork.message(err)).toBe("Unable to connect. Is the computer able to access the url?")
  })

  test("detects wrapped network cause", () => {
    const err = new Error("top") as Error & { cause?: unknown }
    err.cause = { code: "ETIMEDOUT" }
    expect(SessionNetwork.disconnected(err)).toBe(true)
    expect(SessionNetwork.message(err)).toBe("Connection timed out")
  })

  test("detects TimeoutError as disconnected", () => {
    const err = new DOMException("The operation was aborted due to timeout", "TimeoutError")
    expect(SessionNetwork.disconnected(err)).toBe(true)
    expect(SessionNetwork.message(err)).toBe("Request timed out")
  })

  test("detects wrapped TimeoutError in cause chain", () => {
    const timeout = new DOMException("signal timed out", "TimeoutError")
    const err = new Error("request failed", { cause: timeout })
    expect(SessionNetwork.disconnected(err)).toBe(true)
    expect(SessionNetwork.message(err)).toBe("Request timed out")
  })

  test("reply resolves pending request", async () => {
    await using tmp = await tmpdir({ git: true })
    await provideTestInstance({
      directory: tmp.path,
      fn: async () => {
        const { promise } = await SessionNetwork.ask({
          sessionID: SessionID.make("ses_test"),
          message: "Connection refused",
          abort: new AbortController().signal,
        })
        const pending = await SessionNetwork.list()
        expect(pending).toHaveLength(1)
        const req = pending[0]!
        await SessionNetwork.reply({ requestID: req.id })
        await expect(promise).resolves.toBeUndefined()
      },
    })
  })

  test("restore auto-resumes pending request after cancellation window", async () => {
    await using tmp = await tmpdir({ git: true })
    await provideTestInstance({
      directory: tmp.path,
      fn: async () => {
        const run = manual()
        const { promise } = await SessionNetwork.ask({
          sessionID: SessionID.make("ses_test"),
          message: "Connection refused",
          abort: new AbortController().signal,
        })
        const pending = await SessionNetwork.list()
        expect(pending).toHaveLength(1)
        const req = pending[0]!
        await SessionNetwork.restore({ requestID: req.id })
        expect((await SessionNetwork.list())[0]?.restored).toBe(true)
        run()
        await expect(promise).resolves.toBeUndefined()
        expect(await SessionNetwork.list()).toHaveLength(0)
      },
    })
  })

  test("reject wins before restored auto-resume fires", async () => {
    await using tmp = await tmpdir({ git: true })
    await provideTestInstance({
      directory: tmp.path,
      fn: async () => {
        const run = manual()
        const { promise } = await SessionNetwork.ask({
          sessionID: SessionID.make("ses_test"),
          message: "Connection timed out",
          abort: new AbortController().signal,
        })
        const req = (await SessionNetwork.list())[0]!
        await SessionNetwork.restore({ requestID: req.id })
        await SessionNetwork.reject({ requestID: req.id })
        await expect(promise).rejects.toBeInstanceOf(SessionNetwork.RejectedError)
        run()
        expect(await SessionNetwork.list()).toHaveLength(0)
      },
    })
  })

  test("abort cancels restored auto-resume timer", async () => {
    await using tmp = await tmpdir({ git: true })
    await provideTestInstance({
      directory: tmp.path,
      fn: async () => {
        const run = manual()
        const abort = new AbortController()
        const { promise } = await SessionNetwork.ask({
          sessionID: SessionID.make("ses_test"),
          message: "Connection refused",
          abort: abort.signal,
        })
        const req = (await SessionNetwork.list())[0]!
        await SessionNetwork.restore({ requestID: req.id })
        abort.abort()
        await expect(promise).rejects.toBeInstanceOf(DOMException)
        run()
        expect(await SessionNetwork.list()).toHaveLength(0)
      },
    })
  })

  test("reject rejects pending request", async () => {
    await using tmp = await tmpdir({ git: true })
    await provideTestInstance({
      directory: tmp.path,
      fn: async () => {
        const { promise } = await SessionNetwork.ask({
          sessionID: SessionID.make("ses_test"),
          message: "Connection timed out",
          abort: new AbortController().signal,
        })
        const pending = await SessionNetwork.list()
        expect(pending).toHaveLength(1)
        const req = pending[0]!
        await SessionNetwork.reject({ requestID: req.id })
        await expect(promise).rejects.toBeInstanceOf(SessionNetwork.RejectedError)
      },
    })
  })

  test("aborted signal rejects without publishing asked", async () => {
    await using tmp = await tmpdir({ git: true })
    await provideTestInstance({
      directory: tmp.path,
      fn: async () => {
        const abort = new AbortController()
        const seen: string[] = []
        const offAsked = Bus.subscribe(SessionNetwork.Event.Asked, () => seen.push("asked"))
        const offRejected = Bus.subscribe(SessionNetwork.Event.Rejected, () => seen.push("rejected"))
        abort.abort()

        try {
          const { promise } = await SessionNetwork.ask({
            sessionID: SessionID.make("ses_test"),
            message: "Connection timed out",
            abort: abort.signal,
          })
          const err = await promise.catch((err) => err)

          expect(err).toBeInstanceOf(DOMException)
          expect(err.name).toBe("AbortError")
          expect(await SessionNetwork.list()).toHaveLength(0)
          expect(seen).toStrictEqual(["rejected"])
        } finally {
          offAsked()
          offRejected()
        }
      },
    })
  })

  test("local endpoints include mapped IPv6, single-label hosts, unspecified addresses, and trailing-dot localhost", () => {
    expect(URL.parse("http://[::ffff:127.0.0.1]/")?.hostname).toBe("[::ffff:7f00:1]")
    expect(SessionNetwork.local("http://[::ffff:127.0.0.1]/")).toBe(true)
    expect(SessionNetwork.local("http://[::ffff:7f00:1]/")).toBe(true)
    expect(SessionNetwork.local("http://[::ffff:192.168.1.10]/")).toBe(true)
    expect(SessionNetwork.local("http://[::ffff:c0a8:10a]/")).toBe(true)
    expect(SessionNetwork.local("http://ollama:11434")).toBe(true)
    expect(SessionNetwork.local("http://litellm:4000")).toBe(true)
    expect(SessionNetwork.local("http://0.0.0.0:11434")).toBe(true)
    expect(SessionNetwork.local("http://[::]:11434")).toBe(true)
    expect(SessionNetwork.local("http://localhost.:11434")).toBe(true)
    expect(SessionNetwork.local("https://api.openai.com/v1")).toBe(false)
    expect(SessionNetwork.local("http://192.0.2.1:1")).toBe(false)
  })

  test("ask with a local baseURL restores when the provider TCP endpoint is reachable without public probes", async () => {
    await using tmp = await tmpdir({ git: true })
    await provideTestInstance({
      directory: tmp.path,
      fn: async () => {
        const hits: string[] = []
        const orig = globalThis.fetch
        globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
          hits.push(url)
          if (url.includes("kilo.ai") || url.includes("example.com") || url.includes("cloudflare.com")) {
            throw new Error("public probe blocked")
          }
          return orig(input as RequestInfo, init)
        }) as typeof fetch

        const hold = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("ok") })
        const port = hold.port
        hold.stop(true)

        const abort = new AbortController()
        const live = { stop: () => {} }
        try {
          const { promise } = await SessionNetwork.ask({
            sessionID: SessionID.make("ses_test"),
            message: "Connection refused",
            abort: abort.signal,
            baseURL: `http://127.0.0.1:${port}`,
          })
          const done = promise.catch(() => {})

          const server = Bun.serve({ port, hostname: "127.0.0.1", fetch: () => new Response("ok") })
          live.stop = () => server.stop(true)

          const deadline = Date.now() + 12_000
          while (Date.now() < deadline) {
            if ((await SessionNetwork.list())[0]?.restored) break
            await Bun.sleep(100)
          }

          expect((await SessionNetwork.list())[0]?.restored).toBe(true)
          expect(hits.filter((url) => url.includes("kilo.ai") || url.includes("example.com") || url.includes("cloudflare.com"))).toEqual(
            [],
          )
          abort.abort()
          await done
        } finally {
          live.stop()
          abort.abort()
          globalThis.fetch = orig
        }
      },
    })
  }, 20_000)

  test("ask with a public baseURL falls back to the public probe when the provider socket is down", async () => {
    await using tmp = await tmpdir({ git: true })
    await provideTestInstance({
      directory: tmp.path,
      fn: async () => {
        const hits: string[] = []
        const orig = globalThis.fetch
        globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
          hits.push(url)
          if (url.includes("kilo.ai") || url.includes("example.com") || url.includes("cloudflare.com")) {
            return new Response("ok", { status: 200 })
          }
          return orig(input as RequestInfo, init)
        }) as typeof fetch

        const abort = new AbortController()
        try {
          const { promise } = await SessionNetwork.ask({
            sessionID: SessionID.make("ses_test"),
            message: "Connection refused",
            abort: abort.signal,
            baseURL: "http://192.0.2.1:1",
          })
          const done = promise.catch(() => {})

          const deadline = Date.now() + 15_000
          while (Date.now() < deadline) {
            if ((await SessionNetwork.list())[0]?.restored) break
            await Bun.sleep(100)
          }

          expect((await SessionNetwork.list())[0]?.restored).toBe(true)
          expect(hits.some((url) => url.includes("kilo.ai") || url.includes("example.com") || url.includes("cloudflare.com"))).toBe(
            true,
          )
          abort.abort()
          await done
        } finally {
          abort.abort()
          globalThis.fetch = orig
        }
      },
    })
  }, 20_000)

  test("ask with a local baseURL does not fall back to the public probe while the provider is down", async () => {
    await using tmp = await tmpdir({ git: true })
    await provideTestInstance({
      directory: tmp.path,
      fn: async () => {
        const hits: string[] = []
        const orig = globalThis.fetch
        globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
          hits.push(url)
          if (url.includes("kilo.ai") || url.includes("example.com") || url.includes("cloudflare.com")) {
            return new Response("ok", { status: 200 })
          }
          return orig(input as RequestInfo, init)
        }) as typeof fetch

        const hold = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("ok") })
        const port = hold.port
        hold.stop(true)

        const abort = new AbortController()
        try {
          const { promise } = await SessionNetwork.ask({
            sessionID: SessionID.make("ses_test"),
            message: "Connection refused",
            abort: abort.signal,
            baseURL: `http://127.0.0.1:${port}`,
          })
          const done = promise.catch(() => {})

          await Bun.sleep(4_000)
          expect((await SessionNetwork.list())[0]?.restored).toBe(false)
          expect(hits.filter((url) => url.includes("kilo.ai") || url.includes("example.com") || url.includes("cloudflare.com"))).toEqual(
            [],
          )
          abort.abort()
          await done
        } finally {
          abort.abort()
          globalThis.fetch = orig
        }
      },
    })
  }, 15_000)

  test("abort during pending ask rejects with AbortError and cleans up", async () => {
    await using tmp = await tmpdir({ git: true })
    await provideTestInstance({
      directory: tmp.path,
      fn: async () => {
        const abort = new AbortController()
        const { promise } = await SessionNetwork.ask({
          sessionID: SessionID.make("ses_test"),
          message: "Connection refused",
          abort: abort.signal,
        })
        // wait for the ask to register
        const list = await SessionNetwork.list()
        expect(list).toHaveLength(1)

        // abort while waiting
        abort.abort()
        const err = await promise.catch((e: unknown) => e)
        expect(err).toBeInstanceOf(DOMException)
        expect((err as DOMException).name).toBe("AbortError")

        // pending entry should be cleaned up
        expect(await SessionNetwork.list()).toHaveLength(0)
      },
    })
  })
})
