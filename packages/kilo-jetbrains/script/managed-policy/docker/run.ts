#!/usr/bin/env bun
import { existsSync, mkdirSync, readdirSync, statSync } from "node:fs"
import { join, resolve } from "node:path"
import {
  bunDockerRuntime,
  containerRunArgs,
  dockerTarget,
  ensureDockerImage,
  imageInspectArgs,
  imagePlatformMatches,
  requireDocker,
  runContainer,
  DockerError,
  type ContainerRunOptions,
  type DockerMount,
  type DockerPort,
  type DockerRuntime,
} from "../../../../kilo-e2e/src/docker"
import { MANAGED_POLICY_EXIT_CODES } from "../../../../kilo-e2e/src/managed-policy/report"
import { listManagedPolicyScenarios, ZSH_SCENARIO_SELECTORS } from "../../../../kilo-e2e/src/managed-policy/scenarios"
import { parseVncPort, VNC_CONTAINER_PORT, vncUrl } from "./vnc"
import {
  LAB_MANIFEST,
  PackageError,
  readLabPackageFile,
  verifyPackageFiles,
  verifyPackageTarget,
  type LabPlatform,
} from "./package"

const dir = import.meta.dir
const repoRoot = resolve(dir, "../../../../..")
const commands = ["build", "package", "install", "consent", "desktop", "matrix", "evidence", "shell", "help"] as const
const flags = ["accept-consent", "auto", "list", "zsh", "no-build", "build"] as const
const values = [
  "artifacts",
  "platform",
  "vnc-port",
  "timeout",
  "license-file",
  "kilo-zip",
  "core-archive",
  "out",
  "package",
] as const

export type Command = (typeof commands)[number]

export class UsageError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "UsageError"
  }
}

export type WrapperOptions = {
  command: Command
  selectors: string[]
  acceptConsent: boolean
  auto: boolean
  list: boolean
  zsh: boolean
  noBuild: boolean
  build: boolean
  artifacts?: string
  platform?: string
  vncPort?: string
  timeout?: string
  licenseFile?: string
  kiloZip?: string
  coreArchive?: string
  out?: string
  package?: string
}

export type ConfigInput = {
  env?: Record<string, string | undefined>
  cwd?: string
  arch?: string
  root?: string
  commit?: string | null
  securityOptions?: string[]
  uid?: number
  gid?: number
  tty?: boolean
}

export type WrapperConfig = {
  root: string
  dir: string
  cwd: string
  env: Record<string, string | undefined>
  image: string
  volume: string
  artifacts: string
  distributions: string
  platform: string
  vncPort: number
  commit: string | null
  securityOptions: string[]
  uid: number
  gid: number
  tty: boolean
}

export type ContainerSpec = {
  name: string
  command: readonly string[]
  mounts: readonly DockerMount[]
  env?: Record<string, string | undefined>
  entrypoint?: string
  interactive?: boolean
  tty?: boolean
  ports?: readonly DockerPort[]
  securityOptions?: readonly string[]
  remove?: boolean
}

export type ExecuteDeps = {
  runtime?: DockerRuntime
  build?: (config: WrapperConfig) => Promise<number>
  name?: (command: Command) => string
  log?: (message: string) => void
  error?: (message: string) => void
}

const allowed: Record<Command, readonly string[]> = {
  package: ["kilo-zip", "core-archive", "no-build", "build", "platform", "out"],
  install: ["kilo-zip", "core-archive", "no-build", "build", "platform", "package"],
  consent: [
    "accept-consent",
    "auto",
    "timeout",
    "license-file",
    "no-build",
    "build",
    "platform",
    "vnc-port",
    "kilo-zip",
    "core-archive",
    "package",
  ],
  desktop: ["timeout", "no-build", "build", "platform", "vnc-port", "kilo-zip", "core-archive", "package"],
  matrix: [
    "accept-consent",
    "list",
    "zsh",
    "timeout",
    "license-file",
    "no-build",
    "build",
    "platform",
    "vnc-port",
    "artifacts",
    "kilo-zip",
    "core-archive",
    "package",
  ],
  evidence: ["no-build", "build", "platform", "package"],
  shell: ["no-build", "build", "platform", "vnc-port", "artifacts"],
  build: ["platform"],
  help: [],
}

