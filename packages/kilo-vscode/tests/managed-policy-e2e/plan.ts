import { lstatSync, mkdirSync, realpathSync } from "node:fs"
import { basename, join } from "node:path"
import {
  containerRunArgs,
  dockerTarget,
  imageBuildArgs,
  type ContainerRunOptions,
  type DockerImageBuildOptions,
  type DockerTarget,
} from "@kilocode/kilo-e2e/docker"
import { SetupError, UsageError } from "./errors"

export const VSCODE_VERSION = "1.151.1"
export const VSCODE_COMMIT = "5333c1dd678257d8b3d71cbd683e0923ad2d3d0d"
export const VSCODE_SHA256 = {
  arm64: "29b3a13fb1e730602330c96406a97a3afb57f95c9ec5d20e9fb59acd4b639404",
  x64: "c1deb877948ed2fc6245ed022871e965c75111387ca7a379006008d5386e8255",
} as const

export const VSCODE_IMAGE = `kilo-vscode-policy-lab:${VSCODE_VERSION}`
export const CONTAINER_ARTIFACTS = "/artifacts"
export const CONTAINER_INPUTS = "/inputs"
export const CONTAINER_BIN = "/opt/kilo/bin"
export const CONTAINER_DRIVER_DIR = `${CONTAINER_ARTIFACTS}/driver`
export const CONTAINER_DRIVER = `${CONTAINER_DRIVER_DIR}/driver.js`
export const CONTAINER_SEED = `${CONTAINER_DRIVER_DIR}/seed-needs-organization.js`
export const CONTAINER_MCP_FIXTURE = `${CONTAINER_DRIVER_DIR}/mcp-lifecycle-stdio.js`
export const CONTAINER_INPUT_DRIVER = `${CONTAINER_INPUTS}/driver/driver.js`
const CONTAINER_WORKDIR = "/"

export function resolveTarget(platform?: string, arch: string = process.arch): DockerTarget {
  if (!platform?.trim()) return dockerTarget(arch)
  const value = platform.trim().toLowerCase()
  if (value === "linux/arm64" || value === "arm64") return dockerTarget("arm64")
  if (value === "linux/amd64" || value === "amd64" || value === "x64" || value === "linux/x64")
    return dockerTarget("x64")
  throw new UsageError(`Unsupported platform "${platform}"; use linux/arm64 or linux/amd64`)
}

export function assertDockerHost(platform: string = process.platform): void {
  if (platform === "win32") {
    throw new UsageError(
      "The Docker runner is not supported on Windows hosts; use --native or run the Docker path from WSL/Linux.",
    )
  }
}

export function prepareArtifactsRoot(path: string): string {
  const existing = lstatSync(path, { throwIfNoEntry: false })
  if (!existing) mkdirSync(path, { recursive: true, mode: 0o700 })
  const stat = lstatSync(path)
  if (stat.isSymbolicLink()) throw new SetupError(`Artifact directory must not be a symlink: ${path}`)
  if (!stat.isDirectory()) throw new SetupError(`Artifact path is not a directory: ${path}`)
  if (typeof process.getuid === "function" && stat.uid !== process.getuid()) {
    throw new SetupError(`Artifact directory is not owned by the current user: ${path}`)
  }
  if (process.platform !== "win32" && (stat.mode & 0o022) !== 0) {
    throw new SetupError(`Artifact directory must not be group- or world-writable: ${path}`)
  }
  return realpathSync(path)
}

export type BuildStep = {
  name: string
  command: string
  args: string[]
  cwd: string
  env: Record<string, string>
}

