import { lstat, readFile, realpath } from "node:fs/promises"
import { isAbsolute, join, relative, sep } from "node:path"
import type { DockerTarget } from "@kilocode/kilo-e2e/docker"

export type BinaryArch = "arm64" | "x64"
export type BinaryOs = "darwin" | "linux" | "win32"
export type BinaryTarget = { os: BinaryOs; arch: BinaryArch }

export type PrebuiltErrorCode = "missing" | "target" | "digest" | "distribution" | "helper"

export class PrebuiltError extends Error {
  constructor(
    readonly code: PrebuiltErrorCode,
    message: string,
  ) {
    super(message)
    this.name = "PrebuiltError"
  }
}

export const BASE_DISTRIBUTION_FILES = [
  "tree-sitter/tree-sitter.wasm",
  "kilo-sandbox-mutation-worker.js",
] as const

export const LINUX_DISTRIBUTION_FILES = [
  "kilo-sandbox-network-relay.js",
  "kilo-sandbox-seccomp",
  "licenses/sandbox-runtime/LICENSE",
] as const

export const DARWIN_DISTRIBUTION_FILES = ["libopentui.dylib"] as const

export function distributionFiles(os: BinaryOs): readonly string[] {
  if (os === "linux") return [...BASE_DISTRIBUTION_FILES, ...LINUX_DISTRIBUTION_FILES]
  if (os === "darwin") return [...BASE_DISTRIBUTION_FILES, ...DARWIN_DISTRIBUTION_FILES]
  return BASE_DISTRIBUTION_FILES
}

export function binaryFilename(os: BinaryOs) {
  return os === "win32" ? "kilo2.exe" : "kilo2"
}

export const HELPER_FILES = [
  { name: "container.js", key: "container" },
  { name: "mcp-lifecycle-stdio.js", key: "mcp" },
] as const

export const HELPER_MANIFEST = "helpers.json"

export type HelperDigests = { container: string; mcp: string }

const DIGEST = /^[0-9a-f]{64}$/

export function normalizeDigest(value: string): string | undefined {
  const digest = value.trim().toLowerCase()
  return DIGEST.test(digest) ? digest : undefined
}

export function hostTarget(platform: string = process.platform, arch: string = process.arch): BinaryTarget {
  if (platform !== "darwin" && platform !== "linux" && platform !== "win32") {
    throw new PrebuiltError("target", `Unsupported host platform: ${platform}`)
  }
  if (arch !== "arm64" && arch !== "x64") throw new PrebuiltError("target", `Unsupported host architecture: ${arch}`)
  return { os: platform, arch }
}

export function dockerBinaryTarget(target: DockerTarget): BinaryTarget {
  return { os: "linux", arch: target.arch }
}

export function parseTarget(value: string): BinaryTarget {
  const key = value.trim().toLowerCase()
  const parts = key.split(/[-/]/)
  if (parts.length !== 2) throw new PrebuiltError("target", `Unsupported target "${value}". Use <os>-<arch>.`)
  const os = parts[0]
  const rawArch = parts[1]
  const arch = rawArch === "amd64" ? "x64" : rawArch === "aarch64" ? "arm64" : rawArch
  if (os !== "darwin" && os !== "linux" && os !== "win32") {
    throw new PrebuiltError("target", `Unsupported target "${value}". Use darwin, linux or win32.`)
  }
  if (arch !== "arm64" && arch !== "x64") {
    throw new PrebuiltError("target", `Unsupported target "${value}". Use arm64 or x64.`)
  }
  return { os, arch }
}

function u16(bytes: Uint8Array, offset: number) {
  return (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8)
}

function u32(bytes: Uint8Array, offset: number) {
  return (
    ((bytes[offset] ?? 0) |
      ((bytes[offset + 1] ?? 0) << 8) |
      ((bytes[offset + 2] ?? 0) << 16) |
      ((bytes[offset + 3] ?? 0) << 24)) >>>
    0
  )
}

function u32be(bytes: Uint8Array, offset: number) {
  return (
    (((bytes[offset] ?? 0) << 24) |
      ((bytes[offset + 1] ?? 0) << 16) |
      ((bytes[offset + 2] ?? 0) << 8) |
      (bytes[offset + 3] ?? 0)) >>>
    0
  )
}

function machArch(code: number): BinaryArch | undefined {
  if (code === 0x01000007) return "x64"
  if (code === 0x0100000c) return "arm64"
  return undefined
}

function elfArch(bytes: Uint8Array): BinaryArch | undefined {
  if (bytes.length < 20) return undefined
  if (bytes[0] !== 0x7f || bytes[1] !== 0x45 || bytes[2] !== 0x4c || bytes[3] !== 0x46) return undefined
  if (bytes[4] !== 2 || bytes[5] !== 1) return undefined
  const machine = u16(bytes, 18)
  if (machine === 0x3e) return "x64"
  if (machine === 0xb7) return "arm64"
  return undefined
}

