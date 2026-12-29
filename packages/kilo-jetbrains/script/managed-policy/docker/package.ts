import { existsSync, readFileSync, statSync } from "node:fs"
import { isAbsolute, join, relative, resolve } from "node:path"

export const LAB_PACKAGE_SCHEMA = 1
export const LAB_MANIFEST = "manifest.json"

export type LabTarget = "linux-arm64" | "linux-x64"
export type LabPlatform = "linux/arm64" | "linux/amd64"

export type LabPackageJar = {
  path: string
  sha256: string
}

export type LabPackageManifest = {
  schemaVersion: typeof LAB_PACKAGE_SCHEMA
  target: LabTarget
  platform: LabPlatform
  plugin: {
    file: string
    version: string
    sha256: string
  }
  cli: {
    file: string
    version: string
    sha256: string
    binarySha256: string
  }
  driver: {
    classpath: LabPackageJar[]
  }
  hashes: {
    pluginZip: string
    cliDistribution: string
    cliBinary: string
    driverClasspath: Record<string, string>
  }
}

export type LabPackageEvidence = {
  pluginVersion?: string
  pluginZipSha?: string
  cliVersion?: string
  platform?: string
  coreArchiveSha?: string
  coreBinarySha?: string
  driverClasspath?: Record<string, string>
}

export class PackageError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "PackageError"
  }
}

const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/
const SHA256 = /^[0-9a-f]{64}$/
const SAFE_FILE = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/
const FRONTEND_JAR = "kilo.jetbrains/lib/modules/kilo.jetbrains.frontend.jar"
const BACKEND_JAR = "kilo.jetbrains/lib/modules/kilo.jetbrains.backend.jar"
const ROOT_JAR = /^kilo\.jetbrains\/lib\/kilo\.jetbrains-.+\.jar$/

export function targetForPlatform(platform: LabPlatform): LabTarget {
  if (platform === "linux/arm64") return "linux-arm64"
  if (platform === "linux/amd64") return "linux-x64"
  throw new PackageError(`Unsupported Docker platform: ${platform}`)
}

export function platformForTarget(target: LabTarget): LabPlatform {
  if (target === "linux-arm64") return "linux/arm64"
  if (target === "linux-x64") return "linux/amd64"
  throw new PackageError(`Unsupported package target: ${target}`)
}

export function targetForArch(arch: string): { target: LabTarget; platform: LabPlatform; arch: "arm64" | "x64" } {
  if (arch === "arm64") return { target: "linux-arm64", platform: "linux/arm64", arch: "arm64" }
  if (arch === "x64" || arch === "amd64" || arch === "x86_64") {
    return { target: "linux-x64", platform: "linux/amd64", arch: "x64" }
  }
  throw new PackageError(`Unsupported architecture for the JetBrains policy lab: ${arch}`)
}

export function isPackageVersion(value: unknown): value is string {
  return typeof value === "string" && VERSION.test(value)
}

export function packageFileNames(pluginVersion: string, cliVersion: string, target: LabTarget) {
  if (!isPackageVersion(pluginVersion)) {
    throw new PackageError(`Invalid plugin version for package filename: ${pluginVersion}`)
  }
  if (!isPackageVersion(cliVersion)) {
    throw new PackageError(`Invalid CLI version for package filename: ${cliVersion}`)
  }
  platformForTarget(target)
  return {
    plugin: `kilo.jetbrains-${pluginVersion}.zip`,
    cli: `kilo-${cliVersion}-${target}.tar.gz`,
  }
}

export function sha256Bytes(data: Uint8Array) {
  const hash = new Bun.CryptoHasher("sha256")
  hash.update(data)
  return hash.digest("hex")
}

export async function sha256File(path: string) {
  const hash = new Bun.CryptoHasher("sha256")
  for await (const chunk of Bun.file(path).stream()) hash.update(chunk)
  return hash.digest("hex")
}

export function sha256Text(text: string) {
  return sha256Bytes(new TextEncoder().encode(text))
}

export function isSha256(value: unknown): value is string {
  return typeof value === "string" && SHA256.test(value)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function requiredString(value: unknown, label: string) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new PackageError(`Package manifest field ${label} must be a non-empty string`)
  }
  return value
}