export function linuxBuildSteps(input: {
  target: DockerTarget
  opencodeDir: string
  vscodeDir: string
  vsix: string
}): BuildStep[] {
  const env = { KILO_SKIP_BUNDLED_BWRAP: "1", KILO_LOCAL_BIN_TARGET: input.target.target }
  return [
    {
      name: "build-cli",
      command: "bun",
      args: ["run", "script/build.ts", `--target=${input.target.target}`],
      cwd: input.opencodeDir,
      env: { KILO_SKIP_BUNDLED_BWRAP: "1" },
    },
    {
      name: "stage-cli",
      command: "bun",
      args: ["script/local-bin.ts", `--target=${input.target.target}`],
      cwd: input.vscodeDir,
      env: { KILO_SKIP_BUNDLED_BWRAP: "1" },
    },
    {
      name: "bundle-extension",
      command: "bun",
      args: ["run", "package"],
      cwd: input.vscodeDir,
      env,
    },
    {
      name: "package-vsix",
      command: "bunx",
      args: [
        "vsce",
        "package",
        "--no-dependencies",
        "--skip-license",
        "--target",
        input.target.target,
        "-o",
        input.vsix,
      ],
      cwd: input.vscodeDir,
      env: { ...env, npm_config_ignore_scripts: "true" },
    },
  ]
}

export function elfArch(bytes: Uint8Array): "x64" | "arm64" | undefined {
  if (bytes.length < 20) return undefined
  if (bytes[0] !== 0x7f || bytes[1] !== 0x45 || bytes[2] !== 0x4c || bytes[3] !== 0x46) return undefined
  if (bytes[4] !== 2 || bytes[5] !== 1) return undefined
  const machine = (bytes[18] ?? 0) | ((bytes[19] ?? 0) << 8)
  if (machine === 0x3e) return "x64"
  if (machine === 0xb7) return "arm64"
  return undefined
}

export function assertTargetBinary(bytes: Uint8Array, target: DockerTarget): void {
  const arch = elfArch(bytes)
  if (arch === target.arch) return
  if (!arch) {
    throw new SetupError(
      `Staged CLI binary is not a 64-bit little-endian Linux ELF executable; target ${target.target} requires ${target.arch}. Rebuild without --no-build.`,
    )
  }
  throw new SetupError(
    `Staged CLI binary is Linux ${arch}, but target ${target.target} requires ${target.arch}. Rebuild for ${target.target} or remove --no-build.`,
  )
}

export function imageBuildPlan(input: { target: DockerTarget; dockerDir: string }): DockerImageBuildOptions {
  return {
    image: VSCODE_IMAGE,
    context: input.dockerDir,
    dockerfile: join(input.dockerDir, "Dockerfile"),
    platform: input.target.platform,
    buildArgs: {
      VSCODE_VERSION,
      VSCODE_SHA_ARM64: VSCODE_SHA256.arm64,
      VSCODE_SHA_X64: VSCODE_SHA256.x64,
    },
    labels: { "kilo.e2e.client": "vscode", "kilo.e2e.suite": "managed-policy" },
  }
}

export function imageArgs(input: { target: DockerTarget; dockerDir: string }): string[] {
  return imageBuildArgs(imageBuildPlan(input))
}

export function containerName(run: string): string {
  const safe = run.replace(/[^A-Za-z0-9_.-]/g, "-").replace(/^[^A-Za-z0-9]+/, "")
  return `kilo-vscode-policy-${safe.slice(0, 48) || "run"}`
}

export type ContainerPlanInput = {
  target: DockerTarget
  image?: string
  artifacts: string
  binDir: string
  name: string
  env: Record<string, string>
  securityOptions?: string[] | string
  uid?: number
  gid?: number
}

export function containerPlan(input: ContainerPlanInput): ContainerRunOptions {
  return {
    image: input.image ?? VSCODE_IMAGE,
    name: input.name,
    platform: input.target.platform,
    network: "none",
    capDrop: ["ALL"],
    securityOpt: ["no-new-privileges"],
    securityOptions: input.securityOptions,
    uid: input.uid,
    gid: input.gid,
    mounts: [
      { source: input.artifacts, target: CONTAINER_ARTIFACTS },
      { source: input.binDir, target: CONTAINER_BIN, readOnly: true },
    ],
    env: input.env,
    workdir: CONTAINER_WORKDIR,
    command: ["bun", "--no-env-file", CONTAINER_DRIVER],
    init: true,
    remove: true,
  }
}