export function parsePlatform(value: string) {
  if (value === "linux/amd64" || value === "linux/arm64") return value
  throw new UsageError(`Unsupported --platform value: ${value} (expected linux/amd64 or linux/arm64)`)
}

function validatePort(value: string) {
  const port = Number(value)
  if (!/^\d+$/.test(value) || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new UsageError(`Invalid --vnc-port value: ${value}`)
  }
  return port
}

function isCommand(value: string | undefined): value is Command {
  for (const command of commands) if (command === value) return true
  return false
}

export function parseArgs(argv: string[]): WrapperOptions {
  const first = argv.at(0)
  const explicit = isCommand(first)
  const options: WrapperOptions = {
    command: explicit ? first : "matrix",
    selectors: [],
    acceptConsent: false,
    auto: false,
    list: false,
    zsh: false,
    noBuild: false,
    build: false,
  }
  const used = new Set<string>()
  const start = explicit ? 1 : 0
  let positional = false
  for (let index = start; index < argv.length; index += 1) {
    const arg = argv[index]!
    if (arg === "--") {
      positional = true
      continue
    }
    if (arg === "-h" || arg === "--help") {
      options.command = "help"
      return options
    }
    if (positional || !arg.startsWith("--")) {
      options.selectors.push(arg)
      used.add("selector")
      continue
    }
    const eq = arg.indexOf("=")
    const key = eq > 2 ? arg.slice(2, eq) : arg.slice(2)
    const inline = eq > 2 ? arg.slice(eq + 1) : undefined
    if ((flags as readonly string[]).includes(key)) {
      if (inline !== undefined) throw new UsageError(`Option --${key} does not take a value`)
      used.add(key)
      if (key === "accept-consent") options.acceptConsent = true
      if (key === "auto") options.auto = true
      if (key === "list") options.list = true
      if (key === "zsh") options.zsh = true
      if (key === "no-build") options.noBuild = true
      if (key === "build") options.build = true
      continue
    }
    if ((values as readonly string[]).includes(key)) {
      const value = inline ?? argv[index + 1]
      if (value === undefined || value === "" || (inline === undefined && value.startsWith("--"))) {
        throw new UsageError(`Missing value for --${key}`)
      }
      if (inline === undefined) index += 1
      used.add(key)
      if (key === "artifacts") options.artifacts = value
      if (key === "platform") options.platform = value
      if (key === "vnc-port") options.vncPort = value
      if (key === "timeout") options.timeout = value
      if (key === "license-file") options.licenseFile = value
      if (key === "kilo-zip") options.kiloZip = value
      if (key === "core-archive") options.coreArchive = value
      if (key === "out") options.out = value
      if (key === "package") options.package = value
      continue
    }
    throw new UsageError(`Unknown option ${arg}`)
  }
  if (options.selectors.length > 0 && options.command !== "matrix") {
    throw new UsageError(`Unexpected ${options.command} arguments: ${options.selectors.join(" ")}`)
  }
  for (const key of used) {
    if (key === "selector") continue
    if (!allowed[options.command].includes(key)) {
      throw new UsageError(`Unknown option --${key} for ${options.command}`)
    }
  }
  if (options.platform !== undefined) parsePlatform(options.platform)
  if (options.vncPort !== undefined) validatePort(options.vncPort)
  if (options.timeout !== undefined && (!/^\d+$/.test(options.timeout) || Number(options.timeout) <= 0)) {
    throw new UsageError(`Invalid --timeout value: ${options.timeout}`)
  }
  if (options.package) {
    if (options.build) throw new UsageError("--package is a strict execute path; --build is not allowed")
    if (options.kiloZip || options.coreArchive) {
      throw new UsageError("--package supplies its own artifacts; do not pass --kilo-zip or --core-archive")
    }
  }
  return options
}

