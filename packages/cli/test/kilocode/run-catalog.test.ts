import { expect, test } from "bun:test"
import { OpenCode } from "@opencode/client/promise"
import { waitForRunCatalog } from "../../src/kilocode/run-catalog"

const target = { providerID: "kilo", id: "openai/example" }
const directory = "/project/test"
const signal = new AbortController().signal

function catalog(respond: (request: Request) => Promise<Response> | Response) {
  const request = async (url: RequestInfo | URL, init?: RequestInit) => respond(new Request(url, init))
  return OpenCode.make({ baseUrl: "http://localhost", fetch: Object.assign(request, { preconnect: fetch.preconnect }) })
}

test("a partial catalog with the same ID under a different provider does not admit the run", async () => {
  const snapshots = [[{ ...target, providerID: "other" }], [target]]
  const client = catalog((request) => {
    expect(request.method).toBe("GET")
    expect(new URL(request.url).searchParams.get("location[directory]")).toBe(directory)
    return Response.json({ data: snapshots.shift() })
  })
  await waitForRunCatalog(client, directory, target, signal)
  expect(snapshots).toHaveLength(0)
})

test("uses the location default when the session has no explicit model", async () => {
  const paths: string[] = []
  const client = catalog((request) => {
    const path = new URL(request.url).pathname
    paths.push(path)
    if (path.startsWith("/api/rpc/")) return Response.json({ output: { failure: null } })
    return Response.json({ data: paths.filter((item) => item.startsWith("/api/model")).length > 1 ? target : null })
  })
  await waitForRunCatalog(client, directory, undefined, signal)
  // Between reads the run also asks the Gateway whether KILO_API_KEY was refused.
  expect(paths.filter((path) => path.startsWith("/api/model"))).toEqual(["/api/model/default", "/api/model/default"])
})

test("a warm catalog only needs one read", async () => {
  let reads = 0
  const client = catalog(() => {
    reads++
    return Response.json({ data: [target] })
  })
  await waitForRunCatalog(client, directory, target, signal)
  expect(reads).toBe(1)
})

test("a stalled catalog read respects the deadline and caller cancellation", async () => {
  const client = catalog(
    (request) =>
      new Promise<Response>((_, reject) => {
        request.signal.addEventListener("abort", () => reject(request.signal.reason), { once: true })
      }),
  )
  await expect(waitForRunCatalog(client, directory, target, signal, 10)).rejects.toThrow("No prompt was sent")
  const cancel = new AbortController()
  const waiting = waitForRunCatalog(client, directory, target, cancel.signal)
  cancel.abort(new Error("run interrupted"))
  await expect(waiting).rejects.toThrow("run interrupted")
})

test("a catalog failure caused by KILO_API_KEY ends the wait at once with its message", async () => {
  const paths: string[] = []
  const client = catalog((request) => {
    const path = new URL(request.url).pathname
    paths.push(path)
    if (path === "/api/rpc/kilocode.gateway/catalog.status")
      return Response.json({ output: { failure: { kind: "unauthorized", status: 401, credential: "key" } } })
    if (path === "/api/rpc/kilocode.gateway/models")
      return Response.json(
        { type: "failed", message: "Kilo API key from KILO_API_KEY (kilo_pat_…AB12) was rejected: invalid_token.", data: { kind: "unauthorized", status: 401, credential: "key" } },
        { status: 500 },
      )
    return Response.json({ data: [] })
  })
  const started = Date.now()
  await expect(waitForRunCatalog(client, directory, target, signal, 30_000)).rejects.toThrow(
    "No prompt was sent. Kilo API key from KILO_API_KEY (kilo_pat_…AB12) was rejected: invalid_token.",
  )
  expect(Date.now() - started).toBeLessThan(5_000)
  // The run actually polled the catalog and asked the Gateway why it was empty.
  expect(paths).toContain("/api/model")
  expect(paths).toContain("/api/rpc/kilocode.gateway/catalog.status")
})

test("a catalog failure that can clear (network) keeps waiting until the model appears", async () => {
  let reads = 0
  const client = catalog((request) => {
    if (new URL(request.url).pathname === "/api/rpc/kilocode.gateway/catalog.status")
      return Response.json({ output: { failure: { kind: "network" } } })
    return Response.json({ data: ++reads > 2 ? [target] : [] })
  })
  await waitForRunCatalog(client, directory, target, signal, 30_000)
  expect(reads).toBe(3)
})