function requiredVersion(value: unknown, label: string) {
  const text = requiredString(value, label)
  if (!isPackageVersion(text)) throw new PackageError(`Invalid ${label} version in package manifest: ${text}`)
  return text
}

function requiredHash(value: unknown, label: string) {
  if (!isSha256(value)) throw new PackageError(`Package manifest field ${label} must be a sha256 digest`)
  return value
}

function requiredFile(value: unknown, label: string) {
  const file = requiredString(value, label)
  if (!SAFE_FILE.test(file) || file.includes("..")) {
    throw new PackageError(`Package manifest file ${label} must be a plain filename: ${file}`)
  }
  return file
}

export function validateLabPackage(input: unknown): LabPackageManifest {
  if (!isRecord(input)) throw new PackageError("Package manifest must be a JSON object")
  if (input.schemaVersion !== LAB_PACKAGE_SCHEMA) {
    throw new PackageError(`Unsupported lab package schemaVersion: ${String(input.schemaVersion)}`)
  }
  const target = requiredString(input.target, "target") as LabTarget
  const platform = requiredString(input.platform, "platform") as LabPlatform
  const expectedPlatform = platformForTarget(target)
  if (platform !== expectedPlatform) {
    throw new PackageError(`Package target ${target} does not match platform ${platform}`)
  }
  if (!isRecord(input.plugin)) throw new PackageError("Package manifest is missing plugin")
  if (!isRecord(input.cli)) throw new PackageError("Package manifest is missing cli")
  if (!isRecord(input.driver)) throw new PackageError("Package manifest is missing driver")

  const plugin = {
    file: requiredFile(input.plugin.file, "plugin.file"),
    version: requiredVersion(input.plugin.version, "plugin.version"),
    sha256: requiredHash(input.plugin.sha256, "plugin.sha256"),
  }
  const cli = {
    file: requiredFile(input.cli.file, "cli.file"),
    version: requiredVersion(input.cli.version, "cli.version"),
    sha256: requiredHash(input.cli.sha256, "cli.sha256"),
    binarySha256: requiredHash(input.cli.binarySha256, "cli.binarySha256"),
  }
  if (!Array.isArray(input.driver.classpath) || input.driver.classpath.length === 0) {
    throw new PackageError("Package manifest driver.classpath must be a non-empty array")
  }
  const seen = new Set<string>()
  const classpath: LabPackageJar[] = input.driver.classpath.map((entry, index) => {
    if (!isRecord(entry)) throw new PackageError(`Package manifest driver.classpath[${index}] must be an object`)
    const path = requiredString(entry.path, `driver.classpath[${index}].path`)
    if (isAbsolute(path) || path.includes("\\") || path.split("/").includes("..") || !path.startsWith("kilo.jetbrains/")) {
      throw new PackageError(`Package manifest driver classpath entry escapes the plugin root: ${path}`)
    }
    if (seen.has(path)) throw new PackageError(`Duplicate driver classpath entry: ${path}`)
    seen.add(path)
    return { path, sha256: requiredHash(entry.sha256, `driver.classpath[${index}].sha256`) }
  })
  if (!seen.has(FRONTEND_JAR)) {
    throw new PackageError(`Package manifest driver classpath is missing the frontend split-mode side: ${FRONTEND_JAR}`)
  }
  if (!seen.has(BACKEND_JAR)) {
    throw new PackageError(`Package manifest driver classpath is missing the backend split-mode side: ${BACKEND_JAR}`)
  }
  if (!classpath.some((entry) => ROOT_JAR.test(entry.path))) {
    throw new PackageError("Package manifest driver classpath is missing the root plugin jar")
  }

  const expectedHashes: Record<string, string> = Object.fromEntries(classpath.map((entry) => [entry.path, entry.sha256]))
  if (!isRecord(input.hashes)) throw new PackageError("Package manifest is missing hashes")
  const hashes = {
    pluginZip: requiredHash(input.hashes.pluginZip, "hashes.pluginZip"),
    cliDistribution: requiredHash(input.hashes.cliDistribution, "hashes.cliDistribution"),
    cliBinary: requiredHash(input.hashes.cliBinary, "hashes.cliBinary"),
    driverClasspath: expectedHashes,
  }
  if (hashes.pluginZip !== plugin.sha256) throw new PackageError("Package manifest plugin hashes disagree")
  if (hashes.cliDistribution !== cli.sha256) throw new PackageError("Package manifest CLI hashes disagree")
  if (hashes.cliBinary !== cli.binarySha256) throw new PackageError("Package manifest CLI binary hashes disagree")
  if (!isRecord(input.hashes.driverClasspath)) {
    throw new PackageError("Package manifest is missing hashes.driverClasspath")
  }
  const declared = Object.entries(input.hashes.driverClasspath)
  if (declared.length !== classpath.length || declared.some(([path, value]) => expectedHashes[path] !== value)) {
    throw new PackageError("Package manifest driver classpath hashes disagree")
  }

  return {
    schemaVersion: LAB_PACKAGE_SCHEMA,
    target,
    platform,
    plugin,
    cli,
    driver: { classpath },
    hashes,
  }
}