export function wrapperSelectors(options: WrapperOptions): string[] {
  if (options.zsh && options.selectors.length === 0) return [...ZSH_SCENARIO_SELECTORS]
  return options.selectors
}

export function listScenarios(options: WrapperOptions): string[] {
  return listManagedPolicyScenarios(wrapperSelectors(options)).map((row) => row.id)
}

function checkedList(options: WrapperOptions) {
  try {
    return listScenarios(options)
  } catch (err) {
    throw new UsageError(err instanceof Error ? err.message : String(err))
  }
}

function gitCommit(root: string) {
  const result = Bun.spawnSync(["git", "-C", root, "rev-parse", "HEAD"], { stdout: "pipe", stderr: "pipe" })
  if (result.exitCode !== 0) return null
  const sha = result.stdout.toString().trim().toLowerCase()
  return /^[0-9a-f]{40}$/.test(sha) ? sha : null
}

export function resolveConfig(options: WrapperOptions, input: ConfigInput = {}): WrapperConfig {
  const env = input.env ?? process.env
  const cwd = input.cwd ?? process.cwd()
  const arch = input.arch ?? process.arch
  const root = input.root ?? repoRoot
  const platform = parsePlatform(options.platform ?? env.KILO_LAB_PLATFORM ?? dockerTarget(arch).platform)
  const artifacts = options.artifacts
    ? resolve(cwd, options.artifacts)
    : env.KILO_LAB_ARTIFACTS_DIR
      ? resolve(cwd, env.KILO_LAB_ARTIFACTS_DIR)
      : join(root, "packages/kilo-jetbrains/.artifacts")
  return {
    root,
    dir,
    cwd,
    env,
    image: env.KILO_LAB_IMAGE ?? "kilo-policy-lab:local",
    volume: env.KILO_LAB_STATE_VOLUME ?? "kilo-policy-lab-state",
    artifacts,
    distributions: join(root, "packages/kilo-jetbrains/build/distributions"),
    platform,
    vncPort: parseVncPort(options.vncPort),
    commit: input.commit !== undefined ? input.commit : gitCommit(root),
    securityOptions: input.securityOptions ?? [],
    uid: input.uid ?? 1000,
    gid: input.gid ?? 1000,
    tty: input.tty ?? (process.stdin.isTTY && process.stdout.isTTY),
  }
}

export function baseMounts(config: WrapperConfig): DockerMount[] {
  return [
    { source: config.volume, target: "/state" },
    { source: config.root, target: "/work", readOnly: true },
    { source: config.artifacts, target: "/work/packages/kilo-jetbrains/.artifacts" },
  ]
}

export function runMounts(
  config: WrapperConfig,
  extra: { zip?: string; core?: string; license?: string; package?: string } = {},
): DockerMount[] {
  const zip: DockerMount[] = extra.zip ? [{ source: extra.zip, target: "/input/kilo.zip", readOnly: true }] : []
  const core: DockerMount[] = extra.core ? [{ source: extra.core, target: "/input/core.tar.gz", readOnly: true }] : []
  const license: DockerMount[] = extra.license
    ? [{ source: extra.license, target: "/input/license.key", readOnly: true }]
    : []
  const pkg: DockerMount[] = extra.package
    ? [{ source: extra.package, target: "/input/package", readOnly: true }]
    : []
  return [...baseMounts(config), ...zip, ...core, ...license, ...pkg]
}

export function containerEnv(
  options: WrapperOptions,
  config: WrapperConfig,
  input: { license?: boolean } = {},
): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {
    KILO_LAB_VNC_HOST_PORT: String(config.vncPort),
    KILO_LAB_ARTIFACTS_HOST: config.artifacts,
  }
  const timeout = options.timeout ?? config.env.KILO_LAB_VNC_FALLBACK_TIMEOUT
  if (timeout) env.KILO_LAB_VNC_FALLBACK_TIMEOUT = timeout
  if (input.license) env.KILO_LAB_LICENSE_FILE = "/input/license.key"
  if (config.commit) env.KILO_LAB_COMMIT = config.commit
  return env
}

