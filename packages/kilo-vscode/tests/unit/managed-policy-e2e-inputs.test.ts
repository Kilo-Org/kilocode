import { afterEach, describe, expect, it } from "bun:test"
import {
  chmodSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { rm } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pipeline } from "node:stream/promises"
import type { Readable } from "node:stream"
import { UsageError } from "../../tests/managed-policy-e2e/errors"
import {
  EMBEDDED_CLI_ENTRY,
  INPUTS_CLI_FILE,
  INPUTS_DRIVER_DIR,
  INPUTS_KIND,
  INPUTS_MANIFEST_FILE,
  INPUTS_MANIFEST_VERSION,
  INPUTS_VSIX_FILE,
  assertSeparatedRoots,
  loadPackagedInputs,
  parseInputsManifest,
  preparePackageRoot,
  writeInputsPackage,
  type InputsManifest,
} from "../../tests/managed-policy-e2e/inputs"
import {
  assertDriverBundle,
  missingDriverFiles,
  sha256Directory,
  sha256File,
} from "../../tests/managed-policy-e2e/integrity"
import { VSCODE_COMMIT, VSCODE_IMAGE, VSCODE_SHA256, VSCODE_VERSION } from "../../tests/managed-policy-e2e/plan"
import {
  SESSION_EVENTS_FILE,
  createSessionRecorder,
  listSessionInteractions,
  resolveSessionInteraction,
  type SessionInteraction,
} from "../../tests/managed-policy-e2e/session"
import { verifyEntry } from "../../script/verify-vsix"