export function createLabPackage(input: {
  target: LabTarget
  plugin: { file: string; version: string; sha256: string }
  cli: { file: string; version: string; sha256: string; binarySha256: string }
  driver: { classpath: LabPackageJar[] }
}): LabPackageManifest {
  const hashes = {
    pluginZip: input.plugin.sha256,
    cliDistribution: input.cli.sha256,
    cliBinary: input.cli.binarySha256,
    driverClasspath: Object.fromEntries(input.driver.classpath.map((entry) => [entry.path, entry.sha256])),
  }
  return validateLabPackage({
    schemaVersion: LAB_PACKAGE_SCHEMA,
    target: input.target,
    platform: platformForTarget(input.target),
    plugin: input.plugin,
    cli: input.cli,
    driver: input.driver,
    hashes,
  })
}

export function readLabPackageFile(path: string): LabPackageManifest {
  if (!existsSync(path) || !statSync(path).isFile()) throw new PackageError(`Missing package manifest: ${path}`)
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"))
  } catch (err) {
    throw new PackageError(`Unreadable package manifest ${path}: ${err instanceof Error ? err.message : String(err)}`)
  }
  return validateLabPackage(parsed)
}

export function packageFilePath(dir: string, file: string): string {
  const root = resolve(dir)
  const target = resolve(root, file)
  const rel = relative(root, target)
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) throw new PackageError(`Package file escapes its directory: ${file}`)
  return target
}

export async function verifyPackageFiles(
  manifest: LabPackageManifest,
  dir: string,
  hash: (path: string) => Promise<string> = sha256File,
) {
  const plugin = packageFilePath(dir, manifest.plugin.file)
  const cli = packageFilePath(dir, manifest.cli.file)
  if (!existsSync(plugin) || !statSync(plugin).isFile()) throw new PackageError(`Missing plugin ZIP in package: ${plugin}`)
  if (!existsSync(cli) || !statSync(cli).isFile()) throw new PackageError(`Missing CLI distribution in package: ${cli}`)
  const pluginSha = await hash(plugin)
  if (pluginSha !== manifest.plugin.sha256) {
    throw new PackageError(`Plugin ZIP checksum mismatch: ${pluginSha} (expected ${manifest.plugin.sha256})`)
  }
  const cliSha = await hash(cli)
  if (cliSha !== manifest.cli.sha256) {
    throw new PackageError(`CLI distribution checksum mismatch: ${cliSha} (expected ${manifest.cli.sha256})`)
  }
  return { plugin, cli }
}

export function verifyPackageTarget(manifest: LabPackageManifest, platform: LabPlatform) {
  if (manifest.platform !== platform) {
    throw new PackageError(
      `Package target ${manifest.target} (${manifest.platform}) does not match requested platform ${platform}`,
    )
  }
}

export function verifyPackageArch(manifest: LabPackageManifest, arch: string) {
  const actual = targetForArch(arch)
  if (manifest.target !== actual.target || manifest.platform !== actual.platform) {
    throw new PackageError(`Package target ${manifest.target} does not match host architecture ${actual.target}`)
  }
  return actual
}

export function verifyDriverClasspath(manifest: LabPackageManifest, actual: LabPackageJar[]) {
  const declared = new Map(actual.map((entry) => [entry.path, entry.sha256]))
  const supplied = new Map(manifest.driver.classpath.map((entry) => [entry.path, entry.sha256]))
  if (
    declared.size !== supplied.size ||
    [...supplied].some(([path, digest]) => declared.get(path) !== digest)
  ) {
    throw new PackageError("Plugin module classpath hashes do not match the supplied driver classpath")
  }
}

