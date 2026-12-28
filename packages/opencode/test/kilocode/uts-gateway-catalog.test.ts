import { expect, spyOn, test } from "bun:test"
import { chmod, mkdtemp, readdir, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { APICallError } from "ai"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import type { Provider } from "../../src/provider/provider"
import { serveAccount, type AccountRead } from "../../src/kilocode/account/serve"
import { AccountError, GatewayReauthorizationRequired } from "../../src/kilocode/account/uts"
import {
  invalidateCatalog,
  languageModel,
  modelVersion,
  readCatalog,
  recordAnonymous,
} from "../../src/kilocode/provider/uts-gateway"

const linux = process.platform === "linux" ? test : test.skip

const state = { state: "signed_in", version: "fixture-version", displayName: "Fixture" } as const
const wireModel = {
  id: "fixture/model",
  name: "Fixture",
  context_length: 100_000,
  max_completion_tokens: 4096,
  supported_parameters: ["tools"],
}

test("keeps the same model inventory when a managed Gateway catalog refresh is unchanged", async () => {
  const read = spyOn(serveAccount, "read").mockResolvedValue({
    state,
    profile: { email: "fixture@example.invalid", name: null },
  })
  const realNow = Date.now
  let now = realNow()
  const clock = spyOn(Date, "now").mockImplementation(() => now)
  let model = wireModel
  const gateway = spyOn(serveAccount, "gateway").mockImplementation(async () => Response.json({ data: [model] }))
  try {
    const original = await readCatalog()
    expect(original?.status).toBe("managed")
    now += 60_001
    const same = await readCatalog()
    expect(gateway).toHaveBeenCalledTimes(2)
    expect(same?.status === "managed" && original?.status === "managed" && same.models === original.models).toBe(true)
    now += 60_001
    model = { ...wireModel, name: "Changed" }
    const changed = await readCatalog()
    expect(changed?.status === "managed" && changed.models[wireModel.id]?.name).toBe("Changed")
  } finally {
    invalidateCatalog()
    clock.mockRestore()
    gateway.mockRestore()
    read.mockRestore()
  }
})

test("a transient Gateway 503 or timeout keeps the last valid models and a later refresh replaces them", async () => {
  const read = spyOn(serveAccount, "read").mockResolvedValue({
    state,
    profile: { email: "fixture@example.invalid", name: null },
  })
  const realNow = Date.now
  let now = realNow()
  const clock = spyOn(Date, "now").mockImplementation(() => now)
  let fault: "503" | "timeout" | undefined
  let model = wireModel
  const gateway = spyOn(serveAccount, "gateway").mockImplementation(async () => {
    if (fault === "timeout") throw new DOMException("The operation timed out.", "TimeoutError")
    return fault === "503" ? new Response(null, { status: 503 }) : Response.json({ data: [model] })
  })
  try {
    const original = await readCatalog()
    if (original?.status !== "managed") throw new Error("Missing managed catalog")
    fault = "503"
    now += 60_001
    const stale = await readCatalog()
    expect(stale?.status === "managed" && stale.models).toEqual(original.models)
    expect(gateway).toHaveBeenCalledTimes(2)

    fault = "timeout"
    now += 30_001
    const timedOut = await readCatalog()
    expect(timedOut?.status === "managed" && timedOut.models).toEqual(original.models)
    expect(gateway).toHaveBeenCalledTimes(3)

    // The stale catalog is retried well before the normal refresh interval.
    fault = undefined
    model = { ...wireModel, name: "Recovered" }
    now += 30_001
    const recovered = await readCatalog()
    expect(gateway).toHaveBeenCalledTimes(4)
    expect(recovered?.status === "managed" && recovered.models[wireModel.id]?.name).toBe("Recovered")
  } finally {
    invalidateCatalog()
    clock.mockRestore()
    gateway.mockRestore()
    read.mockRestore()
  }
})

linux("a restarted process serves its private catalog snapshot through a Gateway outage", async () => {
  const root = await mkdtemp(join(tmpdir(), "kilo-catalog-snapshot-"))
  const prior = process.env.XDG_DATA_HOME
  process.env.XDG_DATA_HOME = root
  const read = spyOn(serveAccount, "read").mockResolvedValue({
    state,
    profile: { email: "fixture@example.invalid", name: null },
  })
  const identity = spyOn(serveAccount, "identity").mockReturnValue({ subject: "fixture-subject", organization: null })
  let failing = false
  // Kilo runtime fields beyond the shared catalog schema must survive the snapshot.
  const rich = { ...wireModel, description: "Fixture description", hasUserByokAvailable: true }
  const gateway = spyOn(serveAccount, "gateway").mockImplementation(async () =>
    failing ? new Response(null, { status: 503 }) : Response.json({ data: [rich] }),
  )
  try {
    const original = await readCatalog()
    if (original?.status !== "managed") throw new Error("Missing managed catalog")
    const dir = join(root, "kilo-uts", "catalog")
    const [file] = await readdir(dir)
    if (!file) throw new Error("Missing catalog snapshot")
    expect((await stat(join(dir, file))).mode & 0o777).toBe(0o600)

    // A restart forgets the in-memory catalog; the snapshot still belongs to the same account and organization.
    invalidateCatalog()
    failing = true
    const restored = await readCatalog()
    expect(restored?.status === "managed" && restored.models).toEqual(JSON.parse(JSON.stringify(original.models)))
    expect(restored?.status === "managed" && restored.models[wireModel.id]).toMatchObject({
      options: { description: "Fixture description" },
      hasUserByokAvailable: true,
    })

    // Another organization of the same account never receives this snapshot.
    invalidateCatalog()
    identity.mockReturnValue({ subject: "fixture-subject", organization: crypto.randomUUID() })
    expect((await readCatalog())?.status).toBe("unavailable")
  } finally {
    invalidateCatalog()
    gateway.mockRestore()
    identity.mockRestore()
    read.mockRestore()
    if (prior === undefined) delete process.env.XDG_DATA_HOME
    else process.env.XDG_DATA_HOME = prior
    await rm(root, { recursive: true, force: true })
  }
})

test("reload rejects an older catalog response and keeps an authoritative empty result", async () => {
  const read = spyOn(serveAccount, "read").mockResolvedValue({
    state,
    profile: { email: "fixture@example.invalid", name: null },
  })
  const started = Promise.withResolvers<void>()
  const response = Promise.withResolvers<Response>()
  const gateway = spyOn(serveAccount, "gateway")
    .mockImplementationOnce(() => {
      started.resolve()
      return response.promise
    })
    .mockResolvedValue(Response.json({ data: [] }))
  try {
    const prior = readCatalog()
    await started.promise
    invalidateCatalog()
    const empty = await readCatalog()
    expect(empty).toEqual({ status: "managed", stamp: state.version, models: {} })
    response.resolve(Response.json({ data: [wireModel] }))
    expect(await prior).toBeUndefined()
    expect(await readCatalog()).toBe(empty)
    expect(gateway).toHaveBeenCalledTimes(2)
  } finally {
    response.resolve(Response.json({ data: [] }))
    invalidateCatalog()
    gateway.mockRestore()
    read.mockRestore()
  }
})

function env(values: Record<string, string | undefined>) {
  const prior = Object.fromEntries(Object.keys(values).map((k) => [k, process.env[k]]))
  for (const [k, v] of Object.entries(values)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  return () => {
    for (const [k, v] of Object.entries(prior)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
}

test("signed-out users load and cache the anonymous public catalog with transient outage fallback", async () => {
  const headers: Array<{ auth: string | null; org: string | null }> = []
  let fault: "503" | undefined
  let name = "Auto Free"
  using server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      headers.push({ auth: req.headers.get("authorization"), org: req.headers.get("x-kilocode-organizationid") })
      if (fault === "503") return new Response(null, { status: 503 })
      return Response.json({
        data: [{ ...wireModel, id: "kilo-auto/free", name }],
      })
    },
  })
  const restore = env({
    KILO_CLI_UTS_ENVIRONMENT: "development",
    KILO_CLI_UTS_DEV_GATEWAY: new URL("/api/v1", server.url).href,
  })
  const read = spyOn(serveAccount, "read").mockResolvedValue({ state: { state: "signed_out" } })
  const realNow = Date.now
  let now = realNow()
  const clock = spyOn(Date, "now").mockImplementation(() => now)
  try {
    invalidateCatalog()
    const first = await readCatalog()
    expect(first?.status).toBe("anonymous")
    if (first?.status !== "anonymous") throw new Error("Expected anonymous catalog")
    expect(first.models["kilo-auto/free"]?.name).toBe("Auto Free")
    expect(headers).toEqual([{ auth: null, org: null }])

    // Unchanged refresh preserves object identity so InstanceState is not needlessly invalidated.
    now += 60_001
    const same = await readCatalog()
    expect(same).toBe(first)
    expect(headers).toHaveLength(2)

    // Transient 503 keeps the last valid anonymous catalog.
    fault = "503"
    now += 60_001
    const stale = await readCatalog()
    expect(stale).toBe(first)

    // Recovery picks up updated models.
    fault = undefined
    name = "Auto Free Updated"
    now += 30_001
    const recovered = await readCatalog()
    expect(recovered?.status === "anonymous" && recovered.models["kilo-auto/free"]?.name).toBe("Auto Free Updated")
  } finally {
    invalidateCatalog()
    clock.mockRestore()
    read.mockRestore()
    restore()
  }
})

test("pending, failed, and refused accounts never fall back to the anonymous catalog", async () => {
  let calls = 0
  using server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      calls++
      return Response.json({ data: [{ ...wireModel, id: "kilo-auto/free" }] })
    },
  })
  const restore = env({
    KILO_CLI_UTS_ENVIRONMENT: "development",
    KILO_CLI_UTS_DEV_GATEWAY: new URL("/api/v1", server.url).href,
  })
  const read = spyOn(serveAccount, "read")
  const gateway = spyOn(serveAccount, "gateway").mockRejectedValue(new GatewayReauthorizationRequired())
  try {
    for (const current of [
      { state: "pending" as const },
      { state: "failed" as const, reason: "inactive" as const },
      { state: "failed" as const, reason: "revocation_pending" as const },
      { state: "failed" as const, reason: "store_inconsistent" as const },
    ]) {
      invalidateCatalog()
      read.mockResolvedValue({ state: current })
      const result = await readCatalog()
      expect(result?.status).toBe("unavailable")
      if (result?.status === "unavailable") expect(result.failure).toBeDefined()
    }
    invalidateCatalog()
    read.mockResolvedValue({ state, profile: { email: "fixture@example.invalid", name: null } })
    const refused = await readCatalog()
    expect(refused?.status).toBe("unavailable")
    if (refused?.status === "unavailable") expect(refused.failure).toEqual({ kind: "unauthorized" })
    expect(calls).toBe(0)
  } finally {
    invalidateCatalog()
    gateway.mockRestore()
    read.mockRestore()
    restore()
  }
})