const dirs: string[] = []
const require = createRequire(import.meta.url)
const load = createRequire(require.resolve("@vscode/vsce"))
const ZipFile = (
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

function temp(prefix = "kilo-inputs-test-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

function elf(machine: number): Buffer {
  const bytes = Buffer.alloc(64)
  bytes.set([0x7f, 0x45, 0x4c, 0x46], 0)
  bytes[4] = 2
  bytes[5] = 1
  bytes[6] = 1
  bytes[18] = machine & 0xff
  bytes[19] = (machine >> 8) & 0xff
  return bytes
}

async function writeZip(file: string, entries: Array<{ path: string; content: Buffer }>): Promise<void> {
  const zip = new ZipFile()
  for (const entry of entries) zip.addBuffer(entry.content, entry.path)
  const output = pipeline(zip.outputStream, createWriteStream(file))
  zip.end()
  await output
}

function writeDriver(dir: string): void {
  mkdirSync(join(dir, "node_modules", "playwright-core"), { recursive: true })
  writeFileSync(join(dir, "driver.js"), "driver")
  writeFileSync(join(dir, "seed-needs-organization.js"), "seed")
  writeFileSync(join(dir, "mcp-lifecycle-stdio.js"), "mcp")
  writeFileSync(join(dir, "node_modules", "playwright-core", "package.json"), "{}")
}

function manifestFor(input: { vsix: string; cli: string; driver: string }): InputsManifest {
  return {
    schemaVersion: INPUTS_MANIFEST_VERSION,
    kind: INPUTS_KIND,
    commit: "c".repeat(40),
    target: { arch: "arm64", target: "linux-arm64", platform: "linux/arm64" },
    vscode: {
      version: VSCODE_VERSION,
      commit: VSCODE_COMMIT,
      archiveSha256: VSCODE_SHA256.arm64,
    },
    image: { ref: VSCODE_IMAGE, platform: "linux/arm64" },
    files: { vsix: INPUTS_VSIX_FILE, cli: INPUTS_CLI_FILE, driver: INPUTS_DRIVER_DIR },
    entry: EMBEDDED_CLI_ENTRY,
    digests: {
      vsix: input.vsix,
      embeddedCli: input.cli,
      driver: input.driver,
      image: "e".repeat(64),
    },
  }
}

async function fixture(
  options: { cli?: Buffer; embedded?: Buffer; driver?: boolean; manifest?: (manifest: InputsManifest) => void } = {},
) {
  const dir = temp()
  const cli = options.cli ?? elf(0xb7)
  const embedded = options.embedded ?? cli
  writeFileSync(join(dir, INPUTS_CLI_FILE), cli)
  if (process.platform !== "win32") chmodSync(join(dir, INPUTS_CLI_FILE), 0o755)
  const vsix = join(dir, INPUTS_VSIX_FILE)
  await writeZip(vsix, [{ path: EMBEDDED_CLI_ENTRY, content: embedded }])
  const driver = join(dir, INPUTS_DRIVER_DIR)
  if (options.driver !== false) writeDriver(driver)
  const manifest = manifestFor({
    vsix: sha256File(vsix),
    cli: sha256File(join(dir, INPUTS_CLI_FILE)),
    driver: options.driver === false ? "f".repeat(64) : sha256Directory(driver),
  })
  options.manifest?.(manifest)
  writeFileSync(join(dir, INPUTS_MANIFEST_FILE), JSON.stringify(manifest))
  return { dir, cli, manifest, vsix, driver }
}

describe("managed-policy input integrity", () => {
  it("hashes driver directories deterministically and rejects missing or changed bundles", () => {
    const left = temp()
    const right = temp()
    writeDriver(left)
    writeDriver(right)
    const baseline = sha256Directory(left)
    expect(baseline).toBe(sha256Directory(right))
    expect(missingDriverFiles(left)).toEqual([])
    expect(() => assertDriverBundle(left, baseline)).not.toThrow()

    rmSync(join(left, "driver.js"))
    expect(missingDriverFiles(left)).toEqual(["driver.js"])
    expect(() => assertDriverBundle(left, baseline)).toThrow("missing driver.js")

    writeFileSync(join(right, "driver.js"), "changed")
    const changed = sha256Directory(right)
    expect(changed).not.toBe(baseline)
    expect(() => assertDriverBundle(right, baseline)).toThrow("does not match expected")
  })

  it("rejects symlinks inside the driver bundle", () => {
    if (process.platform === "win32") return
    const dir = temp()
    writeDriver(dir)
    symlinkSync(join(dir, "driver.js"), join(dir, "linked.js"))
    expect(() => sha256Directory(dir)).toThrow("symlink")
  })
})

describe("managed-policy inputs manifest", () => {
  it("parses and validates a complete manifest", () => {
    const manifest = manifestFor({ vsix: "a".repeat(64), cli: "b".repeat(64), driver: "d".repeat(64) })
    expect(parseInputsManifest(manifest)).toEqual(manifest)
  })

  it("rejects unsupported versions, targets, pins, paths, and digests", () => {
    const base = manifestFor({ vsix: "a".repeat(64), cli: "b".repeat(64), driver: "d".repeat(64) })
    const mutate = (fn: (manifest: InputsManifest) => void) => {
      const manifest = structuredClone(base)
      fn(manifest)
      return () => parseInputsManifest(manifest)
    }
    expect(mutate((m) => ((m as { schemaVersion: number }).schemaVersion = 2))).toThrow("schemaVersion")
    expect(mutate((m) => ((m as { kind: string }).kind = "other"))).toThrow("kind")
    expect(mutate((m) => (m.commit = "short"))).toThrow("commit")
    expect(mutate((m) => (m.target = { arch: "x64", target: "linux-arm64", platform: "linux/arm64" }))).toThrow(
      "target",
    )
    expect(mutate((m) => (m.vscode.version = "1.0.0"))).toThrow("VS Code version")
    expect(mutate((m) => (m.vscode.commit = "other"))).toThrow("VS Code commit")
    expect(mutate((m) => (m.vscode.archiveSha256 = "9".repeat(64)))).toThrow("archive digest")
    expect(mutate((m) => (m.image.ref = "other:1"))).toThrow("image ref")
    expect(mutate((m) => (m.image.platform = "linux/amd64"))).toThrow("image platform")
    expect(mutate((m) => (m.files.vsix = "../escape.vsix"))).toThrow("Invalid inputs manifest path")
    expect(mutate((m) => (m.digests.vsix = "not-hex"))).toThrow("digest")
    expect(mutate((m) => (m.entry = "extension/bin/other"))).toThrow("entry")
  })

  it("keeps packaged inputs and writable artifacts separate", () => {
    expect(() => assertSeparatedRoots("/tmp/work/inputs", "/tmp/work/artifacts")).not.toThrow()
    expect(() => assertSeparatedRoots("/tmp/work/inputs", "/tmp/work/inputs")).toThrow("must be separate")
    expect(() => assertSeparatedRoots("/tmp/work/inputs", "/tmp/work/inputs/out")).toThrow("must be separate")
    expect(() => assertSeparatedRoots("/tmp/work/inputs", "/tmp/work")).toThrow("must be separate")
    if (process.platform !== "win32") {
      const real = temp()
      const inputs = join(real, "inputs")
      mkdirSync(inputs)
      const link = join(temp(), "link")
      symlinkSync(real, link)
      expect(() => assertSeparatedRoots(inputs, join(link, "inputs", "out"))).toThrow("must be separate")
    }
  })
})

describe("managed-policy packaged inputs loading", () => {
  it("validates independent VSIX, embedded CLI, driver, and image bindings", async () => {
    const input = await fixture()
    const loaded = await loadPackagedInputs({ dir: input.dir, verifyEmbedded: verifyEntry })
    expect(loaded.digests.vsix).toBe(input.manifest.digests.vsix)
    expect(loaded.digests.embeddedCli).toBe(input.manifest.digests.embeddedCli)
    expect(loaded.digests.driver).toBe(input.manifest.digests.driver)
    expect(loaded.digests.image).toBe(input.manifest.digests.image)
    expect(loaded.vsix).toBe(realpathSync(input.vsix))
    expect(loaded.seed.endsWith("seed-needs-organization.js")).toBe(true)
  })

  it("rejects non-executable CLI inputs before launch", async () => {
    if (process.platform === "win32") return
    const input = await fixture()
    chmodSync(join(input.dir, INPUTS_CLI_FILE), 0o644)
    await expect(loadPackagedInputs({ dir: input.dir, verifyEmbedded: verifyEntry })).rejects.toThrow("not executable")
  })

  it("rejects wrong ELF architecture and non-ELF CLI inputs before launch", async () => {
    const wrong = await fixture({ cli: elf(0x3e), embedded: elf(0x3e) })
    await expect(loadPackagedInputs({ dir: wrong.dir, verifyEmbedded: verifyEntry })).rejects.toThrow("Linux x64")
    const bytes = Buffer.from("not-an-elf-binary")
    const invalid = await fixture({ cli: bytes, embedded: bytes })
    await expect(loadPackagedInputs({ dir: invalid.dir, verifyEmbedded: verifyEntry })).rejects.toThrow(
      "not a 64-bit little-endian Linux ELF",
    )
  })

  it("rejects embedded CLI digest mismatches independently of the CLI file", async () => {
    const input = await fixture({ embedded: elf(0x3e) })
    await expect(loadPackagedInputs({ dir: input.dir, verifyEmbedded: verifyEntry })).rejects.toThrow(
      "VSIX embedded CLI digest",
    )
  })

  it("rejects VSIX, CLI, and manifest digest mismatches", async () => {
    const vsix = await fixture()
    writeFileSync(vsix.vsix, Buffer.from("changed-vsix"))
    await expect(loadPackagedInputs({ dir: vsix.dir, verifyEmbedded: verifyEntry })).rejects.toThrow(
      "Packaged VSIX digest",
    )

    const cli = await fixture()
    const bytes = Buffer.from(cli.cli)
    bytes[32] = 1
    writeFileSync(join(cli.dir, INPUTS_CLI_FILE), bytes)
    await expect(loadPackagedInputs({ dir: cli.dir, verifyEmbedded: verifyEntry })).rejects.toThrow(
      "Packaged CLI digest",
    )

    const manifest = await fixture({ manifest: (value) => (value.digests.embeddedCli = "0".repeat(64)) })
    await expect(loadPackagedInputs({ dir: manifest.dir, verifyEmbedded: verifyEntry })).rejects.toThrow(
      "embedded CLI digest",
    )
  })

  it("rejects missing drivers and symlinked packaged inputs", async () => {
    const missing = await fixture()
    rmSync(join(missing.driver, "driver.js"))
    await expect(loadPackagedInputs({ dir: missing.dir, verifyEmbedded: verifyEntry })).rejects.toThrow(
      "missing driver.js",
    )

    const absent = await fixture()
    rmSync(absent.driver, { recursive: true, force: true })
    await expect(loadPackagedInputs({ dir: absent.dir, verifyEmbedded: verifyEntry })).rejects.toThrow(
      "Packaged input is missing",
    )

    if (process.platform !== "win32") {
      const linked = await fixture()
      const external = join(temp(), "kilo")
      writeFileSync(external, linked.cli)
      rmSync(join(linked.dir, INPUTS_CLI_FILE))
      symlinkSync(external, join(linked.dir, INPUTS_CLI_FILE))
      await expect(loadPackagedInputs({ dir: linked.dir, verifyEmbedded: verifyEntry })).rejects.toThrow(
        "must not be a symlink",
      )
    }
  })

  it("writes sealed packages with independent digests and refuses unsafe outputs", async () => {
    const source = await fixture()
    const parent = temp()
    const target = join(parent, "nested", "package")
    const packaged = await writeInputsPackage({
      dir: target,
      vsix: source.vsix,
      cli: join(source.dir, INPUTS_CLI_FILE),
      driver: source.driver,
      commit: "c".repeat(40),
      target: { arch: "arm64", target: "linux-arm64", platform: "linux/arm64" },
      image: { ref: VSCODE_IMAGE, platform: "linux/arm64", digest: "e".repeat(64) },
      verifyEmbedded: verifyEntry,
    })
    expect(existsSync(join(target, INPUTS_MANIFEST_FILE))).toBe(true)
    expect(existsSync(join(target, INPUTS_VSIX_FILE))).toBe(true)
    expect(existsSync(join(target, INPUTS_CLI_FILE))).toBe(true)
    expect(existsSync(join(target, INPUTS_DRIVER_DIR, "driver.js"))).toBe(true)
    expect(packaged.digests.vsix).not.toBe(packaged.digests.embeddedCli)
    expect(packaged.digests.driver).toBe(source.manifest.digests.driver)
    expect(JSON.parse(readFileSync(join(target, INPUTS_MANIFEST_FILE), "utf8")).digests).toEqual(packaged.digests)

    const existing = temp()
    writeFileSync(join(existing, "stale.txt"), "x")
    expect(() => preparePackageRoot(existing)).toThrow("must be empty")

    if (process.platform !== "win32") {
      const writable = join(parent, "writable")
      mkdirSync(writable)
      chmodSync(writable, 0o777)
      expect(() => preparePackageRoot(writable)).toThrow("group- or world-writable")

      const actual = join(parent, "actual")
      mkdirSync(actual)
      const link = join(parent, "link")
      symlinkSync(actual, link, "dir")
      expect(() => preparePackageRoot(link)).toThrow("must not be a symlink")
    }
  })

  it("keeps the destination retryable when package validation fails", async () => {
    const bad = await fixture({ embedded: elf(0x3e) })
    const target = join(temp(), "retryable")
    const options = {
      dir: target,
      commit: "c".repeat(40),
      target: {
        arch: "arm64" as const,
        target: "linux-arm64" as const,
        platform: "linux/arm64" as const,
      },
      image: { ref: VSCODE_IMAGE, platform: "linux/arm64", digest: "e".repeat(64) },
      verifyEmbedded: verifyEntry,
    }
    await expect(
      writeInputsPackage({
        ...options,
        vsix: bad.vsix,
        cli: join(bad.dir, INPUTS_CLI_FILE),
        driver: bad.driver,
      }),
    ).rejects.toThrow("embedded CLI digest")
    expect(existsSync(target)).toBe(true)
    expect(readdirSync(target)).toEqual([])

    const good = await fixture()
    const packaged = await writeInputsPackage({
      ...options,
      vsix: good.vsix,
      cli: join(good.dir, INPUTS_CLI_FILE),
      driver: good.driver,
    })
    expect(packaged.root).toBe(realpathSync(target))
    expect(existsSync(join(target, INPUTS_MANIFEST_FILE))).toBe(true)
  })
})

describe("managed-policy registered session interactions", () => {
  it("registers and resolves sessions by id", () => {
    const rows = listSessionInteractions()
    expect(rows.map((row) => row.id)).toContain("workbench-input")
    expect(resolveSessionInteraction("workbench-input").expected).toBe("Finished workbench-input.")
    expect(() => resolveSessionInteraction("missing")).toThrow(UsageError)
    for (const id of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
      expect(() => resolveSessionInteraction(id)).toThrow(UsageError)
    }
  })

  it("records sanitized step events with sequences and monotonic offsets", () => {
    const dir = temp()
    const file = join(dir, SESSION_EVENTS_FILE)
    const session: SessionInteraction = resolveSessionInteraction("workbench-input")
    const recorder = createSessionRecorder(session, file)
    recorder.emit({ kind: "session.start", step: "session.start", action: "session", status: "started" })
    recorder.emit({
      kind: "step",
      step: "click-kilo-activity",
      action: "click",
      status: "passed",
      detail: "line1\nline2\t" + "x".repeat(400),
    })
    recorder.emit({ kind: "step", step: "visible-result", action: "assert", status: "passed" })
    recorder.emit({ kind: "session.end", step: "session.end", action: "session", status: "passed" })

    const lines = readFileSync(file, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>)
    expect(lines).toHaveLength(4)
    expect(lines.map((line) => line.sequence)).toEqual([1, 2, 3, 4])
    expect(lines.every((line) => line.schemaVersion === 1 && line.session === "workbench-input")).toBe(true)
    const offsets = lines.map((line) => line.offsetMs as number)
    expect(offsets.every((value, index) => index === 0 || value >= offsets[index - 1]!)).toBe(true)
    expect(lines[1]?.detail).toContain("line1 line2 ")
    expect((lines[1]?.detail as string).length).toBeLessThanOrEqual(300)
    expect(lines[2]?.detail).toBeUndefined()
  })

  it("redacts secret-like content before writing step events", () => {
    const dir = temp()
    const file = join(dir, SESSION_EVENTS_FILE)
    const session: SessionInteraction = resolveSessionInteraction("workbench-input")
    const recorder = createSessionRecorder(session, file)
    recorder.emit({
      kind: "step",
      step: "launch",
      action: "launch",
      status: "failed",
      detail:
        "stderr: Authorization: Bearer abcdefghijklmnop1234; sk-live-secret; ghp_abcdefghij; password=hunter2; eyJabcdefgh.abcdefgh.abcdefgh",
    })
    const raw = readFileSync(file, "utf8")
    for (const secret of [
      "abcdefghijklmnop1234",
      "sk-live-secret",
      "ghp_abcdefghij",
      "hunter2",
      "eyJabcdefgh.abcdefgh.abcdefgh",
    ]) {
      expect(raw).not.toContain(secret)
    }
    expect(raw).toContain("[redacted]")
    const event = JSON.parse(raw.trim()) as { detail: string }
    expect(event.detail).toContain("[redacted]")
    expect(event.detail).not.toContain("hunter2")
  })
})
