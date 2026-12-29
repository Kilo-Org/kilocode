import {
  chmodSync,
  closeSync,
  cpSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  rmdirSync,
  writeFileSync,
} from "node:fs"
import { basename, dirname, join, resolve, sep } from "node:path"
import type { DockerTarget } from "@kilocode/kilo-e2e/docker"
import { SetupError } from "./errors"
import { assertDriverBundle, sha256Directory, sha256File } from "./integrity"
import { elfArch, VSCODE_COMMIT, VSCODE_IMAGE, VSCODE_SHA256, VSCODE_VERSION } from "./plan"

export const INPUTS_MANIFEST_VERSION = 1
export const INPUTS_KIND = "kilo-vscode-policy-inputs"
export const INPUTS_MANIFEST_FILE = "manifest.json"
export const INPUTS_VSIX_FILE = "kilo-code-managed-policy.vsix"
export const INPUTS_CLI_FILE = "kilo"
export const INPUTS_DRIVER_DIR = "driver"
export const EMBEDDED_CLI_ENTRY = "extension/bin/kilo"

export type InputsManifest = {
  schemaVersion: 1
  kind: typeof INPUTS_KIND
  commit: string
  target: DockerTarget
  vscode: { version: string; commit: string; archiveSha256: string }
  image: { ref: string; platform: string }
  files: { vsix: string; cli: string; driver: string }
  entry: string
  digests: { vsix: string; embeddedCli: string; driver: string; image: string }
}

export type VerifyEmbedded = (input: { file: string; entry: string }) => Promise<string>

export type PackagedInputs = {
  root: string
  manifest: InputsManifest
  target: DockerTarget
  vsix: string
  cli: string
  driver: string
  seed: string
  mcpFixture: string
  digests: InputsManifest["digests"]
}

const digestPattern = /^[0-9a-f]{64}$/

function record(value: unknown, path: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new SetupError(`Invalid inputs manifest section ${path}`)
  }
  return value as Record<string, unknown>
}

function text(value: unknown, path: string): string {
  if (typeof value !== "string" || !value.trim() || value !== value.trim()) {
    throw new SetupError(`Invalid inputs manifest field ${path}`)
  }
  return value
}

function digest(value: unknown, path: string): string {
  const result = text(value, path)
  if (!digestPattern.test(result)) throw new SetupError(`Invalid inputs manifest digest ${path}: ${result}`)
  return result
}

function relative(value: unknown, path: string): string {
  const result = text(value, path)
  const parts = result.split("/")
  if (result.startsWith("/") || result.includes("\\") || parts.some((part) => !part || part === "." || part === "..")) {
    throw new SetupError(`Invalid inputs manifest path ${path}: ${result}`)
  }
  return result
}

function target(value: unknown): DockerTarget {
  const raw = record(value, "target")
  const arch = text(raw.arch, "target.arch")
  const name = text(raw.target, "target.target")
  const platform = text(raw.platform, "target.platform")
  if (arch === "arm64" && name === "linux-arm64" && platform === "linux/arm64") {
    return { arch, target: name, platform }
  }
  if (arch === "x64" && name === "linux-x64" && platform === "linux/amd64") {
    return { arch, target: name, platform }
  }
  throw new SetupError(`Invalid inputs manifest target ${arch}/${name}/${platform}`)
}

