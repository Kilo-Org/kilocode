import { describe, test, expect, spyOn } from "bun:test"
import { Client } from "../client.js"
import { TelemetryEvent } from "../events.js"
import { Telemetry } from "../telemetry.js"
import {
  clientSurfaceFromEnv,
  sanitizeClientFailure,
  sanitizeClientFailureReason,
} from "../client-failure.js"

describe("sanitizeClientFailureReason", () => {
  test("keeps bounded allowlisted slugs", () => {
    expect(sanitizeClientFailureReason("already_signed_in")).toBe("already_signed_in")
    expect(sanitizeClientFailureReason("Already Signed In")).toBe("already_signed_in")
    expect(sanitizeClientFailureReason("rate_limited")).toBe("rate_limited")
  })

  test("collapses unsafe free text and PII to unknown", () => {
    expect(sanitizeClientFailureReason("login failed for user@example.com with token abc123")).toBe("unknown")
    expect(sanitizeClientFailureReason("/home/user/.config/kilo/auth.json is corrupt")).toBe("unknown")
    expect(sanitizeClientFailureReason("Bearer sk-secret-value")).toBe("unknown")
    expect(sanitizeClientFailureReason("")).toBe("unknown")
    expect(sanitizeClientFailureReason(undefined)).toBe("unknown")
    expect(sanitizeClientFailureReason(401)).toBe("unknown")
  })
})

describe("sanitizeClientFailure", () => {
  test("accepts a bounded failure and fills the app version", () => {
    expect(
      sanitizeClientFailure(
        { surface: "vscode", flow: "profile_load", reason: "inactive", http_status: 401 },
        "7.10.0",
      ),
    ).toEqual({
      surface: "vscode",
      flow: "profile_load",
      reason: "inactive",
      http_status: 401,
      app_version: "7.10.0",
    })
  })

  test("rejects unknown surfaces and flows instead of guessing", () => {
    expect(sanitizeClientFailure({ surface: "browser", flow: "sign_in", reason: "denied" })).toBeNull()
    expect(sanitizeClientFailure({ surface: "cli", flow: "delete_account", reason: "denied" })).toBeNull()
    expect(sanitizeClientFailure(null)).toBeNull()
    expect(sanitizeClientFailure("sign_in failed")).toBeNull()
  })

  test("drops out-of-range statuses and unsafe versions, strips extra fields", () => {
    const clean = sanitizeClientFailure({
      surface: "cli",
      flow: "sign_in",
      reason: "denied for user@example.com",
      http_status: 9999,
      app_version: "7.10.0; rm -rf /",
      email: "user@example.com",
      token: "secret",
      message: "raw provider error with prompt text",
    })
    expect(clean).toEqual({ surface: "cli", flow: "sign_in", reason: "unknown", app_version: "unknown" })
    expect(JSON.stringify(clean)).not.toContain("user@example.com")
    expect(JSON.stringify(clean)).not.toContain("secret")
    expect(JSON.stringify(clean)).not.toContain("prompt")
  })
})

describe("clientSurfaceFromEnv", () => {
  test("maps host env to bounded surfaces", () => {
    expect(clientSurfaceFromEnv({ KILO_PLATFORM: "vscode" })).toBe("vscode")
    expect(clientSurfaceFromEnv({ KILO_PLATFORM: "jetbrains" })).toBe("jetbrains")
    expect(clientSurfaceFromEnv({ KILO_CLIENT: "desktop" })).toBe("desktop")
    expect(clientSurfaceFromEnv({})).toBe("cli")
    expect(clientSurfaceFromEnv({ KILO_PLATFORM: "acp" })).toBe("cli")
  })
})

describe("Telemetry.trackClientFailure", () => {
  test("emits client_flow_failed with sanitized bounded fields when enabled", () => {
    const enabled = spyOn(Client, "isEnabled").mockReturnValue(true)
    const capture = spyOn(Client, "capture").mockReturnValue(true)
    try {
      const sent = Telemetry.trackClientFailure({
        surface: "cli",
        flow: "sign_in",
        reason: "already_signed_in",
        http_status: 409,
      })
      expect(sent).toBe(true)
      expect(capture).toHaveBeenCalledWith(
        TelemetryEvent.CLIENT_FAILURE,
        expect.objectContaining({
          surface: "cli",
          flow: "sign_in",
          reason: "already_signed_in",
          http_status: 409,
          app_version: expect.any(String),
        }),
        Telemetry.neutral,
      )
      expect(String(TelemetryEvent.CLIENT_FAILURE)).toBe("client_flow_failed")
    } finally {
      enabled.mockRestore()
      capture.mockRestore()
    }
  })

  test("emits nothing when telemetry consent is off", () => {
    const enabled = spyOn(Client, "isEnabled").mockReturnValue(false)
    const capture = spyOn(Client, "capture").mockReturnValue(true)
    try {
      const sent = Telemetry.trackClientFailure({
        surface: "vscode",
        flow: "profile_load",
        reason: "inactive",
        http_status: 401,
      })
      expect(sent).toBe(false)
      expect(capture).not.toHaveBeenCalled()
    } finally {
      enabled.mockRestore()
      capture.mockRestore()
    }
  })

  test("KILO_TELEMETRY_LEVEL=off keeps trackClientFailure from capturing anything", () => {
    const before = process.env.KILO_TELEMETRY_LEVEL
    const capture = spyOn(Client, "capture").mockReturnValue(true)
    process.env.KILO_TELEMETRY_LEVEL = "off"
    try {
      expect(Telemetry.level(true)).toBe(false)
      expect(Telemetry.setEnabled(true)).toBe(false)
      const sent = Telemetry.trackClientFailure({
        surface: "cli",
        flow: "sign_in",
        reason: "already_signed_in",
        http_status: 409,
      })
      expect(sent).toBe(false)
      expect(capture).not.toHaveBeenCalled()
    } finally {
      capture.mockRestore()
      if (before === undefined) delete process.env.KILO_TELEMETRY_LEVEL
      else process.env.KILO_TELEMETRY_LEVEL = before
      Telemetry.setEnabled(false)
    }
  })

  test("never throws on hostile input", () => {
    const enabled = spyOn(Client, "isEnabled").mockReturnValue(true)
    const capture = spyOn(Client, "capture").mockImplementation(() => {
      throw new Error("posthog down")
    })
    try {
      expect(
        Telemetry.trackClientFailure({
          surface: "cli",
          flow: "model_catalog",
          reason: "catalog_miss",
        }),
      ).toBe(false)
    } finally {
      enabled.mockRestore()
      capture.mockRestore()
    }
  })
})
