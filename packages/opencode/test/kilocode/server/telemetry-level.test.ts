import { afterEach, describe, expect, test } from "bun:test"
import { Flag } from "@opencode-ai/core/flag/flag"
import { Identity } from "@kilocode/kilo-telemetry"
import { Client } from "../../../../kilo-telemetry/src/client"
import { Global } from "@opencode-ai/core/global"
import { ConfigProvider, Effect, Layer } from "effect"
import { HttpRouter } from "effect/unstable/http"
import { parse } from "jsonc-parser"
import path from "node:path"
import { HttpApiApp } from "../../../src/server/routes/instance/httpapi/server"
import { ServerAuth } from "../../../src/server/auth"
import { resetDatabase } from "../../fixture/db"
import { disposeAllInstances, tmpdir } from "../../fixture/fixture"
import { TestLLMServer } from "../../lib/llm-server"

const original = {
  password: Flag.KILO_SERVER_PASSWORD,
  username: Flag.KILO_SERVER_USERNAME,
  envPassword: process.env.KILO_SERVER_PASSWORD,
  envUsername: process.env.KILO_SERVER_USERNAME,
  level: process.env.KILO_TELEMETRY_LEVEL,
}

afterEach(async () => {
  Flag.KILO_SERVER_PASSWORD = original.password
  Flag.KILO_SERVER_USERNAME = original.username
  if (original.envPassword === undefined) delete process.env.KILO_SERVER_PASSWORD
  else process.env.KILO_SERVER_PASSWORD = original.envPassword
  if (original.envUsername === undefined) delete process.env.KILO_SERVER_USERNAME
  else process.env.KILO_SERVER_USERNAME = original.envUsername
  if (original.level === undefined) delete process.env.KILO_TELEMETRY_LEVEL
  else process.env.KILO_TELEMETRY_LEVEL = original.level
  await disposeAllInstances()
  await resetDatabase()
})

function app(password: string) {
  Flag.KILO_SERVER_PASSWORD = password
  Flag.KILO_SERVER_USERNAME = undefined
  process.env.KILO_SERVER_PASSWORD = password
  delete process.env.KILO_SERVER_USERNAME
  const handler = HttpRouter.toWebHandler(
    HttpApiApp.routes.pipe(
      Layer.provide(
        ConfigProvider.layer(
          ConfigProvider.fromUnknown({
            KILO_SERVER_PASSWORD: password,
            KILO_SERVER_USERNAME: undefined,
            KILO_EXPERIMENTAL_DISABLE_FILEWATCHER: process.env.KILO_EXPERIMENTAL_DISABLE_FILEWATCHER ?? "true",
          }),
        ),
      ),
    ),
    { disableLogger: true },
  ).handler
  return (input: string, init?: RequestInit) =>
    handler(new Request(new URL(input, "http://localhost"), init), HttpApiApp.context)
}