test("in-flight anonymous catalog is dropped when the user signs in before it settles", async () => {
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  using server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch() {
      started.resolve()
      await release.promise
      return Response.json({ data: [{ ...wireModel, id: "kilo-auto/free" }] })
    },
  })
  const restore = env({
    KILO_CLI_UTS_ENVIRONMENT: "development",
    KILO_CLI_UTS_DEV_GATEWAY: new URL("/api/v1", server.url).href,
  })
  const read = spyOn(serveAccount, "read").mockResolvedValue({ state: { state: "signed_out" } })
  try {
    invalidateCatalog()
    const inflight = readCatalog()
    await started.promise
    read.mockResolvedValue({ state, profile: { email: "fixture@example.invalid", name: null } })
    release.resolve()
    expect(await inflight).toBeUndefined()
  } finally {
    release.resolve()
    invalidateCatalog()
    read.mockRestore()
    restore()
  }
})

test("anonymous catalog discards fallback after 403 refusal and honors Retry-After on 429", async () => {
  let code = 200
  let retryAfter = "60"
  let calls = 0
  using server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      calls++
      if (code === 403) return new Response(null, { status: 403 })
      if (code === 503) return new Response(null, { status: 503 })
      if (code === 429) return new Response(null, { status: 429, headers: { "retry-after": retryAfter } })
      return Response.json({ data: [{ ...wireModel, id: "kilo-auto/free" }] })
    },
  })
  const restore = env({
    KILO_CLI_UTS_ENVIRONMENT: "development",
    KILO_CLI_UTS_DEV_GATEWAY: new URL("/api/v1", server.url).href,
  })
  const read = spyOn(serveAccount, "read").mockResolvedValue({ state: { state: "signed_out" } })
  const realNow = Date.now
  let now = realNow()
  const clock = spyOn(Date, "now").mockImplementation(() => now)
  try {
    invalidateCatalog()
    expect((await readCatalog())?.status).toBe("anonymous")
    code = 403
    now += 60_001
    const denied = await readCatalog()
    expect(denied?.status).toBe("unavailable")
    if (denied?.status === "unavailable") expect(denied.failure).toEqual({ kind: "unauthorized", status: 403 })

    // A later 503 must not resurrect the pre-refusal fallback.
    code = 503
    now += 1_001
    const afterDenied = await readCatalog()
    expect(afterDenied?.status).toBe("unavailable")

    // HTTP 429 with Retry-After: 60 caches the failure for the requested window.
    code = 429
    now += 1_001
    const limited = await readCatalog()
    expect(limited?.status).toBe("unavailable")
    const count = calls
    now += 30_000
    await readCatalog()
    expect(calls).toBe(count)
    now += 31_000
    await readCatalog()
    expect(calls).toBe(count + 1)

    // Oversized Retry-After values are clamped to MAX_RETRY_AFTER_SECONDS (600s).
    retryAfter = "2592000"
    now += 61_000
    await readCatalog()
    const clampedCount = calls
    now += 599_000
    await readCatalog()
    expect(calls).toBe(clampedCount)
    now += 2_000
    await readCatalog()
    expect(calls).toBe(clampedCount + 1)
  } finally {
    invalidateCatalog()
    clock.mockRestore()
    read.mockRestore()
    restore()
  }
})