export function publishesVnc(command: Command) {
  return command === "consent" || command === "desktop" || command === "matrix" || command === "shell"
}

const PACKAGE_ARG = "/input/package/manifest.json"

export function containerCommand(options: WrapperOptions): string[] {
  const pkg = options.package ? ["--package", PACKAGE_ARG] : []
  if (options.command === "install") {
    if (options.package) return ["install", "--package", PACKAGE_ARG]
    return [
      "install",
      "--kilo-zip",
      "/input/kilo.zip",
      ...(options.coreArchive ? ["--core-archive", "/input/core.tar.gz"] : []),
    ]
  }
  if (options.command === "consent") {
    return [
      "consent",
      ...(options.acceptConsent || options.auto ? ["--accept-consent"] : []),
      ...(options.timeout ? ["--timeout", options.timeout] : []),
      ...pkg,
    ]
  }
  if (options.command === "desktop")
    return ["desktop", ...(options.timeout ? ["--timeout", options.timeout] : []), ...pkg]
  if (options.command === "matrix") {
    const selectors = wrapperSelectors(options)
    return [
      "matrix",
      ...(options.zsh ? ["--zsh"] : []),
      ...(options.acceptConsent ? ["--accept-consent"] : []),
      ...(options.timeout ? ["--timeout", options.timeout] : []),
      ...pkg,
      ...(selectors.length > 0 ? ["--", ...selectors] : []),
    ]
  }
  if (options.command === "evidence") return ["evidence", ...pkg]
  return []
}

export function containerOptions(config: WrapperConfig, spec: ContainerSpec): ContainerRunOptions {
  return {
    image: config.image,
    name: spec.name,
    platform: config.platform,
    securityOptions: spec.securityOptions ?? config.securityOptions,
    uid: config.uid,
    gid: config.gid,
    mounts: spec.mounts,
    ports: spec.ports,
    env: spec.env,
    entrypoint: spec.entrypoint,
    interactive: spec.interactive,
    tty: spec.tty,
    remove: spec.remove,
    command: spec.command,
  }
}

export function containerArgs(config: WrapperConfig, spec: ContainerSpec): string[] {
  return containerRunArgs(containerOptions(config, spec))
}

export function latestPluginZip(distributions: string): string | undefined {
  if (!existsSync(distributions)) return undefined
  return readdirSync(distributions)
    .filter((name) => /^kilo\.jetbrains-.*\.zip$/.test(name))
    .map((name) => join(distributions, name))
    .sort((left, right) => statSync(right).mtimeMs - statSync(left).mtimeMs)[0]
}

async function buildPlugin(config: WrapperConfig): Promise<number> {
  const child = Bun.spawn(["bun", "script/build.ts"], {
    cwd: join(config.root, "packages/kilo-jetbrains"),
    stdout: "inherit",
    stderr: "inherit",
  })
  return await child.exited
}

export async function resolvePluginZip(
  options: WrapperOptions,
  config: WrapperConfig,
  deps: { build?: (config: WrapperConfig) => Promise<number> } = {},
): Promise<string> {
  if (options.kiloZip) {
    const zip = resolve(config.cwd, options.kiloZip)
    if (!existsSync(zip)) throw new UsageError(`Missing plugin ZIP: ${zip}`)
    return zip
  }
  if (options.noBuild && !options.build) {
    const zip = latestPluginZip(config.distributions)
    if (!zip) {
      throw new UsageError(
        `No plugin ZIP found in ${config.distributions}. Rerun without --no-build or pass --kilo-zip <path>.`,
      )
    }
    return zip
  }
  const build = deps.build ?? buildPlugin
  const code = await build(config)
  if (code !== 0) throw new Error(`Plugin build failed with exit code ${code}`)
  const zip = latestPluginZip(config.distributions)
  if (!zip) throw new Error(`Plugin build produced no ZIP in ${config.distributions}`)
  return zip
}

function resolveCore(options: WrapperOptions, config: WrapperConfig): string | undefined {
  if (!options.coreArchive) return undefined
  const core = resolve(config.cwd, options.coreArchive)
  if (!existsSync(core)) throw new UsageError(`Missing Core archive: ${core}`)
  return core
}

