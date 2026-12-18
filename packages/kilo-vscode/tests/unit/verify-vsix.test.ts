import { afterEach, describe, expect, test } from "bun:test"
import { createWriteStream } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { verify } from "../../script/verify-vsix"

const dirs: string[] = []
const require = createRequire(import.meta.url)
const load = createRequire(require.resolve("@vscode/vsce"))
const Yazl = (
  load("yazl") as {
    ZipFile: new () => {
      outputStream: Readable
      addBuffer(data: Buffer, path: string): void
      end(): void
    }
  }
).ZipFile

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function fixture(
  content: string,
  entries: Array<{ path: string; content: string }> = [{ path: "extension/bin/kilo", content }],
) {
  const dir = await mkdtemp(join(tmpdir(), "kilo-vsix-verify-"))
  dirs.push(dir)
  const binary = join(dir, "kilo")
  const file = join(dir, "kilo.vsix")
  await Bun.write(binary, content)
  const zip = new Yazl()
  for (const entry of entries) zip.addBuffer(Buffer.from(entry.content), entry.path)
  const output = pipeline(zip.outputStream, createWriteStream(file))
  zip.end()
  await output
  return { file, binary }
}

describe("VSIX CLI verification", () => {
  test("accepts the exact selected CLI bytes", async () => {
    const input = await fixture("selected-cli")
    await expect(verify({ ...input, entry: "extension/bin/kilo" })).resolves.toMatch(/^[a-f0-9]{64}$/)
  })

  test("rejects a missing embedded CLI", async () => {
    const input = await fixture("selected-cli", [{ path: "extension/bin/other", content: "selected-cli" }])
    await expect(verify({ ...input, entry: "extension/bin/kilo" })).rejects.toThrow(
      "must contain exactly one extension/bin/kilo; found 0",
    )
  })

  test("rejects a differently cased embedded CLI entry", async () => {
    const input = await fixture("selected-cli", [{ path: "extension/bin/Kilo", content: "selected-cli" }])
    await expect(verify({ ...input, entry: "extension/bin/kilo" })).rejects.toThrow(
      "must contain exactly one extension/bin/kilo; found 0",
    )
  })

  test("rejects different embedded CLI bytes", async () => {
    const input = await fixture("packaged-cli")
    await Bun.write(input.binary, "selected-cli")
    await expect(verify({ ...input, entry: "extension/bin/kilo" })).rejects.toThrow(/embeds .* expected/)
  })

  test("rejects duplicate embedded CLI entries", async () => {
    const input = await fixture("selected-cli", [
      { path: "extension/bin/kilo", content: "selected-cli" },
      { path: "extension/bin/kilo", content: "selected-cli" },
    ])
    await expect(verify({ ...input, entry: "extension/bin/kilo" })).rejects.toThrow(
      "must contain exactly one extension/bin/kilo; found 2",
    )
  })
})