test("anonymous catalog keeps stale models when response body reading times out", async () => {
  const restore = env({
    KILO_CLI_UTS_ENVIRONMENT: "development",
    KILO_CLI_UTS_DEV_GATEWAY: "http://127.0.0.1:3010/api/v1",
  })
  const read = spyOn(serveAccount, "read").mockResolvedValue({ state: { state: "signed_out" } })
  const realNow = Date.now
  let now = realNow()
  const clock = spyOn(Date, "now").mockImplementation(() => now)
  let stall = false
  const net = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      async () => {
        if (!stall) return Response.json({ data: [{ ...wireModel, id: "kilo-auto/free" }] })
        const res = new Response("", { status: 200, headers: { "content-type": "application/json" } })
        res.text = async () => {
          throw new DOMException("The operation timed out.", "TimeoutError")
        }
        return res
      },
      { preconnect: globalThis.fetch.preconnect },
    ),
  )
  try {
    invalidateCatalog()
    const first = await readCatalog()
    expect(first?.status).toBe("anonymous")
    stall = true
    now += 60_001
    const kept = await readCatalog()
    expect(kept).toBe(first)
  } finally {
    invalidateCatalog()
    net.mockRestore()
    clock.mockRestore()
    read.mockRestore()
    restore()
  }
})

