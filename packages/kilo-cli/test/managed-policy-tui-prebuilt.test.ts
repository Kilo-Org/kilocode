import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  BASE_DISTRIBUTION_FILES,
  binaryFilename,
  DARWIN_DISTRIBUTION_FILES,
  detectBinary,
  distributionFiles,
  HELPER_FILES,
  LINUX_DISTRIBUTION_FILES,
  normalizeDigest,
  parseTarget,
  PrebuiltError,
  sha256,
  validateBinary,
  validateDistribution,
  validateHelpers,
} from "../script/managed-policy/prebuilt"
import { main, parseArgs } from "../script/managed-policy/run"

function elf(arch: "x64" | "arm64") {
  const bytes = new Uint8Array(64)
  bytes.set([0x7f, 0x45, 0x4c, 0x46, 2, 1], 0)
  const machine = arch === "x64" ? 0x3e : 0xb7
  bytes[18] = machine & 0xff
  bytes[19] = machine >> 8
  return bytes
}

function macho(arch: "x64" | "arm64") {
  const bytes = new Uint8Array(32)
  bytes.set([0xcf, 0xfa, 0xed, 0xfe], 0)
  const cpu = arch === "x64" ? 0x01000007 : 0x0100000c
  bytes[4] = cpu & 0xff
  bytes[5] = (cpu >> 8) & 0xff
  bytes[6] = (cpu >> 16) & 0xff
  bytes[7] = (cpu >> 24) & 0xff
  return bytes
}

function pe(arch: "x64" | "arm64") {
  const bytes = new Uint8Array(0x90)
  bytes[0] = 0x4d
  bytes[1] = 0x5a
  bytes[0x3c] = 0x80
  bytes.set([0x50, 0x45, 0, 0], 0x80)
  const machine = arch === "x64" ? 0x8664 : 0xaa64
  bytes[0x84] = machine & 0xff
  bytes[0x85] = machine >> 8
  return bytes
}

function distribution(root: string, files: readonly string[] = distributionFiles("linux")) {
  mkdirSync(join(root, "tree-sitter"), { recursive: true })
  mkdirSync(join(root, "licenses", "sandbox-runtime"), { recursive: true })
  writeFileSync(join(root, "kilo2"), elf("x64"))
  for (const file of files) {
    mkdirSync(join(root, file, ".."), { recursive: true })
    writeFileSync(join(root, file), `fixture ${file}\n`)
  }
}

function machoDistribution(root: string, arch: "x64" | "arm64") {
  mkdirSync(join(root, "tree-sitter"), { recursive: true })
  writeFileSync(join(root, "kilo2"), macho(arch))
  for (const file of BASE_DISTRIBUTION_FILES) writeFileSync(join(root, file), `fixture ${file}\n`)
  for (const file of DARWIN_DISTRIBUTION_FILES) writeFileSync(join(root, file), `fixture ${file}\n`)
}

function peDistribution(root: string, arch: "x64" | "arm64") {
  mkdirSync(join(root, "tree-sitter"), { recursive: true })
  writeFileSync(join(root, "kilo2.exe"), pe(arch))
  for (const file of BASE_DISTRIBUTION_FILES) writeFileSync(join(root, file), `fixture ${file}\n`)
}

