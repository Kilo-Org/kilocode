import { describe, expect, test } from "bun:test"
import { Effect, Exit } from "effect"
import { KiloAutoPreview } from "../src/index.js"

const LIVE_FIXTURE: KiloAutoPreview.GatewayPreviewResponse = {
  model: "google/gemini-2.5-flash-lite",
  taskType: "implementation",
  subtaskType: "feature_development",
  classifierAttributes: {
    contextComplexity: "medium",
    reasoningComplexity: "medium",
    riskLevel: "low",
    executionMode: "code_change",
    requiresTools: true,
  },
}

describe("KiloAutoPreview", () => {
  test("resolves efficient vs frontier profile from explicit profile or current auto model", () => {
    expect(KiloAutoPreview.resolveProfile({ profile: "frontier" })).toBe("frontier")
    expect(KiloAutoPreview.resolveProfile({ currentModel: { id: "kilo-auto/frontier" } })).toBe("frontier")
    expect(KiloAutoPreview.resolveProfile({ currentModel: { id: "kilo-auto/efficient" } })).toBe("efficient")
    expect(KiloAutoPreview.resolveProfile({ currentModel: { id: "anthropic/claude-opus-4.6" } })).toBe("efficient")
    expect(KiloAutoPreview.resolveProfile({})).toBe("efficient")
  })

  test("resolves the gateway preview URL across default, AI gateway override, API URL, and custom servers", () => {
    expect(KiloAutoPreview.previewUrl(undefined, {})).toBe("https://ai-gateway.kilo.ai/api/v1/auto-routing/preview")
    expect(
      KiloAutoPreview.previewUrl(undefined, { KILO_AI_GATEWAY_URL: "http://localhost:3010/api/v1" }),
    ).toBe("http://localhost:3010/api/v1/auto-routing/preview")
    expect(KiloAutoPreview.previewUrl(undefined, { KILO_API_URL: "http://localhost:3000" })).toBe(
      "http://localhost:3000/api/gateway/v1/auto-routing/preview",
    )
    expect(KiloAutoPreview.previewUrl("https://custom.example.com/prefix", {})).toBe(
      "https://custom.example.com/prefix/api/gateway/auto-routing/preview",
    )
  })

  test("maps live gateway classification, taxonomy labels, attributes, and resolved model name", () => {
    const result = KiloAutoPreview.mapGatewayResponse({
      profile: "efficient",
      gateway: LIVE_FIXTURE,
      resolveModelName: (id) => (id === "google/gemini-2.5-flash-lite" ? "Gemini 2.5 Flash Lite" : undefined),
    })

    expect(result).toEqual({
      profile: "efficient",
      task: {
        category: "Implementation · Feature Development",
        summary: "Adding user-facing or system-facing behavior with product or runtime impact.",
      },
      attributes: {
        contextComplexity: "Medium",
        reasoningComplexity: "Medium",
        risk: { level: "low" },
        executionMode: "Code change",
        toolsRequired: true,
      },
      selection: {
        modelID: "google/gemini-2.5-flash-lite",
        modelName: "Gemini 2.5 Flash Lite",
        rationale: null,
      },
      candidates: [],
      recommendation: null,
      illustrative: false,
    })
  })

  test("maps a null gateway model to selection: null and falls back to humanized labels for unknown taxonomy IDs", () => {
    const result = KiloAutoPreview.mapGatewayResponse({
      profile: "frontier",
      gateway: {
        model: null,
        taskType: "planning_design",
        subtaskType: "technical_planning",
        classifierAttributes: {
          contextComplexity: "large",
          reasoningComplexity: "high",
          riskLevel: "high",
          executionMode: "multi_step_project",
          requiresTools: false,
        },
      },
    })

    expect(result.selection).toBeNull()
    expect(result.task.category).toBe("Planning and Design · Technical Planning")
    expect(result.attributes).toEqual({
      contextComplexity: "Large",
      reasoningComplexity: "High",
      risk: { level: "high" },
      executionMode: "Multi-step project",
      toolsRequired: false,
    })
    expect(result.candidates).toEqual([])
    expect(result.recommendation).toBeNull()
    expect(result.illustrative).toBe(false)

    const unknown = KiloAutoPreview.mapGatewayResponse({
      profile: "efficient",
      gateway: {
        ...LIVE_FIXTURE,
        taskType: "future_category",
        subtaskType: "custom_subtask",
      },
    })
    expect(unknown.task).toEqual({
      category: "Future category · Custom subtask",
      summary: "",
    })
  })

  test("posts JSON payload with 8000-char prompt cap, bearer/org headers, and no-store/redirect:error", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = []
    const longPrompt = `  ${"a".repeat(9_000)}  `

    const result = await Effect.runPromise(
      KiloAutoPreview.request({
        url: "https://ai-gateway.kilo.ai/api/v1/auto-routing/preview",
        headers: {
          authorization: "Bearer test-token",
          "X-KILOCODE-ORGANIZATIONID": "org-123",
        },
        prompt: longPrompt,
        profile: "frontier",
        resolveModelName: () => "Gemini 2.5 Flash Lite",
        fetch: async (url, init) => {
          calls.push({ url, init })
          return Response.json(LIVE_FIXTURE)
        },
      }),
    )

    expect(result.profile).toBe("frontier")
    expect(result.selection?.modelName).toBe("Gemini 2.5 Flash Lite")
    expect(result.illustrative).toBe(false)
    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe("https://ai-gateway.kilo.ai/api/v1/auto-routing/preview")
    expect(calls[0]?.init.method).toBe("POST")
    expect(calls[0]?.init.redirect).toBe("error")
    expect(calls[0]?.init.cache).toBe("no-store")
    const headers = new Headers(calls[0]?.init.headers)
    expect(headers.get("authorization")).toBe("Bearer test-token")
    expect(headers.get("X-KILOCODE-ORGANIZATIONID")).toBe("org-123")
    expect(headers.get("content-type")).toBe("application/json")
    const sent = JSON.parse(String(calls[0]?.init.body)) as { prompt: string; profile: string }
    expect(sent.profile).toBe("frontier")
    expect(sent.prompt).toHaveLength(KiloAutoPreview.MAX_PROMPT_CHARS)
  })

  test("maps gateway HTTP error statuses to typed PreviewErrors", async () => {
    const cases: ReadonlyArray<readonly [number, KiloAutoPreview.PreviewErrorKind]> = [
      [429, "rate_limited"],
      [401, "unauthorized"],
      [402, "payment_required"],
      [403, "forbidden"],
      [400, "invalid"],
      [413, "invalid"],
      [503, "unavailable"],
    ]

    for (const [status, expected] of cases) {
      const exit = await Effect.runPromiseExit(
        KiloAutoPreview.request({
          url: "https://ai-gateway.kilo.ai/api/v1/auto-routing/preview",
          prompt: "Refactor auth helper",
          profile: "efficient",
          fetch: async () => Response.json({ error: "gateway_error" }, { status }),
        }),
      )
      expect(Exit.isFailure(exit)).toBe(true)
      if (Exit.isFailure(exit)) {
        const failure = exit.cause.reasons.find((reason) => reason._tag === "Fail")
        expect(failure?._tag === "Fail" && failure.error instanceof KiloAutoPreview.PreviewError).toBe(true)
        if (failure?._tag === "Fail") {
          expect(failure.error.kind).toBe(expected)
        }
      }
    }
  })

  test("fails with unavailable when fetch throws or response schema is invalid", async () => {
    const networkExit = await Effect.runPromiseExit(
      KiloAutoPreview.request({
        url: "http://localhost:3010/api/v1/auto-routing/preview",
        prompt: "Refactor auth helper",
        profile: "efficient",
        fetch: async () => {
          throw new Error("ECONNREFUSED")
        },
      }),
    )
    expect(Exit.isFailure(networkExit)).toBe(true)

    const schemaExit = await Effect.runPromiseExit(
      KiloAutoPreview.request({
        url: "http://localhost:3010/api/v1/auto-routing/preview",
        prompt: "Refactor auth helper",
        profile: "efficient",
        fetch: async () => Response.json({ unexpected: true }),
      }),
    )
    expect(Exit.isFailure(schemaExit)).toBe(true)
  })
})