test("anonymous catalog refuses when KILO_ORG_ID or window organization requires authentication", async () => {
  let calls = 0
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  using server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch() {
      calls++
      entered.resolve()
      await release.promise
      return Response.json({ data: [{ ...wireModel, id: "kilo-auto/free" }] })
    },
  })
  const restore = env({
    KILO_CLI_UTS_ENVIRONMENT: "development",
    KILO_CLI_UTS_DEV_GATEWAY: new URL("/api/v1", server.url).href,
    KILO_ORG_ID: crypto.randomUUID(),
  })
  const read = spyOn(serveAccount, "read").mockResolvedValue({ state: { state: "signed_out" } })
  const winOrg = spyOn(serveAccount, "windowOrganization")
  try {
    invalidateCatalog()
    const result = await readCatalog()
    expect(result?.status).toBe("unavailable")
    if (result?.status === "unavailable") expect(result.failure).toEqual({ kind: "unauthenticated" })
    expect(calls).toBe(0)

    delete process.env.KILO_ORG_ID
    winOrg.mockReturnValue(crypto.randomUUID())
    invalidateCatalog()
    const windowResult = await readCatalog()
    expect(windowResult?.status).toBe("unavailable")
    if (windowResult?.status === "unavailable") expect(windowResult.failure).toEqual({ kind: "unauthenticated" })
    expect(calls).toBe(0)

    // A workspace-scoped org refusal must not cancel another personal workspace's in-flight public catalog.
    winOrg.mockReturnValue(undefined)
    invalidateCatalog()
    const personal = readCatalog()
    await entered.promise
    const workspaceOrg = await readCatalog({ options: { kilocodeOrganizationId: crypto.randomUUID() } })
    expect(workspaceOrg?.status).toBe("unavailable")
    if (workspaceOrg?.status === "unavailable") expect(workspaceOrg.failure).toEqual({ kind: "unauthenticated" })
    release.resolve()
    expect((await personal)?.status).toBe("anonymous")
    expect(calls).toBe(1)
  } finally {
    release.resolve()
    invalidateCatalog()
    winOrg.mockRestore()
    read.mockRestore()
    restore()
  }
})

