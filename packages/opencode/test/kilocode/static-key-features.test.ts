// Every Kilo Gateway feature that the server accepts a PAT or bot key for uses KILO_API_KEY, never the saved login (D14).
import { afterEach, beforeEach, expect, spyOn } from "bun:test"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { Database } from "@opencode-ai/core/database/database"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { Effect, Layer } from "effect"
import { FetchHttpClient, HttpClient } from "effect/unstable/http"
import { Agent } from "../../src/agent/agent"
import { Auth } from "../../src/auth"
import { Truncate } from "@/tool/truncate"
import { Config } from "../../src/config/config"
import { serveAccount } from "../../src/kilocode/account/serve"
import { GenerateImageTool } from "../../src/kilocode/tool/generate-image"
import { invalidateCatalog } from "../../src/kilocode/provider/uts-gateway"
import { Server } from "../../src/server/server"
import { MessageID, SessionID } from "../../src/session/schema"
import { Storage } from "../../src/storage/storage"
import { disposeAllInstances, TestInstance } from "../fixture/fixture"
import { resetDatabase } from "../fixture/db"
import { testEffectShared } from "../lib/effect"

const it = testEffectShared(
  Layer.mergeAll(
    AppNodeBuilder.build(Database.node),
    AppNodeBuilder.build(Storage.node),
    AppNodeBuilder.build(Auth.node),
    AppNodeBuilder.build(Config.node),
    AppNodeBuilder.build(FSUtil.node),
    AppNodeBuilder.build(Truncate.node),
    AppNodeBuilder.build(Agent.node),
    FetchHttpClient.layer as Layer.Layer<HttpClient.HttpClient>,
  ),
)

const PAT = "kilo_pat_SECRETsecretSECRETsecretKW4w"
// Account routes answer only on a password-protected server, as the TUI and VS Code servers always are.
const SERVER_PASSWORD = "static-key-features"
const priorPassword = process.env.KILO_SERVER_PASSWORD

beforeEach(() => {
  process.env.KILO_SERVER_PASSWORD = SERVER_PASSWORD
})
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB"

type Hit = { path: string; auth: string | null }

function gateway(hits: Hit[], answer: (path: string) => Response | undefined = () => undefined) {
  return Effect.acquireRelease(
    Effect.sync(() =>
      Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(req) {
          const path = new URL(req.url).pathname
          hits.push({ path, auth: req.headers.get("authorization") })
          const custom = answer(path)
          if (custom) return custom
          if (path.endsWith("/models"))
            return Response.json({
              data: [
                {
                  id: "image/model",
                  name: "Image model",
                  context_length: 1000,
                  architecture: { output_modalities: ["image"] },
                },
              ],
            })
          if (path.endsWith("/transcription-models"))
            return Response.json({ data: [{ id: "whisper", name: "Whisper" }] })
          if (path.endsWith("/audio/transcriptions")) return Response.json({ text: "hello from key" })
          if (path.endsWith("/chat/completions"))
            return Response.json({
              choices: [{ message: { images: [{ image_url: { url: `data:image/png;base64,${PNG}` } }] } }],
            })
          return new Response(null, { status: 404 })
        },
      }),
    ),
    (server) => Effect.promise(() => server.stop(true)),
  )
}

const KEYS = ["KILO_API_KEY", "KILO_CLI_UTS_ENVIRONMENT", "KILO_CLI_UTS_DEV_GATEWAY", "KILO_ORG_ID"] as const

function keyed(url: string, key = PAT) {
  return Effect.acquireRelease(
    Effect.sync(() => {
      const prior = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]))
      process.env.KILO_API_KEY = key
      process.env.KILO_CLI_UTS_ENVIRONMENT = "development"
      process.env.KILO_CLI_UTS_DEV_GATEWAY = new URL("/api/v1", url).href
      delete process.env.KILO_ORG_ID
      invalidateCatalog()
      return prior
    }),
    (prior) =>
      Effect.sync(() => {
        for (const k of KEYS) {
          if (prior[k] === undefined) delete process.env[k]
          else process.env[k] = prior[k]
        }
        invalidateCatalog()
      }),
  )
}

/** A call-through spy proving the saved login is never read or spent. */
function noLogin() {
  return Effect.acquireRelease(
    Effect.sync(() => [spyOn(serveAccount, "read"), spyOn(serveAccount, "gateway")] as const),
    (spies) => Effect.sync(() => spies.forEach((spy) => spy.mockRestore())),
  )
}

