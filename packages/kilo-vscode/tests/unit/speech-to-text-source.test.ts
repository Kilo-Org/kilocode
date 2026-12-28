import { afterAll, describe, expect, it } from "bun:test"
import { createKiloClient } from "@kilocode/sdk/v2/client"
import {
  hasCustomSource,
  resolveSpeechToTextSource,
  sourceHeaders,
  sourceUrl,
  withGlobalSpeechToText,
} from "../../src/speech-to-text/source"
import { fetchSpeechToTextModels, parseCustomCatalog } from "../../src/speech-to-text/catalog"
import { transcribeSpeech } from "../../src/speech-to-text/transcribe"
import type { KiloConnectionService } from "../../src/services/cli-backend/connection-service"
import {
  canUseSpeechToText,
  hasCustomSpeechToTextSource,
  selectedSpeechToTextModel,
} from "../../webview-ui/src/components/speech-to-text/availability"

const offline = { getServerConfig: () => undefined } as unknown as KiloConnectionService

const seen: { path?: string; auth?: string | null; model?: string; file?: string } = {}

const server = Bun.serve({
  port: 0,
  async fetch(request) {
    const url = new URL(request.url)
    if (url.pathname.endsWith("/permission/policy")) {
      if (url.pathname.startsWith("/restricted/")) {
        return Response.json({
          status: "active",
          organization: "org",
          revision: 1,
          unrestricted: false,
          client_configuration: { disable_client_byok: true },
        })
      }
      return Response.json({ status: "personal" })
    }
    seen.path = url.pathname
    seen.auth = request.headers.get("authorization")

    if (url.pathname === "/v1/models") {
      return Response.json({ data: [{ id: "whisper-1" }, { id: "parakeet", name: "Parakeet" }] })
    }

    if (url.pathname === "/denied/audio/transcriptions") {
      return new Response("", { status: 401 })
    }

    if (url.pathname === "/v1/audio/transcriptions") {
      const form = await request.formData()
      seen.model = String(form.get("model"))
      const file = form.get("file")
      seen.file = file instanceof Blob ? await file.text() : ""
      return Response.json({ text: "  hello there  " })
    }

    return new Response("not found", { status: 404 })
  },
})

const base = `http://localhost:${server.port}/v1`
const connect = (path: string) => {
  const client = createKiloClient({ baseUrl: `http://localhost:${server.port}${path}` })
  return { getClient: () => client } as unknown as KiloConnectionService
}
const personal = connect("")

afterAll(() => server.stop(true))