function machArches(bytes: Uint8Array): BinaryArch[] {
  if (bytes.length < 8) return []
  if (bytes[0] === 0xcf && bytes[1] === 0xfa && bytes[2] === 0xed && bytes[3] === 0xfe) {
    const arch = machArch(u32(bytes, 4))
    return arch ? [arch] : []
  }
  if (bytes[0] === 0xfe && bytes[1] === 0xed && bytes[2] === 0xfa && bytes[3] === 0xcf) {
    const arch = machArch(u32be(bytes, 4))
    return arch ? [arch] : []
  }
  if (bytes[0] === 0xca && bytes[1] === 0xfe && bytes[2] === 0xba && bytes[3] === 0xbe) {
    const count = Math.min(u32be(bytes, 4), 32)
    const arches: BinaryArch[] = []
    for (let index = 0; index < count; index++) {
      const offset = 8 + index * 20
      if (offset + 4 > bytes.length) break
      const arch = machArch(u32be(bytes, offset))
      if (arch && !arches.includes(arch)) arches.push(arch)
    }
    return arches
  }
  return []
}

function peArch(bytes: Uint8Array): BinaryArch | undefined {
  if (bytes.length < 0x40 || bytes[0] !== 0x4d || bytes[1] !== 0x5a) return undefined
  const offset = u32(bytes, 0x3c)
  if (offset + 6 > bytes.length) return undefined
  if (bytes[offset] !== 0x50 || bytes[offset + 1] !== 0x45 || bytes[offset + 2] !== 0 || bytes[offset + 3] !== 0) {
    return undefined
  }
  const machine = u16(bytes, offset + 4)
  if (machine === 0x8664) return "x64"
  if (machine === 0xaa64) return "arm64"
  return undefined
}

export type DetectedBinary = { os: BinaryOs; arches: BinaryArch[] }

export function detectBinary(bytes: Uint8Array): DetectedBinary | undefined {
  const elf = elfArch(bytes)
  if (elf) return { os: "linux", arches: [elf] }
  const mach = machArches(bytes)
  if (mach.length > 0) return { os: "darwin", arches: mach }
  const pe = peArch(bytes)
  if (pe) return { os: "win32", arches: [pe] }
  return undefined
}

function missing(error: unknown) {
  return !!error && typeof error === "object" && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR")
}

async function regular(file: string, label: string, code: PrebuiltErrorCode) {
  try {
    const entry = await lstat(file)
    if (entry.isSymbolicLink() || !entry.isFile()) {
      throw new PrebuiltError(code, `${label} must be a regular file: ${file}`)
    }
    return { size: entry.size }
  } catch (error) {
    if (error instanceof PrebuiltError) throw error
    if (missing(error)) throw new PrebuiltError(code, `${label} not found: ${file}`)
    throw error
  }
}

async function directory(dir: string, label: string, code: PrebuiltErrorCode = "distribution") {
  try {
    const entry = await lstat(dir)
    if (entry.isSymbolicLink() || !entry.isDirectory()) {
      throw new PrebuiltError(code, `${label} must be a directory: ${dir}`)
    }
  } catch (error) {
    if (error instanceof PrebuiltError) throw error
    if (missing(error)) throw new PrebuiltError("missing", `${label} not found: ${dir}`)
    throw error
  }
}

export async function sha256(file: string) {
  const hash = new Bun.CryptoHasher("sha256")
  for await (const chunk of Bun.file(file).stream()) hash.update(chunk)
  return hash.digest("hex")
}

async function header(file: string, size: number) {
  const bytes = await Bun.file(file)
    .slice(0, Math.min(size, 65_536))
    .arrayBuffer()
  return new Uint8Array(bytes)
}

export type ValidatedBinary = {
  file: string
  sha256: string
  target: BinaryTarget
  size: number
}

export async function validateBinary(input: {
  file: string
  target: BinaryTarget
  expectedSha256?: string
  label?: string
}): Promise<ValidatedBinary> {
  const label = input.label ?? "Prebuilt binary"
  const entry = await regular(input.file, label, "missing")
  const detected = detectBinary(await header(input.file, entry.size))
  if (!detected) {
    throw new PrebuiltError(
      "target",
      `${label} is not a supported ELF, Mach-O or PE executable; target requires ${input.target.os}-${input.target.arch}: ${input.file}`,
    )
  }
  if (detected.os !== input.target.os || !detected.arches.includes(input.target.arch)) {
    const found = detected.arches.length > 0 ? `${detected.os} ${detected.arches.join("/")}` : detected.os
    throw new PrebuiltError(
      "target",
      `${label} is ${found}, but target requires ${input.target.os}-${input.target.arch}: ${input.file}`,
    )
  }
  const digest = await sha256(input.file)
  if (input.expectedSha256 != null && digest !== input.expectedSha256.toLowerCase()) {
    throw new PrebuiltError(
      "digest",
      `${label} SHA-256 mismatch: expected ${input.expectedSha256.toLowerCase()}, got ${digest}`,
    )
  }
  return { file: input.file, sha256: digest, target: input.target, size: entry.size }
}

