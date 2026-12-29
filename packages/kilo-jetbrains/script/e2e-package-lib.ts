import { existsSync, readFileSync, readdirSync, statSync } from "node:fs"
import { isAbsolute, join, relative, resolve } from "node:path"

export const E2E_PACKAGE_SCHEMA = 1

export type E2EPackageEntry = { path: string; sha256: string }

export type E2EPackageManifest = {
  schemaVersion: typeof E2E_PACKAGE_SCHEMA
  target: string
  platform: string
  ideVersion: string
  plugin: {
    file: string
    version: string
    sha256: string
    modules: Record<string, string>
  }
  cli: {
    file: string
    sha256: string
  }
  driver: {
    mainClass: string
    classpath: E2EPackageEntry[]
  }
  hashes: {
    pluginZip: string
    cliDistribution: string
    pluginModules: Record<string, string>
    driverClasspath: Record<string, string>
  }
}

export class E2EPackageError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "E2EPackageError"
  }
}

export function hostTarget(platform: string = process.platform, arch: string = process.arch) {
  const os = platform === "win32" ? "windows" : platform
  const cpu = arch === "aarch64" || arch === "arm64" ? "arm64" : arch === "x64" || arch === "x86_64" || arch === "amd64" ? "x64" : arch
  return { target: `${os}-${cpu}`, platform: `${os}/${cpu}`, os, arch: cpu }
}

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function text(value: unknown, label: string) {
  if (typeof value !== "string" || !value.trim()) throw new E2EPackageError(`Package manifest ${label} must be a non-empty string`)
  return value
}

function sha(value: unknown, label: string) {
  if (typeof value !== "string" || !/^[0-9a-f]{64}$/.test(value)) {
    throw new E2EPackageError(`Package manifest ${label} must be a sha256 digest`)
  }
  return value
}

function filename(value: unknown, label: string) {
  const file = text(value, label)
  if (file.includes("/") || file.includes("\\") || file.includes("..")) {
    throw new E2EPackageError(`Package manifest ${label} must be a plain filename: ${file}`)
  }
  return file
}

function isAbsolutePath(path: string) {
  return path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path) || path.startsWith("\\\\")
}

function map(value: unknown, label: string, validatePath: (path: string) => void, allowAbsolute = false) {
  if (!record(value)) throw new E2EPackageError(`Package manifest ${label} must be an object`)
  const entries = Object.entries(value)
  if (entries.length === 0) throw new E2EPackageError(`Package manifest ${label} must not be empty`)
  const result: Record<string, string> = {}
  for (const [path, digest] of entries) {
    const absolute = isAbsolutePath(path)
    const hasBackslash = path.includes("\\")
    if (
      !path ||
      path.split(/[\\/]/).includes("..") ||
      (!allowAbsolute && (path.startsWith("/") || hasBackslash)) ||
      (allowAbsolute && hasBackslash && !absolute)
    ) {
      throw new E2EPackageError(`Package manifest ${label} path is invalid: ${path}`)
    }
    validatePath(path)
    result[path] = sha(digest, `${label}.${path}`)
  }
  return result
}

export function validateE2EPackage(input: unknown): E2EPackageManifest {
  if (!record(input)) throw new E2EPackageError("Package manifest must be a JSON object")
  if (input.schemaVersion !== E2E_PACKAGE_SCHEMA) {
    throw new E2EPackageError(`Unsupported e2e package schemaVersion: ${String(input.schemaVersion)}`)
  }
  const target = text(input.target, "target")
  const platform = text(input.platform, "platform")
  const ideVersion = text(input.ideVersion, "ideVersion")
  if (!record(input.plugin) || !record(input.cli) || !record(input.driver) || !record(input.hashes)) {
    throw new E2EPackageError("Package manifest is missing plugin, cli, driver, or hashes")
  }
  const modules = map(input.plugin.modules, "plugin.modules", (path) => {
    if (!path.startsWith("lib/") || !path.endsWith(".jar")) {
      throw new E2EPackageError(`Package manifest plugin module path is unexpected: ${path}`)
    }
  })
  for (const side of ["lib/modules/kilo.jetbrains.frontend.jar", "lib/modules/kilo.jetbrains.backend.jar"]) {
    if (!modules[side]) throw new E2EPackageError(`Package manifest plugin modules are missing the split-mode side ${side}`)
  }
  const plugin = {
    file: filename(input.plugin.file, "plugin.file"),
    version: text(input.plugin.version, "plugin.version"),
    sha256: sha(input.plugin.sha256, "plugin.sha256"),
    modules,
  }
  const cli = {
    file: filename(input.cli.file, "cli.file"),
    sha256: sha(input.cli.sha256, "cli.sha256"),
  }
  if (!Array.isArray(input.driver.classpath) || input.driver.classpath.length === 0) {
    throw new E2EPackageError("Package manifest driver.classpath must be a non-empty array")
  }
  const classpath: E2EPackageEntry[] = input.driver.classpath.map((entry, index) => {
    if (!record(entry)) throw new E2EPackageError(`Package manifest driver.classpath[${index}] must be an object`)
    return {
      path: text(entry.path, `driver.classpath[${index}].path`),
      sha256: sha(entry.sha256, `driver.classpath[${index}].sha256`),
    }
  })
  const expectedHashes = Object.fromEntries(classpath.map((entry) => [entry.path, entry.sha256]))
  const hashes = {
    pluginZip: sha(input.hashes.pluginZip, "hashes.pluginZip"),
    cliDistribution: sha(input.hashes.cliDistribution, "hashes.cliDistribution"),
    pluginModules: map(input.hashes.pluginModules, "hashes.pluginModules", () => {}),
    driverClasspath: map(input.hashes.driverClasspath, "hashes.driverClasspath", () => {}, true),
  }
  const mainClass = text(input.driver.mainClass, "driver.mainClass")
  if (hashes.pluginZip !== plugin.sha256) throw new E2EPackageError("Package manifest plugin hashes disagree")
  if (hashes.cliDistribution !== cli.sha256) throw new E2EPackageError("Package manifest CLI hashes disagree")
  if (
    Object.keys(hashes.pluginModules).length !== Object.keys(modules).length ||
    Object.entries(hashes.pluginModules).some(([path, digest]) => modules[path] !== digest)
  ) {
    throw new E2EPackageError("Package manifest plugin module hashes disagree")
  }
  if (
    Object.keys(hashes.driverClasspath).length !== Object.keys(expectedHashes).length ||
    Object.entries(hashes.driverClasspath).some(([path, digest]) => expectedHashes[path] !== digest)
  ) {
    throw new E2EPackageError("Package manifest driver classpath hashes disagree")
  }
  return {
    schemaVersion: E2E_PACKAGE_SCHEMA,
    target,
    platform,
    ideVersion,
    plugin,
    cli,
    driver: { mainClass, classpath },
    hashes,
  }
}