describe("telemetry level", () => {
  test.each(["", "off"])(
    "persists the preference and honors the effective environment level (%j)",
    async (env) => {
      process.env.KILO_TELEMETRY_LEVEL = env
      await using tmp = await tmpdir({ git: true, config: { formatter: false, lsp: false } })
      const password = "secret"
      const request = app(password)
      const auth = ServerAuth.header({ username: "kilo", password }) ?? ""
      const route = (path: string) => `${path}?directory=${encodeURIComponent(tmp.path)}`
      const headers = { authorization: auth, "content-type": "application/json" }
      const get = () => request(route("/telemetry/level"), { headers })
      const post = (path: string, enabled: boolean) =>
        request(route(path), { method: "POST", headers, body: JSON.stringify({ enabled }) })

      const off = await post("/telemetry/level", false)
      expect(off.status).toBe(200)
      expect(await off.json()).toEqual({ enabled: false })
      expect((await post("/telemetry/setEnabled", true)).status).toBe(200)
      expect(await (await get()).json()).toEqual({ enabled: false })

      expect((await post("/telemetry/setEnabled", false)).status).toBe(200)
      const on = await post("/telemetry/level", true)
      expect(on.status).toBe(200)
      expect(await on.json()).toEqual({ enabled: false })
      expect(parse(await Bun.file(path.join(Global.Path.config, "kilo.jsonc")).text())).toMatchObject({
        experimental: { openTelemetry: true },
      })

      expect((await post("/telemetry/setEnabled", true)).status).toBe(200)
      const read = await get()
      expect(read.status).toBe(200)
      expect(await read.json()).toEqual({ enabled: env !== "off" })
    },
    20_000,
  )

  test("requires auth", async () => {
    await using tmp = await tmpdir({ git: true, config: { formatter: false, lsp: false } })
    const request = app("secret")
    const res = await request(`/telemetry/level?directory=${encodeURIComponent(tmp.path)}`)
    expect(res.status).toBe(401)
  }, 20_000)

  test("accepts only shaped neutral analytics or a verified admitted session target", async () => {
    const batches: { event: string; properties: Record<string, unknown> }[][] = []
    using sink = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        batches.push((await request.json()).batch)
        return new Response(null, { status: 204 })
      },
    })
    const selected = Identity.getOrganizationId()
    Client.init("", { host: sink.url.origin })
    Client.setEnabled(true)
    Identity.setOrganizationId("selected-org")
    try {
      await using tmp = await tmpdir({ git: true, config: { formatter: false, lsp: false } })
      const request = app("secret")
      const route = `/telemetry/capture?directory=${encodeURIComponent(tmp.path)}`
      const send = async (data: Record<string, unknown>, url = route) => {
        const res = await request(url, {
          method: "POST",
          headers: {
            authorization: ServerAuth.header({ username: "kilo", password: "secret" }) ?? "",
            "content-type": "application/json",
          },
          body: JSON.stringify(data),
        })
        expect(res.status).toBe(200)
        return res.json()
      }
      const sid = "ses_123456789012abcdef"
      const mid = "msg_123456789012abcdef"
      expect(await send({ event: "httpapi_exercise", properties: { source: "httpapi" } })).toBe(false)
      expect(
        await send({ event: "Feedback Submitted", properties: { sessionID: sid, messageID: mid, rating: "up" } }),
      ).toBe(false)
      expect(
        await send({
          event: "Feedback Submitted",
          target: { sessionID: sid, messageID: mid },
          properties: { rating: "up" },
        }),
      ).toBe(false)
      expect(await send({ event: "LLM Completion", properties: { sessionID: sid } })).toBe(false)
      expect(await send({ event: "Work Style Selected", target: { sessionID: sid } })).toBe(false)
      expect(
        await send({ event: "Work Style Selected" }, `${route}&workspace=wrk_att_00000000000000000000000000`),
      ).toBe(false)
      expect(
        await send({
          event: "Work Style Selected",
          properties: { style: "autonomous", sessionID: sid, kilocodeOrganizationId: "forged" },
        }),
      ).toBe(true)
      await Client.shutdown(2_000)
      expect(batches.flat()).toHaveLength(1)
      expect(batches[0]?.[0]).toMatchObject({ event: "Work Style Selected", properties: { style: "autonomous" } })
      expect(batches[0]?.[0]?.properties).not.toHaveProperty("sessionID")
      expect(batches[0]?.[0]?.properties).not.toHaveProperty("kilocodeOrganizationId")
    } finally {
      await Client.shutdown()
      Identity.setOrganizationId(selected)
    }
  }, 20_000)

  test("preserves personal completion and feedback without forwarding BYOK identifiers", async () => {
    const events: { event: string; properties: Record<string, unknown> }[] = []
    using sink = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        events.push(...(await request.json()).batch)
        return new Response(null, { status: 204 })
      },
    })
    Client.init("", { host: sink.url.origin })
    Client.setEnabled(true)
    try {
      await Effect.runPromise(
        Effect.gen(function* () {
          const llm = yield* TestLLMServer
          yield* llm.text("successful answer", { usage: { input: 20, output: 10 } })
          yield* Effect.promise(async () => {
            await using tmp = await tmpdir({
              git: true,
              config: {
                lsp: false,
                formatter: false,
                enabled_providers: ["local-test"],
                model: "local-test/example",
                provider: {
                  "local-test": {
                    npm: "@ai-sdk/openai-compatible",
                    options: { apiKey: "test", baseURL: llm.url },
                    models: { example: { name: "Example", limit: { context: 50_000, output: 1_000 } } },
                  },
                },
              },
            })
            await using other = await tmpdir({ git: true })
            const request = app("secret")
            const send = async (path: string, body: unknown, directory = tmp.path) => {
              const res = await request(`${path}?directory=${encodeURIComponent(directory)}`, {
                method: "POST",
                headers: {
                  authorization: ServerAuth.header({ username: "kilo", password: "secret" }) ?? "",
                  "content-type": "application/json",
                },
                body: JSON.stringify(body),
              })
              expect(res.status).toBe(200)
              return res.json()
            }
            const session = await send("/session", { title: "Local telemetry fixture" })
            const answer = await send(`/session/${session.id}/message`, {
              parts: [{ type: "text", text: "Provide an answer" }],
            })
            expect(answer.parts).toEqual(
              expect.arrayContaining([expect.objectContaining({ text: "successful answer" })]),
            )
            expect(answer.info.tokens).toMatchObject({ input: 20, output: 10 })
            const feedback = {
              event: "Feedback Submitted",
              target: { sessionID: session.id, messageID: answer.info.id },
              properties: { rating: "up", providerID: "kilo", sessionID: "forged" },
            }
            expect(await send("/telemetry/capture", feedback, other.path)).toBe(false)
            expect(await send("/telemetry/capture", feedback)).toBe(true)
          })
        }).pipe(Effect.provide(TestLLMServer.layer)),
      )
      await Client.shutdown(2_000)
      expect(events.map((event) => event.event)).toContain("LLM Completion")
      const feedback = events.find((item) => item.event === "Feedback Submitted")
      expect(feedback?.properties).toMatchObject({ rating: "up", providerID: "local-test", modelID: "example" })
      expect(feedback?.properties).not.toHaveProperty("sessionID")
      expect(feedback?.properties).not.toHaveProperty("messageID")
      expect(feedback?.properties).not.toHaveProperty("kilocodeOrganizationId")
    } finally {
      await Client.shutdown()
    }
  }, 20_000)
})
