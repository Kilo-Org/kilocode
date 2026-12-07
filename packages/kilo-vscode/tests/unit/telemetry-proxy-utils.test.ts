import { describe, it, expect } from "bun:test"
import {
  buildTelemetryPayload,
  buildTelemetryAuthHeader,
  telemetryCapture,
} from "../../src/services/telemetry/telemetry-proxy-utils"

describe("buildTelemetryPayload", () => {
  it("includes event name in payload", () => {
    const result = buildTelemetryPayload("test.event", {}, undefined)
    expect(result.event).toBe("test.event")
  })

  it("merges provider properties with event properties", () => {
    const result = buildTelemetryPayload("test.event", { eventProp: "value" }, { providerProp: "providerValue" })
    expect(result.properties.eventProp).toBe("value")
    expect(result.properties.providerProp).toBe("providerValue")
  })

  it("event properties override provider properties", () => {
    const result = buildTelemetryPayload("test.event", { shared: "from-event" }, { shared: "from-provider" })
    expect(result.properties.shared).toBe("from-event")
  })

  it("handles undefined event properties", () => {
    const result = buildTelemetryPayload("test.event", undefined, { providerProp: "x" })
    expect(result.properties.providerProp).toBe("x")
  })

  it("handles undefined provider properties", () => {
    const result = buildTelemetryPayload("test.event", { key: "val" }, undefined)
    expect(result.properties.key).toBe("val")
  })

  it("handles both undefined", () => {
    const result = buildTelemetryPayload("test.event", undefined, undefined)
    expect(result.properties).toEqual({})
  })

  it("keeps trusted route arguments separate from supplied analytics properties", () => {
    const route = {
      directory: "/example/worktree directory",
      workspace: "wrk_actual",
      sessionID: "ses_actual",
      messageID: "msg_actual",
    }
    const payload = buildTelemetryPayload("Feedback Submitted", { sessionID: "ses_forged" }, undefined, route)
    const url = telemetryCapture("http://127.0.0.1:3000", route)
    expect(payload.target).toEqual({ sessionID: "ses_actual", messageID: "msg_actual" })
    expect(url.searchParams.get("directory")).toBe(route.directory)
    expect(url.searchParams.get("workspace")).toBe(route.workspace)
    expect(url.searchParams.has("sessionID")).toBe(false)
  })
})

describe("buildTelemetryAuthHeader", () => {
  it("returns a Basic auth header string", () => {
    const result = buildTelemetryAuthHeader("mypassword")
    expect(result.startsWith("Basic ")).toBe(true)
  })

  it("encodes kilo:password in base64", () => {
    const result = buildTelemetryAuthHeader("secret")
    const encoded = Buffer.from("kilo:secret").toString("base64")
    expect(result).toBe(`Basic ${encoded}`)
  })

  it("handles empty password", () => {
    const result = buildTelemetryAuthHeader("")
    const encoded = Buffer.from("kilo:").toString("base64")
    expect(result).toBe(`Basic ${encoded}`)
  })
})