export function parseInputsManifest(input: unknown): InputsManifest {
  const raw = record(input, "manifest")
  if (raw.schemaVersion !== INPUTS_MANIFEST_VERSION) {
    throw new SetupError(`Unsupported inputs manifest schemaVersion: ${String(raw.schemaVersion)}`)
  }
  if (raw.kind !== INPUTS_KIND) throw new SetupError(`Unsupported inputs manifest kind: ${String(raw.kind)}`)
  const commit = text(raw.commit, "commit")
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new SetupError(`Invalid inputs manifest commit: ${commit}`)
  const targetValue = target(raw.target)
  const vscode = record(raw.vscode, "vscode")
  if (vscode.version !== VSCODE_VERSION) {
    throw new SetupError(`Inputs manifest VS Code version ${String(vscode.version)} does not match ${VSCODE_VERSION}`)
  }
  if (vscode.commit !== VSCODE_COMMIT) {
    throw new SetupError(`Inputs manifest VS Code commit ${String(vscode.commit)} does not match ${VSCODE_COMMIT}`)
  }
  const archiveSha256 = digest(vscode.archiveSha256, "vscode.archiveSha256")
  if (archiveSha256 !== VSCODE_SHA256[targetValue.arch]) {
    throw new SetupError(`Inputs manifest VS Code archive digest does not match pinned ${targetValue.arch} archive`)
  }
  const image = record(raw.image, "image")
  const ref = text(image.ref, "image.ref")
  if (ref !== VSCODE_IMAGE) throw new SetupError(`Inputs manifest image ref ${ref} does not match ${VSCODE_IMAGE}`)
  const imagePlatform = text(image.platform, "image.platform")
  if (imagePlatform !== targetValue.platform) {
    throw new SetupError(`Inputs manifest image platform ${imagePlatform} does not match ${targetValue.platform}`)
  }
  const files = record(raw.files, "files")
  const vsix = relative(files.vsix, "files.vsix")
  const cli = relative(files.cli, "files.cli")
  const driver = relative(files.driver, "files.driver")
  const entry = text(raw.entry, "entry")
  if (entry !== EMBEDDED_CLI_ENTRY) throw new SetupError(`Unsupported inputs manifest entry: ${entry}`)
  const digests = record(raw.digests, "digests")
  return {
    schemaVersion: INPUTS_MANIFEST_VERSION,
    kind: INPUTS_KIND,
    commit,
    target: targetValue,
    vscode: { version: vscode.version as string, commit: vscode.commit as string, archiveSha256 },
    image: { ref, platform: imagePlatform },
    files: { vsix, cli, driver },
    entry,
    digests: {
      vsix: digest(digests.vsix, "digests.vsix"),
      embeddedCli: digest(digests.embeddedCli, "digests.embeddedCli"),
      driver: digest(digests.driver, "digests.driver"),
      image: digest(digests.image, "digests.image"),
    },
  }
}

function inside(root: string, path: string): boolean {
  const prefix = root.endsWith(sep) ? root : `${root}${sep}`
  return path === root || path.startsWith(prefix)
}

function canonical(path: string): string {
  const abs = resolve(path)
  const existing = lstatSync(abs, { throwIfNoEntry: false })
  if (existing) return realpathSync(abs)
  const parent = dirname(abs)
  if (parent === abs) return abs
  return join(canonical(parent), basename(abs))
}

export function assertSeparatedRoots(inputs: string, artifacts: string): void {
  const source = canonical(inputs)
  const output = canonical(artifacts)
  if (inside(source, output) || inside(output, source)) {
    throw new SetupError(`Packaged inputs directory ${source} and artifact directory ${output} must be separate`)
  }
}

export function preparePackageRoot(path: string): string {
  const abs = resolve(path)
  const parent = dirname(abs)
  if (parent !== abs) mkdirSync(parent, { recursive: true })
  const canonicalParent = parent === abs ? abs : realpathSync(parent)
  const root = parent === abs ? abs : join(canonicalParent, basename(abs))
  try {
    mkdirSync(root, { mode: 0o700 })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      const detail = error instanceof Error ? error.message : String(error)
      throw new SetupError(`Could not create package output directory ${abs}: ${detail}`)
    }
  }
  const stat = lstatSync(root)
  if (stat.isSymbolicLink()) throw new SetupError(`Package output directory must not be a symlink: ${abs}`)
  if (!stat.isDirectory()) throw new SetupError(`Package output path is not a directory: ${abs}`)
  if (readdirSync(root).length) throw new SetupError(`Package output directory must be empty: ${abs}`)
  if (typeof process.getuid === "function" && stat.uid !== process.getuid()) {
    throw new SetupError(`Package output directory is not owned by the current user: ${abs}`)
  }
  if (process.platform !== "win32" && (stat.mode & 0o022) !== 0) {
    throw new SetupError(`Package output directory must not be group- or world-writable: ${abs}`)
  }
  const canonical = realpathSync(root)
  if (canonical !== root) throw new SetupError(`Package output directory resolved unexpectedly: ${abs}`)
  return canonical
}

