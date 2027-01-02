// kilocode_change - new file
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import {
  buildSpawnEnv as buildV1,
  createKiloServer as createServerV1,
  createKiloTui as createTuiV1,
} from "../src/server"
import { buildSpawnEnv as buildV2, createKiloServer as createServerV2, createKiloTui as createTuiV2 } from "../src/v2/server"

const originalFile = process.env.KILO_CONFIG_CONTENT_FILE
const originalContent = process.env.KILO_CONFIG_CONTENT

beforeEach(() => {
  delete process.env.KILO_CONFIG_CONTENT_FILE
  delete process.env.KILO_CONFIG_CONTENT
})

afterEach(() => {
  if (originalFile === undefined) delete process.env.KILO_CONFIG_CONTENT_FILE
  else process.env.KILO_CONFIG_CONTENT_FILE = originalFile
  if (originalContent === undefined) delete process.env.KILO_CONFIG_CONTENT
  else process.env.KILO_CONFIG_CONTENT = originalContent
})

for (const [version, build, createServer, createTui] of [
  ["v1", buildV1, createServerV1, createTuiV1],
  ["v2", buildV2, createServerV2, createTuiV2],
] as const) {
  describe(`sdk ${version} config file env`, () => {
    test("omits KILO_CONFIG_CONTENT when file env is set and no options.config is given", () => {
      process.env.KILO_CONFIG_CONTENT_FILE = "/tmp/config.jsonc"
      process.env.KILO_CONFIG_CONTENT = '{"username":"inline"}'
      const env = build(undefined)
      expect(env.KILO_CONFIG_CONTENT_FILE).toBe("/tmp/config.jsonc")
      expect("KILO_CONFIG_CONTENT" in env).toBe(false)
    })

    test("throws a clear error when file env and options.config are both supplied", () => {
      process.env.KILO_CONFIG_CONTENT_FILE = "/tmp/config.jsonc"
      expect(() => build({ model: "test/model" })).toThrow("KILO_CONFIG_CONTENT_FILE")
      expect(() => createTui({ config: { model: "test/model" } })).toThrow("KILO_CONFIG_CONTENT_FILE")
    })

    test("rejects createKiloServer before spawning when both sources are supplied", async () => {
      process.env.KILO_CONFIG_CONTENT_FILE = "/tmp/config.jsonc"
      await expect(createServer({ config: { model: "test/model" } })).rejects.toThrow("KILO_CONFIG_CONTENT_FILE")
    })

    test("keeps inline config behavior without the file env", () => {
      const env = build({ model: "test/model" })
      expect(JSON.parse(env.KILO_CONFIG_CONTENT ?? "{}")).toMatchObject({ model: "test/model" })
    })
  })
}
