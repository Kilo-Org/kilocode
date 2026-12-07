import { expect, test } from "bun:test"
import { directFetch, isLoopbackHost, isLoopbackUrl, loopbackCapableBind, loopbackUrl } from "@/kilocode/cli/cmd/tui/local-transport"

test("a wildcard listener authority becomes its loopback authority", () => {
  // Account mutations require a loopback Host/socket pair, which a wildcard bind cannot produce.
  expect(loopbackUrl("http://0.0.0.0:4321")).toBe("http://127.0.0.1:4321")
  expect(loopbackUrl("http://[::]:4321")).toBe("http://[::1]:4321")
  // A concrete loopback bind already matches the accepted socket, so it is left untouched.
  expect(loopbackUrl("http://127.0.0.1:4321")).toBe("http://127.0.0.1:4321")
  expect(loopbackUrl("http://localhost:4321")).toBe("http://localhost:4321")
})

test("only a wildcard or loopback bind can host managed sign-in", () => {
  // Wildcards reach loopback through their loopback authority.
  expect(loopbackCapableBind("0.0.0.0")).toBe(true)
  expect(loopbackCapableBind("::")).toBe(true)
  expect(loopbackCapableBind("[::]")).toBe(true)
  // Loopback binds are loopback by definition.
  expect(loopbackCapableBind("127.0.0.1")).toBe(true)
  expect(loopbackCapableBind("127.10.20.30")).toBe(true)
  expect(loopbackCapableBind("localhost")).toBe(true)
  expect(loopbackCapableBind("::1")).toBe(true)
  expect(loopbackCapableBind("[::1]")).toBe(true)
  // A concrete non-loopback address can never satisfy the account peer check.
  expect(loopbackCapableBind("192.168.1.10")).toBe(false)
  expect(loopbackCapableBind("10.0.0.5")).toBe(false)
  expect(loopbackCapableBind("build.internal")).toBe(false)
  expect(loopbackCapableBind("")).toBe(false)
})

test("loopback hosts and the account server URL are recognized", () => {
  for (const host of ["127.0.0.1", "127.10.20.30", "localhost", "::1", "[::1]"]) {
    expect(isLoopbackHost(host), host).toBe(true)
  }
  for (const host of ["0.0.0.0", "::", "192.168.1.10", "kilo.example.com", ""]) {
    expect(isLoopbackHost(host), host).toBe(false)
  }
  // An attached TUI must decide from the endpoint it talks to, not from a bind option.
  expect(isLoopbackUrl("http://127.0.0.1:4096")).toBe(true)
  expect(isLoopbackUrl("http://localhost:4096/x")).toBe(true)
  expect(isLoopbackUrl("http://[::1]:4096")).toBe(true)
  expect(isLoopbackUrl("http://192.168.1.10:4096")).toBe(false)
  expect(isLoopbackUrl("https://kilo.example.com")).toBe(false)
  expect(isLoopbackUrl("not a url")).toBe(false)
})

test("the private listener fetch connects directly with the SDK's long-request options", async () => {
  const original = globalThis.fetch
  const calls: { input: RequestInfo | URL; init?: RequestInit }[] = []
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ input, init })
    return Promise.resolve(new Response("ok"))
  }) as typeof fetch
  try {
    const response = await directFetch("http://127.0.0.1:4321/provider", {
      headers: { authorization: "Basic fixture" },
    })
    expect(await response.text()).toBe("ok")
    expect(calls).toHaveLength(1)
    // Bun's per-request `proxy: false` ignores HTTP_PROXY/HTTPS_PROXY, so the worker's Basic
    // credentials can never be forwarded to an ambient proxy. `timeout: false` and
    // `duplex: "half"` repeat the SDK's stock wrapper for pending device enrollment and streams.
    expect(calls[0]?.init).toMatchObject({
      proxy: false,
      timeout: false,
      duplex: "half",
      headers: { authorization: "Basic fixture" },
    })
  } finally {
    globalThis.fetch = original
  }
})