function entry(root: string, path: string, kind: "file" | "directory"): string {
  let current = root
  for (const part of path.split("/")) {
    current = join(current, part)
    const stat = lstatSync(current, { throwIfNoEntry: false })
    if (!stat) throw new SetupError(`Packaged input is missing: ${path}`)
    if (stat.isSymbolicLink()) throw new SetupError(`Packaged input must not be a symlink: ${path}`)
  }
  const stat = lstatSync(current)
  if (kind === "file" && !stat.isFile()) throw new SetupError(`Packaged input is not a file: ${path}`)
  if (kind === "directory" && !stat.isDirectory()) throw new SetupError(`Packaged input is not a directory: ${path}`)
  return current
}

function assertExecutable(file: string): void {
  if (process.platform === "win32") return
  const stat = lstatSync(file)
  if ((stat.mode & 0o111) === 0) {
    throw new SetupError(`Packaged CLI at ${file} is not executable; restore execute permissions`)
  }
}

function assertElf(file: string, target: DockerTarget): void {
  const fd = openSync(file, "r")
  try {
    const buffer = Buffer.alloc(64)
    const bytes = buffer.subarray(0, readSync(fd, buffer, 0, buffer.length, 0))
    const arch = elfArch(bytes)
    if (arch === target.arch) return
    if (!arch) {
      throw new SetupError(
        `Packaged CLI at ${file} is not a 64-bit little-endian Linux ELF executable; target ${target.target} requires ${target.arch}`,
      )
    }
    throw new SetupError(
      `Packaged CLI at ${file} is Linux ${arch}, but target ${target.target} requires ${target.arch}`,
    )
  } finally {
    closeSync(fd)
  }
}

export async function loadPackagedInputs(input: {
  dir: string
  verifyEmbedded: VerifyEmbedded
}): Promise<PackagedInputs> {
  const abs = resolve(input.dir)
  const stat = lstatSync(abs, { throwIfNoEntry: false })
  if (!stat) throw new SetupError(`Packaged inputs directory not found: ${abs}`)
  if (stat.isSymbolicLink()) throw new SetupError(`Packaged inputs directory must not be a symlink: ${abs}`)
  if (!stat.isDirectory()) throw new SetupError(`Packaged inputs path is not a directory: ${abs}`)
  if (typeof process.getuid === "function" && stat.uid !== process.getuid()) {
    throw new SetupError(`Packaged inputs directory is not owned by the current user: ${abs}`)
  }
  if (process.platform !== "win32" && (stat.mode & 0o022) !== 0) {
    throw new SetupError(`Packaged inputs directory must not be group- or world-writable: ${abs}`)
  }
  const root = realpathSync(abs)
  const manifestPath = entry(root, INPUTS_MANIFEST_FILE, "file")
  const parsed = (() => {
    try {
      return JSON.parse(readFileSync(manifestPath, "utf8")) as unknown
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      throw new SetupError(`Invalid packaged inputs manifest at ${manifestPath}: ${detail}`)
    }
  })()
  const manifest = parseInputsManifest(parsed)
  const vsix = entry(root, manifest.files.vsix, "file")
  const cli = entry(root, manifest.files.cli, "file")
  const driver = entry(root, manifest.files.driver, "directory")
  const seed = entry(root, `${manifest.files.driver}/seed-needs-organization.js`, "file")
  const mcpFixture = entry(root, `${manifest.files.driver}/mcp-lifecycle-stdio.js`, "file")

  assertExecutable(cli)
  assertElf(cli, manifest.target)

  const vsixDigest = sha256File(vsix)
  if (vsixDigest !== manifest.digests.vsix) {
    throw new SetupError(`Packaged VSIX digest ${vsixDigest} does not match manifest ${manifest.digests.vsix}`)
  }
  const embedded = await input.verifyEmbedded({ file: vsix, entry: manifest.entry }).catch((error: unknown) => {
    const detail = error instanceof Error ? error.message : String(error)
    throw new SetupError(`Invalid packaged VSIX at ${vsix}: ${detail}`)
  })
  if (embedded !== manifest.digests.embeddedCli) {
    throw new SetupError(
      `Packaged VSIX embedded CLI digest ${embedded} does not match manifest ${manifest.digests.embeddedCli}`,
    )
  }
  const cliDigest = sha256File(cli)
  if (cliDigest !== manifest.digests.embeddedCli) {
    throw new SetupError(
      `Packaged CLI digest ${cliDigest} does not match manifest embedded CLI digest ${manifest.digests.embeddedCli}`,
    )
  }
  assertDriverBundle(driver, manifest.digests.driver)
  return {
    root,
    manifest,
    target: manifest.target,
    vsix,
    cli,
    driver,
    seed,
    mcpFixture,
    digests: manifest.digests,
  }
}