describe("speech-to-text custom source", () => {
  it("resolves a source only when a base URL is configured", () => {
    expect(resolveSpeechToTextSource()).toBeUndefined()
    expect(resolveSpeechToTextSource({ experimental: { speech_to_text_base_url: "   " } })).toBeUndefined()

    const source = resolveSpeechToTextSource({
      experimental: { speech_to_text_base_url: "https://example.test/v1/", speech_to_text_api_key: " key " },
    })
    expect(source).toEqual({ baseUrl: "https://example.test/v1", apiKey: "key" })
    expect(hasCustomSource(source)).toBe(true)
    expect(sourceUrl(source!, "/audio/transcriptions")).toBe("https://example.test/v1/audio/transcriptions")
    expect(sourceHeaders(source!)).toEqual({ Authorization: "Bearer key" })
    expect(sourceHeaders({ baseUrl: "https://example.test" })).toEqual({})
  })

  it("reads the model catalog from an OpenAI-compatible source", async () => {
    const result = await fetchSpeechToTextModels(personal, "/project", undefined, { baseUrl: base, apiKey: "secret" })

    expect(seen.path).toBe("/v1/models")
    expect(seen.auth).toBe("Bearer secret")
    expect(result).toEqual({
      ok: true,
      models: [
        { id: "whisper-1", label: "whisper-1", provider: `localhost:${server.port}` },
        { id: "parakeet", label: "Parakeet", provider: `localhost:${server.port}` },
      ],
    })
  })

  it("posts audio directly to the source instead of the Kilo backend", async () => {
    const result = await transcribeSpeech(
      personal,
      { model: "whisper-1", data: Buffer.from("audio").toString("base64"), format: "m4a" },
      "/project",
      undefined,
      { baseUrl: base, apiKey: "secret" },
    )

    expect(seen.path).toBe("/v1/audio/transcriptions")
    expect(seen.model).toBe("whisper-1")
    expect(seen.file).toBe("audio")
    expect(result).toEqual({ ok: true, text: "hello there" })
  })

  it("reports a rejected custom key without asking for a Kilo sign-in", async () => {
    const denied = `http://localhost:${server.port}/denied`
    const result = await transcribeSpeech(personal, { data: "", format: "m4a" }, "/project", undefined, {
      baseUrl: denied,
      apiKey: "wrong",
    })

    expect(result.ok).toBe(false)
    if (result.ok) throw new Error("expected a failure")
    expect(result.code).toBeUndefined()
    expect(result.error).toBe(
      `Speech to text was rejected by ${denied} (HTTP 401). Check the API key for that endpoint.`,
    )
  })

  it("does not send locally credentialed audio or discovery requests under a restriction", async () => {
    const target = { baseUrl: base, apiKey: "test-only" }
    const restricted = connect("/restricted")
    const path = seen.path
    for (const conn of [restricted, offline]) {
      const catalog = await fetchSpeechToTextModels(conn, "/project", undefined, target)
      const audio = await transcribeSpeech(conn, { data: "", format: "m4a" }, "/project", undefined, target)
      const reason = conn === restricted ? "disables local provider credentials" : "needs a verified account"
      expect(catalog).toMatchObject({ ok: false, error: expect.stringContaining(reason) })
      expect(audio).toMatchObject({ ok: false, error: expect.stringContaining(reason) })
    }
    expect(seen.path).toBe(path)
  })

  it("still requires the Kilo backend without a custom source", async () => {
    const result = await transcribeSpeech(offline, { data: "", format: "m4a" }, "")
    expect(result).toEqual({ ok: false, error: "Not connected to the Kilo backend", code: "not_connected" })
  })

  it("parses list and data shaped catalogs and rejects empty ones", () => {
    expect(parseCustomCatalog([{ id: "a" }], "https://host.test/v1")).toEqual([
      { id: "a", label: "a", provider: "host.test" },
    ])
    expect(parseCustomCatalog({ data: [] }, "https://host.test/v1")).toBeUndefined()
    expect(parseCustomCatalog({}, "https://host.test/v1")).toBeUndefined()
  })

  it("unlocks voice input and keeps custom model IDs", () => {
    const cfg = {
      experimental: { speech_to_text_base_url: base, speech_to_text_model: "my-local-whisper" },
    }
    expect(hasCustomSpeechToTextSource(cfg)).toBe(true)
    expect(canUseSpeechToText(cfg, {})).toBe(true)
    expect(selectedSpeechToTextModel(cfg)).toBe("my-local-whisper")
  })
})

describe("speech-to-text global-only config", () => {
  it("resolves the custom source from the global layer only", () => {
    const global = {
      experimental: { speech_to_text_base_url: "https://global.test/v1/", speech_to_text_api_key: " global-key " },
    }
    const effective = withGlobalSpeechToText(
      {
        model: "chat-model",
        experimental: {
          speech_to_text_base_url: "https://project.test/v1",
          speech_to_text_api_key: "project-key",
          speech_to_text_model: "project-model",
        },
      },
      global,
    )

    expect(effective.model).toBe("chat-model")
    expect(resolveSpeechToTextSource(effective)).toEqual({ baseUrl: "https://global.test/v1", apiKey: "global-key" })
  })

  it("drops project speech-to-text keys when the global layer has none", () => {
    const effective = withGlobalSpeechToText({
      experimental: {
        speech_to_text_base_url: "https://project.test/v1",
        speech_to_text_api_key: "project-key",
        speech_to_text_model: "project-model",
      },
    })

    expect(effective.experimental?.speech_to_text_base_url).toBeUndefined()
    expect(effective.experimental?.speech_to_text_api_key).toBeUndefined()
    expect(effective.experimental?.speech_to_text_model).toBeUndefined()
    expect(resolveSpeechToTextSource(effective)).toBeUndefined()
  })

  it("preserves the global source and unrelated experimental keys", () => {
    const global = { experimental: { speech_to_text_base_url: "https://global.test/v1", speech_to_text_model: "m" } }
    const effective = withGlobalSpeechToText({ experimental: { batch_tool: true } }, global)

    expect(effective.experimental?.batch_tool).toBe(true)
    expect(effective.experimental?.speech_to_text_model).toBe("m")
    expect(resolveSpeechToTextSource(effective)).toEqual({ baseUrl: "https://global.test/v1" })
  })
})