export async function sha256File(path: string) {
  const hash = new Bun.CryptoHasher("sha256")
  for await (const chunk of Bun.file(path).stream()) hash.update(chunk)
  return hash.digest("hex")
}

export async function sha256Path(path: string): Promise<string> {
  const stat = statSync(path)
  if (stat.isFile()) return await sha256File(path)
  if (!stat.isDirectory()) throw new E2EPackageError(`Driver classpath entry is not a file or directory: ${path}`)
  const files: string[] = []
  const walk = (dir: string, prefix: string) => {
    for (const name of readdirSync(dir).sort()) {
      const abs = join(dir, name)
      const rel = prefix ? `${prefix}/${name}` : name
      const info = statSync(abs)
      if (info.isDirectory()) walk(abs, rel)
      else if (info.isFile()) files.push(rel)
    }
  }
  walk(path, "")
  files.sort()
  const hash = new Bun.CryptoHasher("sha256")
  for (const rel of files) {
    hash.update(rel)
    hash.update(new Uint8Array([0]))
    hash.update(await Bun.file(join(path, rel)).arrayBuffer())
  }
  return hash.digest("hex")
}

export function packageFile(dir: string, file: string) {
  const root = resolve(dir)
  const path = resolve(root, file)
  const rel = relative(root, path)
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) throw new E2EPackageError(`Package file escapes its directory: ${file}`)
  return path
}

export function readE2EPackage(manifestPath: string) {
  if (!existsSync(manifestPath) || !statSync(manifestPath).isFile()) {
    throw new E2EPackageError(`Missing e2e package manifest: ${manifestPath}`)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(manifestPath, "utf8"))
  } catch (err) {
    throw new E2EPackageError(`Unreadable e2e package manifest: ${err instanceof Error ? err.message : String(err)}`)
  }
  return { manifest: validateE2EPackage(parsed), dir: dirname(manifestPath) }
}

function dirname(path: string) {
  const index = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"))
  return index >= 0 ? path.slice(0, index) || "." : "."
}

export async function verifyE2EPackage(manifestPath: string, options: { host?: { platform?: string; arch?: string } } = {}) {
  const { manifest, dir } = readE2EPackage(manifestPath)
  const host = hostTarget(options.host?.platform, options.host?.arch)
  if (manifest.target !== host.target || manifest.platform !== host.platform) {
    throw new E2EPackageError(`Package target ${manifest.target} (${manifest.platform}) does not match host ${host.target}`)
  }
  const plugin = packageFile(dir, manifest.plugin.file)
  const cli = packageFile(dir, manifest.cli.file)
  if (!existsSync(plugin) || !statSync(plugin).isFile()) throw new E2EPackageError(`Missing plugin ZIP in package: ${plugin}`)
  if (!existsSync(cli) || !statSync(cli).isFile()) throw new E2EPackageError(`Missing CLI archive in package: ${cli}`)
  const pluginSha = await sha256File(plugin)
  if (pluginSha !== manifest.plugin.sha256) {
    throw new E2EPackageError(`Plugin ZIP checksum mismatch: ${pluginSha} (expected ${manifest.plugin.sha256})`)
  }
  const cliSha = await sha256File(cli)
  if (cliSha !== manifest.cli.sha256) {
    throw new E2EPackageError(`CLI archive checksum mismatch: ${cliSha} (expected ${manifest.cli.sha256})`)
  }
  const classpath: string[] = []
  for (const entry of manifest.driver.classpath) {
    const path = isAbsolute(entry.path) ? entry.path : resolve(dir, entry.path)
    if (!existsSync(path)) throw new E2EPackageError(`Missing driver classpath entry: ${entry.path}`)
    const digest = await sha256Path(path)
    if (digest !== entry.sha256) {
      throw new E2EPackageError(`Driver classpath checksum mismatch for ${entry.path}: ${digest} (expected ${entry.sha256})`)
    }
    classpath.push(path)
  }
  return { manifest, dir, manifestPath, plugin, cli, classpath }
}