test("anonymous languageModel strips unsafe headers, honors remaining first-byte deadline, cancels account reads, and refuses after account change", async () => {
  const seen: Array<{
    path: string
    auth: string | null
    mode: string | null
    org: string | null
    cookie: string | null
    proxyAuth: string | null
    custom: string | null
  }> = []
  let mode: "ok" | "delayed" | "401" = "ok"
  using server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      seen.push({
        path: new URL(req.url).pathname,
        auth: req.headers.get("authorization"),
        mode: req.headers.get("x-kilocode-mode"),
        org: req.headers.get("x-kilocode-organizationid"),
        cookie: req.headers.get("cookie"),
        proxyAuth: req.headers.get("proxy-authorization"),
        custom: req.headers.get("x-custom-secret"),
      })
      if (mode === "401") {
        return Response.json(
          { error: { code: "PAID_MODEL_AUTH_REQUIRED", message: "Sign in to use paid models." } },
          { status: 401 },
        )
      }
      if (mode === "delayed") {
        const encoder = new TextEncoder()
        const stream = new ReadableStream({
          async start(controller) {
            // Exercises wrapFirstByte's real platform timer (> 1ms) against a 1000ms request timeout.
            await Bun.sleep(60)
            controller.enqueue(
              encoder.encode(
                JSON.stringify({
                  id: "chatcmpl-delayed",
                  object: "chat.completion",
                  created: 1,
                  model: "kilo-auto/free",
                  choices: [{ index: 0, message: { role: "assistant", content: "delayed-ok" }, finish_reason: "stop" }],
                  usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
                }),
              ),
            )
            controller.close()
          },
        })
        return new Response(stream, { headers: { "content-type": "application/json" } })
      }
      return Response.json({
        id: "chatcmpl-anon",
        object: "chat.completion",
        created: 1,
        model: "kilo-auto/free",
        choices: [{ index: 0, message: { role: "assistant", content: "anonymous-ok" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      })
    },
  })
  const restore = env({
    KILO_CLI_UTS_ENVIRONMENT: "development",
    KILO_CLI_UTS_DEV_GATEWAY: new URL("/api/v1", server.url).href,
    KILO_ORG_ID: undefined,
  })
  const read = spyOn(serveAccount, "read").mockResolvedValue({ state: { state: "signed_out" } })
  const model: Provider.Model = {
    id: ModelV2.ID.make("kilo-auto/free"),
    providerID: ProviderV2.ID.kilo,
    api: { id: "kilo-auto/free", url: new URL("/api/v1", server.url).href, npm: "@kilocode/kilo-gateway" },
    name: "Auto Free",
    family: "kilo-auto",
    capabilities: {
      temperature: true,
      reasoning: false,
      attachment: false,
      toolcall: true,
      input: { text: true, audio: false, image: false, video: false, pdf: false },
      output: { text: true, audio: false, image: false, video: false, pdf: false },
      interleaved: false,
    },
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: { context: 100_000, output: 4096 },
    status: "active",
    options: { timeout: 1_000 },
    headers: {},
    release_date: "",
  }
  recordAnonymous(model)
  expect(modelVersion(model)).toBeUndefined()
  const lang = languageModel(model, false)
  const call = async (abortSignal?: AbortSignal) =>
    lang.doGenerate({
      prompt: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
      abortSignal,
      headers: {
        "x-kilocode-mode": "code",
        "x-kilocode-organizationid": "leaked-org-id",
        authorization: "Bearer leaked-token",
        cookie: "session=leaked",
        "proxy-authorization": "Basic leaked",
        "x-custom-secret": "leaked",
      },
    })
  try {
    const ok = await call()
    expect(ok.content.some((part) => part.type === "text" && part.text === "anonymous-ok")).toBe(true)
    expect(seen).toEqual([
      {
        path: "/api/v1/chat/completions",
        auth: "Bearer anonymous",
        mode: "code",
        org: null,
        cookie: null,
        proxyAuth: null,
        custom: null,
      },
    ])

    // Delayed first byte well within timeout must succeed (proves absolute deadline math, not 1ms timeout).
    mode = "delayed"
    const delayed = await call()
    expect(delayed.content.some((part) => part.type === "text" && part.text === "delayed-ok")).toBe(true)

    // Paid-model 401 from Gateway passes through untouched for VS Code's sign-in card.
    mode = "401"
    const paidErr = await call().catch((err: unknown) => err)
    expect(APICallError.isInstance(paidErr)).toBe(true)
    expect(APICallError.isInstance(paidErr) ? paidErr.statusCode : undefined).toBe(401)
    expect(seen).toHaveLength(3)

    // Abort signal cancels a blocked account read promptly without sending a network request.
    mode = "ok"
    const entered = Promise.withResolvers<void>()
    const blocker = Promise.withResolvers<AccountRead>()
    read.mockImplementationOnce(() => {
      entered.resolve()
      return blocker.promise
    })
    const ctl = new AbortController()
    const pendingCall = call(ctl.signal)
    await entered.promise
    ctl.abort(new DOMException("aborted", "AbortError"))
    const abortErr = await pendingCall.catch((err: unknown) => err)
    expect(abortErr).toBeDefined()
    expect(seen).toHaveLength(3)
    blocker.resolve({ state: { state: "signed_out" } })

    // Signing in or entering a failed account state refuses before any network call.
    read.mockResolvedValue({ state, profile: { email: "fixture@example.invalid", name: null } })
    const signedInErr = await call().catch((err: unknown) => err)
    expect(APICallError.isInstance(signedInErr)).toBe(true)
    expect(seen).toHaveLength(3)

    read.mockResolvedValue({ state: { state: "failed", reason: "inactive" } })
    const failedErr = await call().catch((err: unknown) => err)
    expect(APICallError.isInstance(failedErr)).toBe(true)
    expect(seen).toHaveLength(3)
  } finally {
    invalidateCatalog()
    read.mockRestore()
    restore()
  }
})

