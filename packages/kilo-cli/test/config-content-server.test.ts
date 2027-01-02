import { expect, test } from "bun:test"
import path from "node:path"
import { run, temporary } from "./fixtures/branding-run"

const command = [process.execPath, "dev", "models", "--standalone"]

test("the standalone server sees the client's file-backed model", async () => {
  await using root = await temporary()
  const file = path.join(root.path, "overlay.json")
  await Bun.write(
    file,
    JSON.stringify({
      providers: {
        fixture: {
          package: "@opencode/ai/providers/openai-compatible",
          settings: { apiKey: "fixture", baseURL: "http://127.0.0.1:1/v1" },
          models: { "file-only": { limit: { context: 100_000, output: 4_000 } } },
        },
      },
    }).padEnd(160 * 1024),
  )
  const output = await run(command, root.path, true, 0, { KILO_CONFIG_CONTENT_FILE: file })
  expect(output).toContain("fixture/file-only")
}, 60_000)

test("a client rejects a descriptor before spawning a standalone server", async () => {
  await using root = await temporary()
  const output = await run(command, root.path, true, 1, { OPENCODE_CONFIG_CONTENT_FILE: "/proc/self/fd/3" })
  expect(output).toContain("descriptors require direct `kilo serve`")
}, 60_000)