export type ValidatedDistribution = ValidatedBinary & { companions: string[] }

async function contained(root: string, file: string, label: string) {
  const real = await realpath(file).catch((error) => {
    if (missing(error)) throw new PrebuiltError("distribution", `Incomplete CLI distribution: missing ${label}`)
    throw error
  })
  const path = relative(root, real)
  if (path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path)) {
    throw new PrebuiltError("distribution", `${label} resolves outside the prebuilt CLI directory: ${file}`)
  }
}

export async function validateDistribution(input: {
  dir: string
  target: BinaryTarget
  expectedSha256?: string
  binaryName?: string
  binary?: string
}): Promise<ValidatedDistribution> {
  await directory(input.dir, "Prebuilt CLI directory")
  const root = await realpath(input.dir)
  const binary = input.binary ?? join(input.dir, input.binaryName ?? binaryFilename(input.target.os))
  await regular(binary, "Prebuilt CLI binary", "missing")
  await contained(root, binary, "Prebuilt CLI binary")
  const validated = await validateBinary({
    file: binary,
    target: input.target,
    expectedSha256: input.expectedSha256,
    label: "Prebuilt CLI binary",
  })
  const companions = distributionFiles(input.target.os)
  for (const file of companions) {
    const path = join(input.dir, file)
    const entry = await regular(path, `Incomplete CLI distribution: missing ${file}`, "distribution")
    if (entry.size === 0) {
      throw new PrebuiltError("distribution", `Incomplete CLI distribution: empty ${file}`)
    }
    await contained(root, path, `CLI distribution file ${file}`)
  }
  return { ...validated, companions: [...companions] }
}

function parseManifest(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new PrebuiltError("helper", `Helper manifest must be an object mapping helper filenames to SHA-256 digests`)
  }
  const record = value as Record<string, unknown>
  for (const [name, digest] of Object.entries(record)) {
    if (!HELPER_FILES.some((item) => item.name === name)) {
      throw new PrebuiltError("helper", `Unknown helper input in manifest: ${name}`)
    }
    if (typeof digest !== "string" || !DIGEST.test(digest.toLowerCase())) {
      throw new PrebuiltError("helper", `Invalid SHA-256 digest for helper ${name} in manifest`)
    }
  }
  return record as Record<string, string>
}

export async function validateHelpers(input: {
  dir: string
}): Promise<{ dir: string; digests: HelperDigests; manifest: boolean }> {
  await directory(input.dir, "Prepared helper input directory", "helper")
  const entries = await Promise.all(
    HELPER_FILES.map(async (item) => {
      const path = join(input.dir, item.name)
      const entry = await regular(path, `Missing helper input ${item.name}`, "helper")
      if (entry.size === 0) throw new PrebuiltError("helper", `Helper input ${item.name} is empty`)
      return [item.key, await sha256(path)] as const
    }),
  )
  const digests = Object.fromEntries(entries) as HelperDigests
  const manifestFile = join(input.dir, HELPER_MANIFEST)
  const manifestEntry = await lstat(manifestFile).catch((error) => {
    if (missing(error)) return undefined
    throw error
  })
  if (!manifestEntry) return { dir: input.dir, digests, manifest: false }
  if (manifestEntry.isSymbolicLink() || !manifestEntry.isFile()) {
    throw new PrebuiltError("helper", `Helper manifest must be a regular file: ${manifestFile}`)
  }
  const text = await readFile(manifestFile, "utf8")
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new PrebuiltError("helper", `Helper manifest is not valid JSON: ${manifestFile}`)
  }
  const manifest = parseManifest(parsed)
  for (const item of HELPER_FILES) {
    const expected = manifest[item.name]
    if (expected == null) throw new PrebuiltError("helper", `Helper manifest is missing ${item.name}`)
    const actual = digests[item.key]
    if (expected.toLowerCase() !== actual) {
      throw new PrebuiltError(
        "digest",
        `Helper input SHA-256 mismatch for ${item.name}: expected ${expected.toLowerCase()}, got ${actual}`,
      )
    }
  }
  return { dir: input.dir, digests, manifest: true }
}
