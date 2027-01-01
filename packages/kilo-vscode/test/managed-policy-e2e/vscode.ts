import { createHash } from "node:crypto"
import { existsSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"
import { SetupError } from "./errors"
import { command } from "./helpers"
import { installArgs } from "./launch"

export type VscodeProbe = {
  version: string
  commit: string
  arch: string
}

function firstLine(text: string) {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean)
}

export async function probeVscode(executable: string): Promise<VscodeProbe> {
  if (!existsSync(executable)) throw new SetupError(`VS Code executable not found: ${executable}`)
  const result = await command(executable, ["--version"], { allowFailure: true, timeout: 30_000 })
  if (result.exit !== 0) {
    throw new SetupError(`VS Code version probe failed (exit ${result.exit}): ${(result.stderr || result.stdout).trim()}`)
  }
  const lines = result.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  const version = lines[0]
  const commit = lines[1]
  const arch = lines[2] ?? "unknown"
  if (!version || !commit) {
    throw new SetupError(`VS Code --version did not print version and commit: ${JSON.stringify(result.stdout)}`)
  }
  return { version, commit, arch }
}

export async function shellProbe(): Promise<{ shell: string; bash: string }> {
  const path = "/bin/bash"
  if (!existsSync(path)) throw new SetupError("The policy lab container is missing /bin/bash")
  const version = await command(path, ["-c", 'printf "%s" "$BASH_VERSION"'], { allowFailure: true, timeout: 10_000 })
  const banner = await command(path, ["--version"], { allowFailure: true, timeout: 10_000 })
  const located = await command(path, ["-c", "command -v bash"], { allowFailure: true, timeout: 10_000 })
  const resolved = located.exit === 0 && located.stdout.trim() ? located.stdout.trim() : path
  const bash = version.exit === 0 && version.stdout.trim() ? version.stdout.trim() : (firstLine(banner.stdout) ?? "bash")
  return { shell: resolved, bash }
}

export async function cliVersion(binary: string): Promise<string> {
  const result = await command(binary, ["--version"], { allowFailure: true, timeout: 15_000 })
  const line = firstLine(result.stdout) ?? firstLine(result.stderr)
  if (result.exit !== 0 || !line) {
    throw new SetupError(
      `Bundled kilo2 --version failed (exit ${result.exit}): ${(result.stderr || result.stdout).trim().slice(-600)}`,
    )
  }
  return line
}

export function installedExtension(extensionsDir: string): string {
  const dirs = readdirSync(extensionsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith("kilocode.kilo-code-v2-"))
    .map((entry) => join(extensionsDir, entry.name))
  if (dirs.length !== 1) {
    throw new SetupError(
      `Expected one installed kilo-code-v2 extension in ${extensionsDir}, found ${dirs.length}: ${dirs.join(", ")}`,
    )
  }
  const dir = dirs[0]!
  if (!statSync(dir).isDirectory()) throw new SetupError(`Installed extension path is not a directory: ${dir}`)
  return dir
}

export function installedCli(extensionDir: string): string {
  const binary = join(extensionDir, "bin", "kilo2")
  if (!existsSync(binary)) throw new SetupError(`Installed extension is missing bundled bin/kilo2: ${binary}`)
  return binary
}

export async function installVsix(input: {
  cli: string
  vsix: string
  extensions: string
  userData: string
}): Promise<void> {
  const result = await command(
    input.cli,
    ["--no-sandbox", ...installArgs({ vsix: input.vsix, extensions: input.extensions, userData: input.userData })],
    { allowFailure: true, timeout: 120_000 },
  )
  if (result.exit !== 0) {
    throw new SetupError(
      `VS Code VSIX install failed (exit ${result.exit}): ${(result.stderr || result.stdout).trim().slice(-1500)}`,
    )
  }
}

export async function verifyBundledRuntime(input: {
  vsix: string
  vsixSha: string
  cliSha: string
  extensionDir: string
}) {
  const file = await Bun.file(input.vsix).arrayBuffer()
  const actualVsix = createHash("sha256").update(new Uint8Array(file)).digest("hex")
  if (actualVsix !== input.vsixSha) {
    throw new SetupError(`VSIX digest ${actualVsix} does not match expected ${input.vsixSha}`)
  }
  const binary = installedCli(input.extensionDir)
  const actualCli = createHash("sha256").update(new Uint8Array(await Bun.file(binary).arrayBuffer())).digest("hex")
  if (actualCli !== input.cliSha) {
    throw new SetupError(`Bundled kilo2 digest ${actualCli} does not match expected ${input.cliSha}`)
  }
  return { binary, digest: actualCli }
}