test("managed catalog honors AccountError retryAfterSeconds and clears in-memory fallback on refusal", async () => {
  const realNow = Date.now
  let now = realNow()
  const clock = spyOn(Date, "now").mockImplementation(() => now)
  const read = spyOn(serveAccount, "read").mockResolvedValue({
    state,
    profile: { email: "fixture@example.invalid", name: null },
  })
  const readIdentity = spyOn(serveAccount, "identity").mockReturnValue(undefined)
  let step = 0
  const gateway = spyOn(serveAccount, "gateway").mockImplementation(async () => {
    step++
    if (step === 1) return Response.json({ data: [wireModel] })
    if (step === 2) throw new AccountError("throttled", "rate_limited", 60)
    if (step === 3) return new Response("forbidden", { status: 403 })
    return new Response("upstream down", { status: 503 })
  })
  try {
    invalidateCatalog()
    const first = await readCatalog()
    expect(first?.status).toBe("managed")

    // Throttled AccountError serves stale fallback and honors its 60s Retry-After window (not 30s).
    now += 60_001
    const throttled = await readCatalog()
    expect(throttled?.status).toBe("managed")
    now += 35_000
    expect(await readCatalog()).toBe(throttled)
    expect(gateway).toHaveBeenCalledTimes(2)

    // After 60s, a 403 authorization refusal clears in-memory fallback.
    now += 30_000
    const refused = await readCatalog()
    expect(refused?.status).toBe("unavailable")
    if (refused?.status === "unavailable") expect(refused.failure).toEqual({ kind: "unauthorized", status: 403 })

    // A later transient 503 cannot resurrect the pre-refusal models.
    now += 2_000
    const afterRefusal = await readCatalog()
    expect(afterRefusal?.status).toBe("unavailable")
    expect(gateway).toHaveBeenCalledTimes(4)
  } finally {
    invalidateCatalog()
    gateway.mockRestore()
    readIdentity.mockRestore()
    read.mockRestore()
    clock.mockRestore()
  }
})