function request(path: string, dir: string, init?: RequestInit) {
  return Effect.promise(async () => {
    const headers = new Headers(init?.headers)
    headers.set("x-kilo-directory", dir)
    headers.set("authorization", `Basic ${Buffer.from(`kilo:${SERVER_PASSWORD}`).toString("base64")}`)
    const res = await Server.Default().app.request(path, { ...init, headers })
    return { status: res.status, text: await res.text() }
  })
}

afterEach(async () => {
  if (priorPassword === undefined) delete process.env.KILO_SERVER_PASSWORD
  else process.env.KILO_SERVER_PASSWORD = priorPassword
  invalidateCatalog()
  await disposeAllInstances()
  await resetDatabase()
})

const cfg = { config: { formatter: false, lsp: false } }

it.instance(
  "generate_image sends the request to the gateway with the key",
  () =>
    Effect.gen(function* () {
      const hits: Hit[] = []
      const server = yield* gateway(hits)
      yield* keyed(server.url.href)
      const [read, spend] = yield* noLogin()
      const info = yield* GenerateImageTool
      const tool = yield* info.init()
      const result = yield* tool.execute(
        { prompt: "a cat", path: "cat.png" },
        {
          sessionID: SessionID.make("ses_test"),
          messageID: MessageID.make("msg_test"),
          callID: "",
          agent: "build",
          abort: AbortSignal.any([]),
          messages: [],
          metadata: () => Effect.void,
          ask: () => Effect.void,
        },
      )
      expect(result.metadata).toMatchObject({ provider: "kilo" })
      const call = hits.find((hit) => hit.path.endsWith("/chat/completions"))
      expect(call).toEqual({ path: "/api/v1/chat/completions", auth: `Bearer ${PAT}` })
      expect(read).not.toHaveBeenCalled()
      expect(spend).not.toHaveBeenCalled()
    }),
  cfg,
)

it.instance(
  "the image and transcription model lists come from the gateway with the key",
  () =>
    Effect.gen(function* () {
      const dir = (yield* TestInstance).directory
      const hits: Hit[] = []
      const server = yield* gateway(hits)
      yield* keyed(server.url.href)
      const [read, spend] = yield* noLogin()
      const images = yield* request("/kilo/models/images", dir)
      expect(images.status).toBe(200)
      expect(images.text).toContain("image/model")
      const transcription = yield* request("/kilo/models/transcriptions", dir)
      expect(transcription.status).toBe(200)
      expect(transcription.text).toContain("whisper")
      expect(hits.map((hit) => hit.auth)).toEqual([`Bearer ${PAT}`, `Bearer ${PAT}`])
      expect(read).not.toHaveBeenCalled()
      expect(spend).not.toHaveBeenCalled()
    }),
  cfg,
)

it.instance(
  "audio transcription goes to the gateway with the key",
  () =>
    Effect.gen(function* () {
      const dir = (yield* TestInstance).directory
      const hits: Hit[] = []
      const server = yield* gateway(hits)
      yield* keyed(server.url.href)
      const [read, spend] = yield* noLogin()
      const res = yield* request("/kilo/audio/transcriptions", dir, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "whisper", input_audio: { data: "AAAA", format: "wav" } }),
      })
      expect(res.status).toBe(200)
      expect(res.text).toContain("hello from key")
      expect(hits).toEqual([{ path: "/api/v1/audio/transcriptions", auth: `Bearer ${PAT}` }])
      expect(read).not.toHaveBeenCalled()
      expect(spend).not.toHaveBeenCalled()
    }),
  cfg,
)

it.instance(
  "a refused key gives the key's refusal on these features, not a sign-in prompt",
  () =>
    Effect.gen(function* () {
      const dir = (yield* TestInstance).directory
      const hits: Hit[] = []
      const server = yield* gateway(hits)
      yield* keyed(server.url.href, "sk-not-a-kilo-key-1234")
      const res = yield* request("/kilo/models/images", dir)
      expect(res.status).toBe(401)
      expect(hits).toEqual([])
    }),
  cfg,
)

it.instance(
  "a rejected key on the model lists reports 401, not a bad request",
  () =>
    Effect.gen(function* () {
      const dir = (yield* TestInstance).directory
      const hits: Hit[] = []
      const server = yield* gateway(hits, () => Response.json({ error: "invalid_token" }, { status: 401 }))
      yield* keyed(server.url.href)
      expect((yield* request("/kilo/models/images", dir)).status).toBe(401)
      expect((yield* request("/kilo/models/transcriptions", dir)).status).toBe(401)
    }),
  cfg,
)