export function containerArgs(input: ContainerPlanInput): string[] {
  return containerRunArgs(containerPlan(input))
}

export type ExecuteContainerPlanInput = {
  target: DockerTarget
  image?: string
  inputs: string
  artifacts: string
  name: string
  driverEntry: string
  env: Record<string, string>
  securityOptions?: string[] | string
  uid?: number
  gid?: number
}

export function executeContainerPlan(input: ExecuteContainerPlanInput): ContainerRunOptions {
  return {
    image: input.image ?? VSCODE_IMAGE,
    name: input.name,
    platform: input.target.platform,
    network: "none",
    capDrop: ["ALL"],
    securityOpt: ["no-new-privileges"],
    securityOptions: input.securityOptions,
    uid: input.uid,
    gid: input.gid,
    mounts: [
      { source: input.artifacts, target: CONTAINER_ARTIFACTS },
      { source: input.inputs, target: CONTAINER_INPUTS, readOnly: true },
    ],
    env: input.env,
    workdir: CONTAINER_WORKDIR,
    command: ["bun", "--no-env-file", input.driverEntry],
    init: true,
    remove: true,
  }
}

export function executeContainerArgs(input: ExecuteContainerPlanInput): string[] {
  return containerRunArgs(executeContainerPlan(input))
}

export type ContainerEnvInput = {
  target: DockerTarget
  hostArtifacts: string
  vsix: string
  containerVsix?: string
  hostVsix?: string
  cli?: string
  driverDir?: string
  cliSha: string
  vsixSha: string
  driverSha: string
  imageSha: string
  commit: string
  selectors: string[]
  allowBlocked: boolean
  session?: string
}

export function containerEnv(input: ContainerEnvInput): Record<string, string> {
  const driverDir = input.driverDir ?? CONTAINER_DRIVER_DIR
  const seed = `${driverDir}/seed-needs-organization.js`
  const mcpFixture = `${driverDir}/mcp-lifecycle-stdio.js`
  return {
    KILO_E2E_TARGET: input.target.target,
    KILO_E2E_ARTIFACTS: CONTAINER_ARTIFACTS,
    KILO_E2E_PLATFORM: input.target.platform,
    KILO_E2E_HOST_ARTIFACTS: input.hostArtifacts,
    KILO_E2E_HOST_VSIX: input.hostVsix ?? join(input.hostArtifacts, basename(input.vsix)),
    KILO_E2E_VSIX: input.containerVsix ?? `${CONTAINER_ARTIFACTS}/${basename(input.vsix)}`,
    KILO_E2E_CLI: input.cli ?? `${CONTAINER_BIN}/kilo`,
    KILO_E2E_SELECTORS: input.selectors.join(","),
    KILO_E2E_ALLOW_BLOCKED: input.allowBlocked ? "1" : "0",
    KILO_E2E_EXPECTED_CLI_SHA: input.cliSha,
    KILO_E2E_EXPECTED_VSIX_SHA: input.vsixSha,
    KILO_E2E_EXPECTED_DRIVER_SHA: input.driverSha,
    KILO_E2E_EXPECTED_IMAGE_SHA: input.imageSha,
    KILO_E2E_EXPECTED_VSCODE_VERSION: VSCODE_VERSION,
    KILO_E2E_EXPECTED_VSCODE_COMMIT: VSCODE_COMMIT,
    KILO_E2E_EXPECTED_VSCODE_SHA: VSCODE_SHA256[input.target.arch],
    KILO_E2E_COMMIT: input.commit,
    KILO_E2E_SEED: seed,
    KILO_E2E_DRIVER_DIR: driverDir,
    KILO_E2E_MCP_FIXTURE: mcpFixture,
    KILO_STDIO_MCP_FIXTURE: mcpFixture,
    ...(input.session ? { KILO_E2E_SESSION: input.session } : {}),
  }
}