function resolveLicense(options: WrapperOptions, config: WrapperConfig): string | undefined {
  const raw = options.licenseFile ?? config.env.KILO_LAB_LICENSE_FILE
  if (!raw) return undefined
  const license = resolve(config.cwd, raw)
  if (!existsSync(license)) throw new UsageError("Supplied license file does not exist")
  if (!statSync(license).isFile()) throw new UsageError("Supplied license file must be a regular file")
  return license
}

function defaultName(command: Command) {
  return `kilo-policy-lab-${command}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`
}

async function hasEvidence(config: WrapperConfig, runtime: DockerRuntime): Promise<boolean> {
  const spec: ContainerSpec = {
    name: defaultName("evidence"),
    command: ["-c", "test -f /state/evidence.json"],
    mounts: [{ source: config.volume, target: "/state" }],
    entrypoint: "sh",
  }
  const result = await runtime.exec(containerArgs(config, spec), { capture: true })
  return result.code === 0
}

async function ensureImage(options: WrapperOptions, config: WrapperConfig, runtime: DockerRuntime, force = false) {
  if (force || options.build) {
    return await ensureDockerImage(
      { image: config.image, context: config.dir, platform: config.platform, force: true },
      runtime,
    )
  }
  if (options.noBuild) {
    const inspected = await runtime.exec(imageInspectArgs(config.image), { capture: true })
    if (inspected.code !== 0) {
      throw new UsageError(
        `Docker image ${config.image} is missing. Build it with 'bun script/managed-policy/docker/run.ts build' or rerun without --no-build.`,
      )
    }
    if (!imagePlatformMatches(inspected.stdout, config.platform)) {
      throw new UsageError(
        `Docker image ${config.image} is ${inspected.stdout.trim() || "unknown"}, expected ${config.platform}. Rebuild it without --no-build.`,
      )
    }
    return { image: config.image, built: false }
  }
  return await ensureDockerImage({ image: config.image, context: config.dir, platform: config.platform }, runtime)
}

export function errorCode(err: unknown) {
  if (err instanceof UsageError || err instanceof PackageError) return MANAGED_POLICY_EXIT_CODES.usage
  if (err instanceof DockerError) {
    return err.code === "plan" ? MANAGED_POLICY_EXIT_CODES.usage : MANAGED_POLICY_EXIT_CODES.failed
  }
  return MANAGED_POLICY_EXIT_CODES.failed
}

const explain = (err: unknown) => (err instanceof Error ? err.message : String(err))

function installSpec(options: WrapperOptions, config: WrapperConfig, name: string, zip?: string, core?: string, pkg?: string) {
  if (pkg) {
    return {
      name,
      command: ["install", "--package", PACKAGE_ARG],
      mounts: runMounts(config, { package: pkg }),
      env: containerEnv(options, config),
    }
  }
  const spec: ContainerSpec = {
    name,
    command: ["install", "--kilo-zip", "/input/kilo.zip", ...(core ? ["--core-archive", "/input/core.tar.gz"] : [])],
    mounts: runMounts(config, { zip, core }),
    env: containerEnv(options, config),
  }
  return spec
}