export async function verifyPluginContent(
  manifest: LabPackageManifest,
  pluginRoot: string,
  hash: (path: string) => Promise<string> = sha256File,
) {
  if (!existsSync(pluginRoot) || !statSync(pluginRoot).isDirectory()) {
    throw new PackageError(`Installed plugin directory is missing: ${pluginRoot}`)
  }
  const verified: Record<string, string> = {}
  for (const entry of manifest.driver.classpath) {
    const relativePath = entry.path.slice("kilo.jetbrains/".length)
    const file = join(pluginRoot, relativePath)
    if (!existsSync(file) || !statSync(file).isFile()) {
      throw new PackageError(`Installed plugin is missing ${entry.path}`)
    }
    const actual = await hash(file)
    if (actual !== entry.sha256) {
      throw new PackageError(`Installed plugin ${entry.path} does not match supplied artifact (${actual})`)
    }
    verified[entry.path] = actual
  }
  return verified
}

export function readEvidence(input: unknown): LabPackageEvidence {
  if (!isRecord(input)) throw new PackageError("Installed evidence is missing or unreadable")
  return input as LabPackageEvidence
}

export function verifyEvidence(manifest: LabPackageManifest, input: unknown) {
  const evidence = readEvidence(input)
  if (evidence.platform !== manifest.target) {
    throw new PackageError(`Stale install evidence: platform ${String(evidence.platform)} does not match ${manifest.target}`)
  }
  if (evidence.pluginVersion !== manifest.plugin.version) {
    throw new PackageError(
      `Stale install evidence: plugin version ${String(evidence.pluginVersion)} does not match ${manifest.plugin.version}`,
    )
  }
  if (evidence.pluginZipSha !== manifest.plugin.sha256) {
    throw new PackageError("Stale install evidence: installed plugin ZIP does not match the supplied plugin ZIP")
  }
  if (evidence.cliVersion !== manifest.cli.version) {
    throw new PackageError(
      `Stale install evidence: CLI version ${String(evidence.cliVersion)} does not match ${manifest.cli.version}`,
    )
  }
  if (evidence.coreArchiveSha !== manifest.cli.sha256) {
    throw new PackageError("Stale install evidence: installed CLI archive does not match the supplied CLI distribution")
  }
  if (evidence.coreBinarySha !== manifest.cli.binarySha256) {
    throw new PackageError("Stale install evidence: installed CLI binary does not match the supplied CLI distribution")
  }
  if (!isRecord(evidence.driverClasspath)) {
    throw new PackageError("Stale install evidence: driver classpath hashes are missing")
  }
  const declared = Object.entries(evidence.driverClasspath)
  if (
    declared.length !== manifest.driver.classpath.length ||
    declared.some(([path, value]) => manifest.hashes.driverClasspath[path] !== value)
  ) {
    throw new PackageError("Stale install evidence: driver classpath does not match the supplied package")
  }
  return evidence
}

export async function verifyInstalledPackage(
  manifest: LabPackageManifest,
  input: {
    pluginRoot: string
    cliBinary: string
    evidence: unknown
    pluginMarker?: string
    hash?: (path: string) => Promise<string>
  },
) {
  const hash = input.hash ?? sha256File
  verifyEvidence(manifest, input.evidence)
  if (input.pluginMarker !== undefined) {
    if (!existsSync(input.pluginMarker)) throw new PackageError("Stale install evidence: plugin install marker is missing")
    const marker = readFileSync(input.pluginMarker, "utf8").trim()
    if (marker !== manifest.plugin.sha256) {
      throw new PackageError("Stale install evidence: plugin install marker does not match the supplied plugin ZIP")
    }
  }
  const driverClasspath = await verifyPluginContent(manifest, input.pluginRoot, hash)
  if (!existsSync(input.cliBinary) || !statSync(input.cliBinary).isFile()) {
    throw new PackageError(`Installed CLI binary is missing: ${input.cliBinary}`)
  }
  const binarySha = await hash(input.cliBinary)
  if (binarySha !== manifest.cli.binarySha256) {
    throw new PackageError(`Installed CLI binary does not match supplied CLI distribution (${binarySha})`)
  }
  return { driverClasspath, binarySha }
}
