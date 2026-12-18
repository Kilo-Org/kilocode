import { afterEach, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { verify } from "../../script/verify-vsix"

const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function fixture(content: string, entry = "extension/bin/kilo") {
  const dir = await mkdtemp(join(tmpdir(), "kilo-vsix-verify-"))
  dirs.push(dir)
  const root = join(dir, "root")
  const binary = join(dir, "kilo")
  const file = join(dir, "kilo.vsix")
  await mkdir(join(root, "extension", "bin"), { recursive: true })
  await Bun.write(binary, content)
  if (entry) await Bun.write(join(root, entry), content)
  const proc = Bun.spawn(["zip", "-q", "-r", file, "extension"], {
    cwd: root,
    stderr: "pipe",
    windowsHide: true,
  })
  const [code, stderr] = await Promise.all([proc.exited, new Response(proc.stderr).text()])
  if (code !== 0) throw new Error(`Could not create VSIX fixture: ${stderr.trim() || `zip exited ${code}`}`)
  return { file, binary }
}

describe("VSIX CLI verification", () => {
  test("accepts the exact selected CLI bytes", async () => {
    const input = await fixture("selected-cli")
    await expect(verify({ ...input, entry: "extension/bin/kilo" })).resolves.toMatch(/^[a-f0-9]{64}$/)
  })

  test("rejects a missing embedded CLI", async () => {
    const input = await fixture("selected-cli", "extension/bin/other")
    await expect(verify({ ...input, entry: "extension/bin/kilo" })).rejects.toThrow(
      "must contain exactly one extension/bin/kilo; found 0",
    )
  })

  test("rejects different embedded CLI bytes", async () => {
    const input = await fixture("packaged-cli")
    await Bun.write(input.binary, "selected-cli")
    await expect(verify({ ...input, entry: "extension/bin/kilo" })).rejects.toThrow(/embeds .* expected/)
  })
})
