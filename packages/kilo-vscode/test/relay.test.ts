import { describe, expect, spyOn, test } from "bun:test"
import { bridge } from "../src/relay"
import type { ToHost, ToWebview } from "../src/protocol"
import { transport } from "../webview-ui/src/v2/transport"

// Connects the webview transport to the host bridge in one process, with `server` as the upstream fetch.
function pair(server: (request: Request) => Response | Promise<Response>) {
  const seen: Request[] = []
  const host = bridge({
    target: async () => ({ url: "http://server", authorization: "Basic test" }),
    post: (message) => queueMicrotask(() => web.receive(message)),
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init)
      seen.push(request.clone())
      return server(request)
    }) as typeof fetch,
  })
  const web = transport((message) => queueMicrotask(() => host.receive(message)))
  return { fetch: web.fetch, seen }
}

describe("bridge", () => {
  test("sends method, path, body and the host credential", async () => {
    const link = pair(async (request) => Response.json({ echo: await request.json() }, { status: 201 }))
    const response = await link.fetch("http://kilo.invalid/api/session?limit=5", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "a" }),
    })
    expect(response.status).toBe(201)
    expect(await response.json()).toEqual({ echo: { title: "a" } })
    expect(link.seen[0].url).toBe("http://server/api/session?limit=5")
    expect(link.seen[0].method).toBe("POST")
    expect(link.seen[0].headers.get("authorization")).toBe("Basic test")
  })

  test("streams a response chunk by chunk", async () => {
    const gate = Promise.withResolvers<void>()
    const link = pair(
      () =>
        new Response(
          new ReadableStream({
            async start(controller) {
              controller.enqueue(new TextEncoder().encode("data: 1\n\n"))
              await gate.promise
              controller.enqueue(new TextEncoder().encode("data: 2\n\n"))
              controller.close()
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        ),
    )
    const response = await link.fetch("http://kilo.invalid/api/event")
    const reader = response.body!.getReader()
    const first = await reader.read()
    expect(new TextDecoder().decode(first.value)).toBe("data: 1\n\n")
    gate.resolve()
    const second = await reader.read()
    expect(new TextDecoder().decode(second.value)).toBe("data: 2\n\n")
    expect((await reader.read()).done).toBe(true)
  })

  test("aborting the request aborts the server request", async () => {
    const aborted = Promise.withResolvers<void>()
    const link = pair((request) => {
      request.signal.addEventListener("abort", () => aborted.resolve())
      return new Response(new ReadableStream({ start: (controller) => controller.enqueue(new Uint8Array([1])) }))
    })
    const abort = new AbortController()
    const response = await link.fetch("http://kilo.invalid/api/event", { signal: abort.signal })
    const reader = response.body!.getReader()
    await reader.read()
    abort.abort()
    await aborted.promise
    await expect(reader.read()).rejects.toThrow()
  })

  test("starts the guided connect deadline only after detachment", async () => {
    const expiry = new AbortController()
    const timer = spyOn(AbortSignal, "timeout").mockReturnValue(expiry.signal)
    const dispatched = Promise.withResolvers<AbortSignal>()
    const aborted = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<Response>()
    const messages: ToWebview[] = []
    const host = bridge({
      releaseProfileReconnect: true,
      target: async () => ({ url: "http://127.0.0.1:4096", authorization: "Basic test" }),
      post: (message) => messages.push(message),
      fetch: (async (_input, init) => {
        const signal = init?.signal
        if (!signal) throw new Error("Expected the connect's lifetime signal")
        signal.addEventListener("abort", () => aborted.resolve(), { once: true })
        dispatched.resolve(signal)
        return finish.promise
      }) as typeof fetch,
    })
    try {
      host.receive({
        type: "fetch",
        id: 1,
        method: "POST",
        path: "/api/integration/kilo/connect/oauth",
        headers: [],
        body: JSON.stringify({ methodID: "device", reconnect: true }),
      })
      const upstream = await dispatched.promise
      expect(timer).not.toHaveBeenCalled()
      expect(upstream.aborted).toBe(false)
      host.dispose()
      expect(timer).toHaveBeenCalledTimes(1)
      expect(timer).toHaveBeenCalledWith(15_000)
      expect(upstream.aborted).toBe(false)
      expiry.abort()
      await aborted.promise
      expect(upstream.aborted).toBe(true)
      expect(messages).toEqual([])
    } finally {
      host.dispose()
      expiry.abort()
      finish.resolve(new Response(null, { status: 503 }))
      timer.mockRestore()
    }
  })

  test("reports a failed server request as a fetch error", async () => {
    const host = bridge({
      target: () => Promise.reject(new Error("server did not start")),
      post: (message) => queueMicrotask(() => web.receive(message)),
    })
    const web = transport((message: ToHost) => queueMicrotask(() => host.receive(message)))
    await expect(web.fetch("http://kilo.invalid/api/info")).rejects.toThrow("server did not start")
  })

  test("refuses paths that leave the server origin, so the credential stays with the server", async () => {
    const calls: string[] = []
    for (const path of ["@evil.com/x", "//evil.com/x"]) {
      const done = Promise.withResolvers<ToWebview>()
      const host = bridge({
        target: async () => ({ url: "http://127.0.0.1:4096", authorization: "Basic test" }),
        post: (message) => done.resolve(message),
        fetch: (async (input: RequestInfo | URL) => {
          calls.push(String(input))
          return new Response("leaked")
        }) as typeof fetch,
      })
      host.receive({ type: "fetch", id: 1, path, method: "GET", headers: [] })
      expect(await done.promise).toMatchObject({ type: "error", id: 1 })
    }
    expect(calls).toEqual([])
  })

  test("normalizes the path without treating it as a host when routing to a session owner", async () => {
    const seen = Promise.withResolvers<Request>()
    const host = bridge({
      target: async () => ({ url: "http://window", authorization: "Basic window" }),
      route: async () => ({ url: "http://owner", authorization: "Basic owner" }),
      post: () => {},
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        seen.resolve(new Request(input, init))
        return new Response(null, { status: 204 })
      }) as typeof fetch,
    })
    host.receive({ type: "fetch", id: 1, path: "/path/..//other-host?test=1", method: "GET", headers: [] })
    const request = await seen.promise
    expect(request.url).toBe("http://owner//other-host?test=1")
    expect(request.headers.get("authorization")).toBe("Basic owner")
  })

  test("opens web links only", () => {
    const opened: string[] = []
    const host = bridge({
      target: async () => ({ url: "http://server", authorization: "Basic test" }),
      post: () => {},
      open: (url) => opened.push(url),
    })
    for (const url of [
      "https://kilo.ai/a",
      "http://localhost:3000",
      "file:///etc/hosts",
      "command:workbench.action.quit",
      "x",
    ])
      host.receive({ type: "open", url })
    expect(opened).toEqual(["https://kilo.ai/a", "http://localhost:3000"])
  })

  test("passes shift-click as a request for the system browser", () => {
    const opened: Array<[string, boolean]> = []
    const host = bridge({
      target: async () => ({ url: "http://server", authorization: "Basic test" }),
      post: () => {},
      open: (url, external) => opened.push([url, external]),
    })
    host.receive({ type: "open", url: "https://kilo.ai/a", external: true })
    host.receive({ type: "open", url: "https://kilo.ai/b" })
    expect(opened).toEqual([
      ["https://kilo.ai/a", true],
      ["https://kilo.ai/b", false],
    ])
  })

  test("ignores messages for unknown requests", () => {
    const web = transport(() => {})
    const stray: ToWebview = { type: "chunk", id: 99, data: new Uint8Array() }
    expect(() => web.receive(stray)).not.toThrow()
  })

  test("tracks cleanup per exact attempt when guided replies arrive out of order", async () => {
    const pending: Array<PromiseWithResolvers<Response>> = []
    const ended = new Map<number, PromiseWithResolvers<void>>()
    const both = Promise.withResolvers<void>()
    const released = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
    const deleted: string[] = []
    let releases = 0
    const host = bridge({
      releaseProfileReconnect: true,
      target: async () => ({ url: "http://127.0.0.1:4096", authorization: "Basic test" }),
      post: (message) => {
        if (message.type === "end" || message.type === "error") ended.get(message.id)?.resolve()
      },
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(input, init)
        if (request.method === "POST") {
          const response = Promise.withResolvers<Response>()
          pending.push(response)
          if (pending.length === 2) both.resolve()
          return response.promise
        }
        if (request.method === "DELETE") {
          deleted.push(new URL(request.url).pathname)
          released[releases++]?.resolve()
          return new Response(null, { status: 204 })
        }
        return new Response(null, { status: 404 })
      }) as typeof fetch,
    })
    const connect = (id: number) => {
      ended.set(id, Promise.withResolvers())
      host.receive({
        type: "fetch",
        id,
        method: "POST",
        path: "/api/integration/kilo/connect/oauth",
        headers: [],
        body: JSON.stringify({ methodID: "device", reconnect: true }),
      })
    }
    connect(1)
    connect(2)
    await both.promise
    // The newer reply lands first; the older one must not overwrite its cleanup hold.
    pending[1].resolve(Response.json({ data: { attemptID: "newer" } }))
    await ended.get(2)!.promise
    pending[0].resolve(Response.json({ data: { attemptID: "older" } }))
    await ended.get(1)!.promise
    host.dispose()
    await Promise.all(released.map((waiter) => waiter.promise))
    expect(deleted.sort()).toEqual([
      "/api/integration/kilo/connect/oauth/newer",
      "/api/integration/kilo/connect/oauth/older",
    ])
  })

  test("retires a completed exact attempt but keeps an expired one until released", async () => {
    const pending: Array<PromiseWithResolvers<Response>> = []
    const ended = new Map<number, PromiseWithResolvers<void>>()
    const both = Promise.withResolvers<void>()
    const released = Promise.withResolvers<void>()
    const deleted: string[] = []
    const host = bridge({
      releaseProfileReconnect: true,
      target: async () => ({ url: "http://127.0.0.1:4096", authorization: "Basic test" }),
      post: (message) => {
        if (message.type === "end" || message.type === "error") ended.get(message.id)?.resolve()
      },
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(input, init)
        if (request.method === "POST" && request.url.endsWith("/connect/oauth")) {
          const response = Promise.withResolvers<Response>()
          pending.push(response)
          if (pending.length === 2) both.resolve()
          return response.promise
        }
        if (request.method === "GET") {
          const status = new URL(request.url).pathname.endsWith("/done") ? "complete" : "expired"
          return Response.json({ data: { status, time: { created: 0, expires: 0 } } })
        }
        if (request.method === "DELETE") {
          deleted.push(new URL(request.url).pathname)
          released.resolve()
          return new Response(null, { status: 204 })
        }
        return new Response(null, { status: 404 })
      }) as typeof fetch,
    })
    const wait = (id: number) => {
      const done = Promise.withResolvers<void>()
      ended.set(id, done)
      return done.promise
    }
    const connect = (id: number) => {
      const done = wait(id)
      host.receive({
        type: "fetch",
        id,
        method: "POST",
        path: "/api/integration/kilo/connect/oauth",
        headers: [],
        body: JSON.stringify({ methodID: "device", reconnect: true }),
      })
      return done
    }
    const status = (id: number, attemptID: string) => {
      const done = wait(id)
      host.receive({ type: "fetch", id, method: "GET", path: `/api/integration/kilo/connect/oauth/${attemptID}`, headers: [] })
      return done
    }
    const first = connect(1)
    const second = connect(2)
    await both.promise
    pending[0].resolve(Response.json({ data: { attemptID: "done" } }))
    pending[1].resolve(Response.json({ data: { attemptID: "stale" } }))
    await Promise.all([first, second])
    await status(3, "done")
    await status(4, "stale")
    host.dispose()
    await released.promise
    expect(deleted).toEqual(["/api/integration/kilo/connect/oauth/stale"])
  })
})
