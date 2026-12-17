import { expect, test } from "bun:test"
import { storage, translate } from "../src/env"

test.each([undefined, "0", "1"])("startup defaults preserve an explicit host setting (%s)", (setting) => {
  const env = {
    OPENCODE_TUI_USE_PINNED_MODE: setting,
    OPENCODE_TUI_OVERLAP_STARTUP: setting,
    OPENCODE_TUI_PRESERVE_ACTIONS: setting,
  }
  translate(env)
  expect(env.OPENCODE_TUI_USE_PINNED_MODE).toBe(setting ?? "1")
  expect(env.OPENCODE_TUI_OVERLAP_STARTUP).toBe(setting ?? "1")
  expect(env.OPENCODE_TUI_PRESERVE_ACTIONS).toBe(setting ?? "1")
})

test("KILO_ variables reach their OPENCODE_ name, and the Kilo name wins", () => {
  const env: Record<string, string | undefined> = {
    KILO_CLIENT: "kilo",
    OPENCODE_CLIENT: "opencode",
    KILO_DISABLE_AUTOUPDATE: "1",
    OPENCODE_MODELS_URL: "https://models.example.test",
  }
  translate(env)
  expect(env.OPENCODE_CLIENT).toBe("kilo")
  expect(env.OPENCODE_TUI_KEYLESS_PROVIDER).toBe("kilo")
  expect(env.OPENCODE_DISABLE_AUTOUPDATE).toBe("1")
  expect(env.OPENCODE_MODELS_URL).toBe("https://models.example.test")
})

test("KILO_TEST_HOME overrides the home directory as OPENCODE_TEST_HOME", () => {
  const env: Record<string, string | undefined> = { KILO_TEST_HOME: "/tmp/kilo-home" }
  translate(env)
  expect(env.OPENCODE_TEST_HOME).toBe("/tmp/kilo-home")
})

test("the Kilo Gateway token does not become the OpenCode Zen key", () => {
  const env: Record<string, string | undefined> = { KILO_API_KEY: "kilo-token" }
  translate(env)
  expect(env.OPENCODE_API_KEY).toBeUndefined()
})

test("KILO_CONFIG and KILO_DB reach their OPENCODE_ names, KILO_CONFIG_DIR stays an extra config directory", () => {
  const env: Record<string, string | undefined> = {
    KILO_CONFIG: "/config/kilo.json",
    KILO_CONFIG_DIR: "/desktop/config",
    KILO_DB: "/data/kilo.db",
  }
  translate(env)
  expect(env.OPENCODE_CONFIG).toBe("/config/kilo.json")
  expect(env.OPENCODE_DB).toBe("/data/kilo.db")
  // OPENCODE_CONFIG_DIR would replace the global config directory.
  expect(env.OPENCODE_CONFIG_DIR).toBeUndefined()
  expect(env.KILO_CONFIG_DIR).toBe("/desktop/config")
  expect(storage).not.toContain("CONFIG_DIR")
})

test("the KILO2_ names have no effect", () => {
  const env: Record<string, string | undefined> = {
    KILO2_CONFIG: "/v2/kilo2.json",
    KILO2_CONFIG_DIR: "/v2/config",
    KILO2_DB: "/v2/kilo2.db",
  }
  translate(env)
  expect(env.OPENCODE_CONFIG).toBeUndefined()
  expect(env.OPENCODE_CONFIG_DIR).toBeUndefined()
  expect(env.OPENCODE_DB).toBeUndefined()
})