describe("prebuilt artifact validation", () => {
  test("detects ELF, Mach-O and PE targets and names the v2 binary", () => {
    expect(detectBinary(elf("x64"))).toEqual({ os: "linux", arches: ["x64"] })
    expect(detectBinary(elf("arm64"))).toEqual({ os: "linux", arches: ["arm64"] })
    expect(detectBinary(macho("arm64"))).toEqual({ os: "darwin", arches: ["arm64"] })
    expect(detectBinary(macho("x64"))).toEqual({ os: "darwin", arches: ["x64"] })
    expect(detectBinary(pe("x64"))).toEqual({ os: "win32", arches: ["x64"] })
    expect(detectBinary(pe("arm64"))).toEqual({ os: "win32", arches: ["arm64"] })
    expect(detectBinary(new TextEncoder().encode("#!/bin/sh\necho no\n"))).toBeUndefined()
    expect(binaryFilename("linux")).toBe("kilo2")
    expect(binaryFilename("darwin")).toBe("kilo2")
    expect(binaryFilename("win32")).toBe("kilo2.exe")
  })

  test("parses targets and digests strictly", () => {
    expect(parseTarget("linux-x64")).toEqual({ os: "linux", arch: "x64" })
    expect(parseTarget("linux/amd64")).toEqual({ os: "linux", arch: "x64" })
    expect(parseTarget("darwin-arm64")).toEqual({ os: "darwin", arch: "arm64" })
    expect(parseTarget("win32-x64")).toEqual({ os: "win32", arch: "x64" })
    expect(() => parseTarget("solaris-x64")).toThrow(PrebuiltError)
    expect(() => parseTarget("linux-riscv64")).toThrow(PrebuiltError)
    expect(normalizeDigest("A".repeat(64))).toBe("a".repeat(64))
    expect(normalizeDigest("abc")).toBeUndefined()
  })

  test("validates a complete v2 distribution with target and digest", async () => {
    const root = mkdtempSync(join(tmpdir(), "kilo-prebuilt-"))
    try {
      const dir = join(root, "bin")
      distribution(dir)
      const digest = await sha256(join(dir, "kilo2"))
      const validated = await validateDistribution({ dir, target: { os: "linux", arch: "x64" } })
      expect(validated.sha256).toBe(digest)
      expect(validated.companions).toEqual([...BASE_DISTRIBUTION_FILES, ...LINUX_DISTRIBUTION_FILES])
      expect(
        (await validateDistribution({ dir, target: { os: "linux", arch: "x64" }, expectedSha256: digest })).sha256,
      ).toBe(digest)
      await expect(
        validateDistribution({ dir, target: { os: "linux", arch: "x64" }, expectedSha256: "a".repeat(64) }),
      ).rejects.toMatchObject({ name: "PrebuiltError", code: "digest" })
      await expect(validateDistribution({ dir, target: { os: "linux", arch: "arm64" } })).rejects.toMatchObject({
        name: "PrebuiltError",
        code: "target",
      })
      if (process.platform !== "win32") {
        writeFileSync(join(dir, "..kilo2"), elf("x64"))
        const dotted = await validateDistribution({
          dir,
          target: { os: "linux", arch: "x64" },
          binary: join(dir, "..kilo2"),
        })
        expect(dotted.file).toBe(join(dir, "..kilo2"))
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("requires platform companions only for their distributions", async () => {
    const root = mkdtempSync(join(tmpdir(), "kilo-prebuilt-"))
    try {
      const mac = join(root, "darwin")
      machoDistribution(mac, "arm64")
      const validatedMac = await validateDistribution({ dir: mac, target: { os: "darwin", arch: "arm64" } })
      expect(validatedMac.companions).toEqual([...BASE_DISTRIBUTION_FILES, ...DARWIN_DISTRIBUTION_FILES])

      const windows = join(root, "win32")
      peDistribution(windows, "x64")
      const validatedWindows = await validateDistribution({ dir: windows, target: { os: "win32", arch: "x64" } })
      expect(validatedWindows.companions).toEqual([...BASE_DISTRIBUTION_FILES])

      const linux = join(root, "linux")
      distribution(linux, BASE_DISTRIBUTION_FILES)
      await expect(validateDistribution({ dir: linux, target: { os: "linux", arch: "x64" } })).rejects.toMatchObject({
        code: "distribution",
      })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("rejects missing and incomplete artifacts", async () => {
    const root = mkdtempSync(join(tmpdir(), "kilo-prebuilt-"))
    try {
      await expect(
        validateDistribution({ dir: join(root, "absent"), target: { os: "linux", arch: "x64" } }),
      ).rejects.toMatchObject({ code: "missing" })
      await expect(validateDistribution({ dir: root, target: { os: "linux", arch: "x64" } })).rejects.toMatchObject({
        code: "missing",
      })

      const missingCompanion = join(root, "missing-companion")
      distribution(missingCompanion, distributionFiles("linux").slice(1))
      await expect(
        validateDistribution({ dir: missingCompanion, target: { os: "linux", arch: "x64" } }),
      ).rejects.toMatchObject({ code: "distribution" })

      const emptyCompanion = join(root, "empty-companion")
      distribution(emptyCompanion)
      writeFileSync(join(emptyCompanion, "tree-sitter/tree-sitter.wasm"), "")
      await expect(
        validateDistribution({ dir: emptyCompanion, target: { os: "linux", arch: "x64" } }),
      ).rejects.toMatchObject({ code: "distribution" })

      const external = join(root, "external-tree-sitter")
      mkdirSync(external)
      writeFileSync(join(external, "tree-sitter.wasm"), "external\n")
      const escaping = join(root, "escaping")
      distribution(escaping)
      rmSync(join(escaping, "tree-sitter"), { recursive: true, force: true })
      if (process.platform !== "win32") {
        symlinkSync(external, join(escaping, "tree-sitter"), "dir")
        await expect(
          validateDistribution({ dir: escaping, target: { os: "linux", arch: "x64" } }),
        ).rejects.toMatchObject({ code: "distribution" })

        const externalBin = join(root, "external-bin")
        mkdirSync(externalBin)
        writeFileSync(join(externalBin, "kilo2"), elf("x64"))
        const escapingBinary = join(root, "escaping-binary")
        distribution(escapingBinary)
        symlinkSync(externalBin, join(escapingBinary, "linked"), "dir")
        await expect(
          validateDistribution({
            dir: escapingBinary,
            target: { os: "linux", arch: "x64" },
            binary: join(escapingBinary, "linked", "kilo2"),
            expectedSha256: "a".repeat(64),
          }),
        ).rejects.toMatchObject({ code: "distribution" })
      }

      const wrongTarget = join(root, "wrong-target")
      distribution(wrongTarget)
      writeFileSync(join(wrongTarget, "kilo2"), elf("arm64"))
      await expect(
        validateDistribution({ dir: wrongTarget, target: { os: "linux", arch: "x64" } }),
      ).rejects.toMatchObject({ code: "target" })

      const script = join(root, "script")
      distribution(script)
      writeFileSync(join(script, "kilo2"), "#!/bin/sh\n")
      await expect(validateBinary({ file: join(script, "kilo2"), target: { os: "linux", arch: "x64" } }))
        .rejects.toMatchObject({ code: "target" })

      if (process.platform !== "win32") {
        const linked = join(root, "linked")
        mkdirSync(linked)
        symlinkSync(join(root, "missing-companion", "kilo2"), join(linked, "kilo2"))
        await expect(validateBinary({ file: join(linked, "kilo2"), target: { os: "linux", arch: "x64" } }))
          .rejects.toMatchObject({ code: "missing" })
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("validates separate helper inputs and optional digest manifest", async () => {
    const root = mkdtempSync(join(tmpdir(), "kilo-helpers-"))
    try {
      const dir = join(root, "helpers")
      mkdirSync(dir)
      for (const item of HELPER_FILES) writeFileSync(join(dir, item.name), `helper ${item.name}\n`)
      const validated = await validateHelpers({ dir })
      expect(validated.manifest).toBe(false)
      expect(validated.digests.container).toMatch(/^[0-9a-f]{64}$/)
      expect(validated.digests.mcp).toMatch(/^[0-9a-f]{64}$/)
      expect(Object.keys(validated.digests).sort()).toEqual(["container", "mcp"])

      const manifest = Object.fromEntries(HELPER_FILES.map((item) => [item.name, validated.digests[item.key]]))
      writeFileSync(join(dir, "helpers.json"), JSON.stringify(manifest))
      expect((await validateHelpers({ dir })).manifest).toBe(true)

      writeFileSync(join(dir, "helpers.json"), JSON.stringify({ ...manifest, "seed.js": "a".repeat(64) }))
      await expect(validateHelpers({ dir })).rejects.toMatchObject({ code: "helper" })
      writeFileSync(join(dir, "helpers.json"), JSON.stringify({ ...manifest, "extra.js": "a".repeat(64) }))
      await expect(validateHelpers({ dir })).rejects.toMatchObject({ code: "helper" })
      writeFileSync(join(dir, "helpers.json"), JSON.stringify({ "container.js": manifest["container.js"] }))
      await expect(validateHelpers({ dir })).rejects.toMatchObject({ code: "helper" })
      writeFileSync(
        join(dir, "helpers.json"),
        JSON.stringify({ ...manifest, "mcp-lifecycle-stdio.js": "a".repeat(64) }),
      )
      await expect(validateHelpers({ dir })).rejects.toMatchObject({ code: "digest" })

      const incomplete = join(root, "incomplete")
      mkdirSync(incomplete)
      writeFileSync(join(incomplete, "container.js"), "only one\n")
      await expect(validateHelpers({ dir: incomplete })).rejects.toMatchObject({ code: "helper" })

      const emptyHelper = join(root, "empty-helper")
      mkdirSync(emptyHelper)
      for (const item of HELPER_FILES) writeFileSync(join(emptyHelper, item.name), `helper ${item.name}\n`)
      writeFileSync(join(emptyHelper, "mcp-lifecycle-stdio.js"), "")
      await expect(validateHelpers({ dir: emptyHelper })).rejects.toMatchObject({ code: "helper" })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("launcher rejects a missing prebuilt directory before Docker setup", async () => {
    const root = mkdtempSync(join(tmpdir(), "kilo-prebuilt-main-"))
    const bin = join(root, "empty-bin")
    mkdirSync(bin)
    const previousPath = process.env.PATH
    const originalError = console.error
    const messages: string[] = []
    process.env.PATH = bin
    console.error = (...args: Parameters<typeof console.error>) => {
      messages.push(args.map((value) => String(value)).join(" "))
    }
    try {
      const code = await main(["--prebuilt", join(root, "absent")])
      expect(code).toBe(2)
      expect(messages.join("\n")).toContain("Prebuilt CLI directory not found")
      expect(messages.join("\n")).not.toContain("Docker is not available")
      const options = parseArgs(["--prebuilt", join(root, "bin"), "CFG"])
      expect(options.prebuilt).toBe(join(root, "bin"))
    } finally {
      console.error = originalError
      if (previousPath == null) delete process.env.PATH
      else process.env.PATH = previousPath
      rmSync(root, { recursive: true, force: true })
    }
  })
})