export function helpText() {
  return [
    "Usage: bun run e2e:jetbrains -- [options] [-- <scenario selectors...>]",
    "       bun script/managed-policy/docker/run.ts <command> [options]",
    "",
    "Commands (default: matrix):",
    "  package [--out DIR] [--kilo-zip PATH] [--core-archive PATH]    Export plugin ZIP, CLI distribution, driver classpath, target and hashes",
    "  install [--kilo-zip PATH] [--core-archive PATH] [--no-build]  Install/verify the plugin, lab plugin and Core cache",
    "  consent [--auto|--accept-consent] [--timeout SECONDS]        Seed/validate first-run consent through noVNC",
    "  desktop [--timeout SECONDS]                                  Start noVNC + persistent IDE for first-run dialogs",
    "  matrix [--accept-consent] [--zsh] [-- <selectors...>]         Run the headful managed-policy matrix",
    "  evidence                                                     Print installed versions and digests",
    "  shell                                                        Open a shell inside the lab container",
    "  build                                                        Force-rebuild the lab Docker image",
    "",
    "Options:",
    "  --accept-consent            Run the allowlisted first-run consent bootstrap",
    "  --list                      List selected scenario IDs using the shared catalog (no Docker needed)",
    "  --zsh                       Use zsh (defaults to the 11-case zsh selector group when no selectors are given)",
    "  --no-build                  Reuse the existing Docker image and plugin ZIP; fail with guidance if missing",
    "  --build                     Force-rebuild the Docker image and plugin ZIP, and reinstall, before running",
    "  --artifacts <dir>           Host artifacts directory (default: packages/kilo-jetbrains/.artifacts)",
    "  --platform <platform>       Docker platform: linux/arm64 or linux/amd64",
    "  --vnc-port <port>           Loopback noVNC host port (default: 6080)",
    "  --timeout <seconds>         VNC fallback hold timeout for consent-required runs",
    "  --license-file <path>       Mount a host licence file read-only at /input/license.key (never logged)",
    "  --kilo-zip <path>           Use an explicit JetBrains plugin ZIP",
    "  --core-archive <path>       Use an explicit Linux Core archive",
    "  --out <dir>                 Package export directory (default: <artifacts>/packages/<platform>)",
    "  --package <dir>             Strict execute path: consume an exported package without building/downloading",
    "",
    "Environment: KILO_LAB_IMAGE, KILO_LAB_STATE_VOLUME, KILO_LAB_ARTIFACTS_DIR, KILO_LAB_PLATFORM,",
    "             KILO_LAB_VNC_FALLBACK_TIMEOUT, KILO_LAB_LICENSE_FILE",
  ].join("\n")
}