linux("managed catalog authorization refusal deletes snapshot and stays refused if deletion fails", async () => {
  const root = await mkdtemp(join(tmpdir(), "kilo-managed-refusal-"))
  const restore = env({ XDG_DATA_HOME: root, KILO_CLI_UTS_ENVIRONMENT: "development" })
  const realNow = Date.now
  let now = realNow()
  const clock = spyOn(Date, "now").mockImplementation(() => now)
  const read = spyOn(serveAccount, "read").mockResolvedValue({
    state,
    profile: { email: "fixture@example.invalid", name: null },
  })
  const identity = { subject: "subject-refusal", organization: null }
  const readIdentity = spyOn(serveAccount, "identity").mockReturnValue(identity)
  let response: () => Response = () => Response.json({ data: [wireModel] })
  const gateway = spyOn(serveAccount, "gateway").mockImplementation(async () => response())
  const dir = join(root, "kilo-uts", "catalog")
  try {
    invalidateCatalog()
    const first = await readCatalog()
    expect(first?.status).toBe("managed")
    expect(await readdir(dir)).toHaveLength(1)

    // A 403 refusal removes the on-disk snapshot so a subsequent transient 503 cannot resurrect it.
    now += 60_001
    response = () => new Response("forbidden", { status: 403 })
    const refused = await readCatalog()
    expect(refused?.status).toBe("unavailable")
    expect(await readdir(dir)).toEqual([])

    now += 2_000
    response = () => new Response("upstream down", { status: 503 })
    expect((await readCatalog())?.status).toBe("unavailable")

    // A fresh authorized catalog clears the refusal and writes a new snapshot.
    now += 2_000
    response = () => Response.json({ data: [wireModel] })
    expect((await readCatalog())?.status).toBe("managed")
    expect(await readdir(dir)).toHaveLength(1)

    // Root ignores 0o500 directory permissions, so only run the read-only failure check for non-root UIDs.
    if (process.getuid?.() !== 0) {
      // If snapshot deletion fails (read-only directory), refusal stays sticky and blocks disk resurrection.
      await chmod(dir, 0o500)
      now += 60_001
      response = () => new Response("forbidden", { status: 403 })
      expect((await readCatalog())?.status).toBe("unavailable")
      expect(await readdir(dir)).toHaveLength(1)

      invalidateCatalog()
      response = () => new Response("upstream down", { status: 503 })
      expect((await readCatalog())?.status).toBe("unavailable")

      // A fresh authorized catalog serves from memory, but while the directory stays read-only the
      // replacement snapshot cannot be persisted so reload + 503 must not resurrect the pre-refusal file.
      const recovered = { ...wireModel, name: "Recovered" }
      now += 2_000
      response = () => Response.json({ data: [recovered] })
      const live = await readCatalog()
      expect(live?.status === "managed" && live.models[wireModel.id]?.name).toBe("Recovered")

      invalidateCatalog()
      response = () => new Response("upstream down", { status: 503 })
      expect((await readCatalog())?.status).toBe("unavailable")

      // Once the directory is writable again, a fresh authorized catalog persists and restores across reload.
      await chmod(dir, 0o700)
      now += 2_000
      response = () => Response.json({ data: [recovered] })
      expect((await readCatalog())?.status).toBe("managed")

      invalidateCatalog()
      response = () => new Response("upstream down", { status: 503 })
      const restored = await readCatalog()
      expect(restored?.status === "managed" && restored.models[wireModel.id]?.name).toBe("Recovered")
    }
  } finally {
    await chmod(dir, 0o700).catch(() => undefined)
    invalidateCatalog()
    gateway.mockRestore()
    readIdentity.mockRestore()
    read.mockRestore()
    clock.mockRestore()
    restore()
    await rm(root, { recursive: true, force: true })
  }
})
