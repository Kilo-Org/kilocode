import { afterEach, describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { createWriteStream } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { inspect, verify } from "../../script/verify-vsix"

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

describe("VSIX identity inspection", () => {
  const manifest = (version: string) => ({ path: "extension/package.json", content: JSON.stringify({ version }) })

  test("returns extension version and archive/Core digests", async () => {
    const input = await fixture("selected-cli", [
      { path: "extension/bin/kilo", content: "selected-cli" },
      manifest("7.11.3"),
    ])
    const result = await inspect({ file: input.file, entry: "extension/bin/kilo" })
    expect(result.version).toBe("7.11.3")
    expect(result.vsixSha256).toBe(createHash("sha256").update(await Bun.file(input.file).bytes()).digest("hex"))
    expect(result.coreSha256).toBe(createHash("sha256").update("selected-cli").digest("hex"))
  })

  test("rejects a missing extension manifest or version", async () => {
    const missing = await fixture("selected-cli")
    await expect(inspect({ file: missing.file, entry: "extension/bin/kilo" })).rejects.toThrow(
      "does not contain extension/package.json",
    )
    const invalid = await fixture("selected-cli", [
      { path: "extension/bin/kilo", content: "selected-cli" },
      { path: "extension/package.json", content: "not-json" },
    ])
    await expect(inspect({ file: invalid.file, entry: "extension/bin/kilo" })).rejects.toThrow(
      "has an invalid extension/package.json",
    )
    const empty = await fixture("selected-cli", [
      { path: "extension/bin/kilo", content: "selected-cli" },
      manifest(""),
    ])
    await expect(inspect({ file: empty.file, entry: "extension/bin/kilo" })).rejects.toThrow(
      "extension/package.json has no version",
    )
  })

  test("rejects duplicate or differently cased embedded Core entries", async () => {
    const duplicate = await fixture("selected-cli", [
      { path: "extension/bin/kilo", content: "selected-cli" },
      { path: "extension/bin/kilo", content: "selected-cli" },
      manifest("7.11.3"),
    ])
    await expect(inspect({ file: duplicate.file, entry: "extension/bin/kilo" })).rejects.toThrow(
      "must contain exactly one extension/bin/kilo; found 2",
    )
    const cased = await fixture("selected-cli", [
      { path: "extension/bin/Kilo", content: "selected-cli" },
      manifest("7.11.3"),
    ])
    await expect(inspect({ file: cased.file, entry: "extension/bin/kilo" })).rejects.toThrow(
      "must contain exactly one extension/bin/kilo; found 0",
    )
  })
})