export async function execute(options: WrapperOptions, config: WrapperConfig, deps: ExecuteDeps = {}): Promise<number> {
  const log = deps.log ?? ((message: string) => console.log(`[kilo-policy-lab] ${message}`))
  const error = deps.error ?? ((message: string) => console.error(`[kilo-policy-lab] ${message}`))
  const runtime = deps.runtime ?? bunDockerRuntime()
  const name = deps.name ?? defaultName
  const build = deps.build ?? buildPlugin
  if (options.command === "help") {
    console.log(helpText())
    return 0
  }
  try {
    if (options.list) {
      console.log(checkedList(options).join("\n"))
      return 0
    }
    if (options.command === "matrix") checkedList(options)
    const strict = Boolean(options.package)
    const packageDir = options.package ? resolve(config.cwd, options.package) : undefined
    if (strict && packageDir) {
      const manifest = readLabPackageFile(join(packageDir, LAB_MANIFEST))
      verifyPackageTarget(manifest, config.platform as LabPlatform)
      await verifyPackageFiles(manifest, packageDir)
    }
    const license =
      options.command === "consent" || options.command === "matrix" ? resolveLicense(options, config) : undefined
    const core = resolveCore(options, config)
    const probe = await requireDocker(runtime)
    const active: WrapperConfig = { ...config, securityOptions: probe.securityOptions }
    const image = await ensureImage(
      strict ? { ...options, noBuild: true, build: false } : options,
      active,
      runtime,
      options.command === "build",
    )
    if (image.built) log(`Built Docker image ${active.image} (${active.platform})`)
    if (options.command === "build") return 0
    if (options.command === "package") {
      const out = options.out
        ? resolve(config.cwd, options.out)
        : join(active.artifacts, "packages", active.platform.replace("/", "-"))
      mkdirSync(out, { recursive: true })
      const zip = await resolvePluginZip(options, active, { build })
      const mounts: DockerMount[] = [
        { source: out, target: "/output" },
        { source: zip, target: "/input/kilo.zip", readOnly: true },
        ...(core ? [{ source: core, target: "/input/core.tar.gz", readOnly: true }] : []),
      ]
      const spec: ContainerSpec = {
        name: name("package"),
        command: [
          "package",
          "--kilo-zip",
          "/input/kilo.zip",
          "--out",
          "/output",
          ...(core ? ["--core-archive", "/input/core.tar.gz"] : []),
        ],
        mounts,
        env: containerEnv(options, active),
      }
      const result = await runContainer(containerOptions(active, spec), runtime)
      if (result.cleanup.status === "failed")
        error(`Cleanup failed: ${result.cleanup.detail ?? "container cleanup failed"}`)
      if (result.code === 0) log(`Package manifest: ${join(out, LAB_MANIFEST)}`)
      return result.code
    }
    mkdirSync(active.artifacts, { recursive: true })
    mkdirSync(join(active.root, "packages/kilo-jetbrains/.artifacts"), { recursive: true })
    if (strict && packageDir) {
      const install = async () => {
        const spec = installSpec(options, active, name("install"), undefined, undefined, packageDir)
        const result = await runContainer(containerOptions(active, spec), runtime)
        if (result.cleanup.status === "failed")
          error(`Cleanup failed: ${result.cleanup.detail ?? "container cleanup failed"}`)
        return result.code
      }
      if (options.command === "install") return await install()
      if (!(await hasEvidence(active, runtime))) {
        const failed = await install()
        if (failed !== 0) return failed
      }
      const verify: ContainerSpec = {
        name: name("verify" as Command),
        command: ["verify", "--package", PACKAGE_ARG],
        mounts: runMounts(active, { package: packageDir }),
        env: containerEnv(options, active),
      }
      const checked = await runContainer(containerOptions(active, verify), runtime)
      if (checked.cleanup.status === "failed")
        error(`Cleanup failed: ${checked.cleanup.detail ?? "container cleanup failed"}`)
      if (checked.code !== 0) return checked.code
    } else {
      const installs =
        options.command === "install" ||
        options.command === "consent" ||
        options.command === "desktop" ||
        options.command === "matrix" ||
        (options.build && (options.command === "evidence" || options.command === "shell"))
      if (installs) {
        const explicit = Boolean(options.kiloZip || options.coreArchive)
        const needed = options.command === "install" || explicit || options.build || !(await hasEvidence(active, runtime))
        if (needed) {
          const zip = await resolvePluginZip(options, active, { build })
          const spec = installSpec(options, active, name("install"), zip, core)
          const result = await runContainer(containerOptions(active, spec), runtime)
          if (result.cleanup.status === "failed")
            error(`Cleanup failed: ${result.cleanup.detail ?? "container cleanup failed"}`)
          if (result.code !== 0) return result.code
          if (options.command === "install") return 0
        }
      }
    }
    if (publishesVnc(options.command)) log(`VNC: ${vncUrl(active.vncPort)}`)
    if (options.command === "matrix") log(`Artifacts: ${active.artifacts}`)
    const tty = (options.command === "desktop" || options.command === "shell") && active.tty
    const spec: ContainerSpec = {
      name: name(options.command),
      command: options.command === "shell" ? ["-l"] : containerCommand(options),
      mounts: runMounts(active, { license, package: packageDir }),
      env: containerEnv(options, active, { license: Boolean(license) }),
      ports: publishesVnc(options.command) ? [{ host: active.vncPort, container: VNC_CONTAINER_PORT }] : undefined,
      entrypoint: options.command === "shell" ? "bash" : undefined,
      interactive: tty || undefined,
      tty: tty || undefined,
    }
    const result = await runContainer(containerOptions(active, spec), runtime)
    if (result.cleanup.status === "failed")
      error(`Cleanup failed: ${result.cleanup.detail ?? "container cleanup failed"}`)
    return result.code
  } catch (err) {
    error(explain(err))
    return errorCode(err)
  }
}

if (import.meta.main) {
  try {
    const options = parseArgs(process.argv.slice(2))
    if (options.command === "help") {
      console.log(helpText())
      process.exit(0)
    }
    const config = resolveConfig(options)
    const code = await execute(options, config)
    process.exit(code)
  } catch (err) {
    console.error(`[kilo-policy-lab] ${explain(err)}`)
    process.exit(errorCode(err))
  }
}
