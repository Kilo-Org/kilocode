import { expect, test } from "bun:test"
import { directFetch, loopbackUrl } from "@/kilocode/cli/cmd/tui/local-transport"

test("a wildcard listener authority becomes its loopback authority", () => {
  // Account mutations require a loopback Host/socket pair, which a wildcard bind cannot produce.
  expect(loopbackUrl("http://0.0.0.0:4321")).toBe("http://127.0.0.1:4321")
  expect(loopbackUrl("http://[::]:4321")).toBe("http://[::1]:4321")
  // A concrete bind already matches the accepted socket, so it is left untouched.
  expect(loopbackUrl("http://127.0.0.1:4321")).toBe("http://127.0.0.1:4321")
  expect(loopbackUrl("http://localhost:4321")).toBe("http://localhost:4321")
  expect(loopbackUrl("http://192.168.1.10:4321")).toBe("http://192.168.1.10:4321")
})

test("the private listener fetch connects directly instead of through a proxy", async () => {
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
    // credentials can never be forwarded to an ambient proxy.
    expect(calls[0]?.init).toMatchObject({ proxy: false, headers: { authorization: "Basic fixture" } })
  } finally {
    globalThis.fetch = original
  }
})