export async function writeInputsPackage(input: {
  dir: string
  vsix: string
  cli: string
  driver: string
  commit: string
  target: DockerTarget
  image: { ref: string; platform: string; digest: string }
  verifyEmbedded: VerifyEmbedded
}): Promise<PackagedInputs> {
  const root = preparePackageRoot(input.dir)
  const staging = mkdtempSync(join(dirname(root), ".kilo-vscode-policy-package-"))
  try {
    const vsix = join(staging, INPUTS_VSIX_FILE)
    const cli = join(staging, INPUTS_CLI_FILE)
    const driver = join(staging, INPUTS_DRIVER_DIR)
    cpSync(input.vsix, vsix)
    cpSync(input.cli, cli)
    if (process.platform !== "win32") chmodSync(cli, lstatSync(input.cli).mode & 0o777)
    cpSync(input.driver, driver, { recursive: true, dereference: true })
    const manifest: InputsManifest = {
      schemaVersion: INPUTS_MANIFEST_VERSION,
      kind: INPUTS_KIND,
      commit: input.commit,
      target: input.target,
      vscode: {
        version: VSCODE_VERSION,
        commit: VSCODE_COMMIT,
        archiveSha256: VSCODE_SHA256[input.target.arch],
      },
      image: { ref: input.image.ref, platform: input.image.platform },
      files: { vsix: INPUTS_VSIX_FILE, cli: INPUTS_CLI_FILE, driver: INPUTS_DRIVER_DIR },
      entry: EMBEDDED_CLI_ENTRY,
      digests: {
        vsix: sha256File(vsix),
        embeddedCli: sha256File(cli),
        driver: sha256Directory(driver),
        image: input.image.digest,
      },
    }
    const path = join(staging, INPUTS_MANIFEST_FILE)
    writeFileSync(path, `${JSON.stringify(parseInputsManifest(manifest), null, 2)}\n`, { mode: 0o600 })
    await loadPackagedInputs({ dir: staging, verifyEmbedded: input.verifyEmbedded })
    try {
      rmdirSync(root)
      renameSync(staging, root)
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      throw new SetupError(`Could not finalize packaged inputs at ${root}: ${detail}`)
    }
    try {
      return await loadPackagedInputs({ dir: root, verifyEmbedded: input.verifyEmbedded })
    } catch (error) {
      rmSync(root, { recursive: true, force: true })
      throw error
    }
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}
