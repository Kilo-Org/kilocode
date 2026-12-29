import { MANAGED_POLICY_EXIT_CODES, type ManagedPolicyCleanup } from "./managed-policy/report"

export type DockerErrorCode = "unavailable" | "build" | "plan" | "run"

export class DockerError extends Error {
  constructor(
    readonly code: DockerErrorCode,
    message: string,
  ) {
    super(message)
    this.name = "DockerError"
  }
}

export type DockerTarget = {
  arch: "arm64" | "x64"
  target: "linux-arm64" | "linux-x64"
  platform: "linux/arm64" | "linux/amd64"
}

export function dockerTarget(arch: string = process.arch): DockerTarget {
  if (arch === "arm64") return { arch: "arm64", target: "linux-arm64", platform: "linux/arm64" }
  if (arch === "x64") return { arch: "x64", target: "linux-x64", platform: "linux/amd64" }
  throw new DockerError("plan", `Unsupported architecture for Docker targets: ${arch}`)
}

export type DockerCommandResult = { code: number; stdout: string; stderr: string }
export type DockerCommandOptions = { capture?: boolean }

export type DockerCommandRuntime = {
  exec(args: string[], options?: DockerCommandOptions): Promise<DockerCommandResult>
}

export type DockerSignal = "SIGINT" | "SIGTERM"

export type DockerSignals = {
  on(signal: DockerSignal, handler: () => void): void
  off(signal: DockerSignal, handler: () => void): void
}

export type DockerProcess = {
  exited: Promise<number>
  kill(signal?: DockerSignal | "SIGKILL" | number): void
}

export type DockerRuntime = DockerCommandRuntime & {
  spawn(args: string[]): DockerProcess
  signals: DockerSignals
}

function explain(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

function commandFailure(error: unknown): DockerCommandResult {
  return { code: 1, stdout: "", stderr: explain(error) }
}

export function bunDockerRuntime(): DockerRuntime {
  const signals: DockerSignals = {
    on(signal, handler) {
      process.on(signal, handler)
    },
    off(signal, handler) {
      process.off(signal, handler)
    },
  }
  return {
    async exec(args, options) {
      try {
        if (!options?.capture) {
          const child = Bun.spawn(["docker", ...args], {
            stdin: "ignore",
            stdout: "inherit",
            stderr: "inherit",
          })
          return { code: await child.exited, stdout: "", stderr: "" }
        }
        const child = Bun.spawn(["docker", ...args], {
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
        })
        const [code, stdout, stderr] = await Promise.all([
          child.exited,
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
        ])
        return { code, stdout, stderr }
      } catch (error) {
        return commandFailure(error)
      }
    },
    spawn(args) {
      const child = Bun.spawn(["docker", ...args], {
        stdin: "inherit",
        stdout: "inherit",
        stderr: "inherit",
      })
      return { exited: child.exited, kill: (signal) => child.kill(signal) }
    },
    signals,
  }
}

export function parseSecurityOptions(output: string): string[] {
  const text = output.trim()
  if (!text) return []
  try {
    const parsed: unknown = JSON.parse(text)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((item): item is string => typeof item === "string")
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    return text.split(/\s+/).filter(Boolean)
  }
}

export function isMappedUserns(options: string | string[] | undefined): boolean {
  const text = Array.isArray(options) ? options.join(",") : (options ?? "")
  return /rootless|userns/i.test(text)
}

export type DockerAvailability = {
  available: boolean
  rootless: boolean
  securityOptions: string[]
  error?: string
}

export async function dockerPreflight(runtime: DockerCommandRuntime = bunDockerRuntime()): Promise<DockerAvailability> {
  const result = await runtime
    .exec(["info", "--format", "{{json .SecurityOptions}}"], { capture: true })
    .catch(commandFailure)
  if (result.code === 0) {
    const securityOptions = parseSecurityOptions(result.stdout)
    return { available: true, rootless: isMappedUserns(securityOptions), securityOptions }
  }
  const error = (result.stderr || result.stdout).trim() || `docker info exited ${result.code}`
  return { available: false, rootless: false, securityOptions: [], error }
}

export async function requireDocker(runtime: DockerCommandRuntime = bunDockerRuntime()): Promise<DockerAvailability> {
  const probe = await dockerPreflight(runtime)
  if (!probe.available) {
    throw new DockerError(
      "unavailable",
      `Docker is not available: ${probe.error ?? "docker info failed"}. Install or start Docker and retry.`,
    )
  }
  return probe
}

export function containerUser(input: {
  securityOptions?: string | string[]
  uid?: number
  gid?: number
}): string | undefined {
  if (isMappedUserns(input.securityOptions)) return undefined
  if (input.uid === undefined || input.gid === undefined) return undefined
  if (!Number.isInteger(input.uid) || input.uid < 0 || !Number.isInteger(input.gid) || input.gid < 0) {
    throw new DockerError("plan", "Docker UID and GID must be non-negative integers")
  }
  return `${input.uid}:${input.gid}`
}

export function userArgs(input: { securityOptions?: string | string[]; uid?: number; gid?: number }): string[] {
  const user = containerUser(input)
  return user ? ["--user", user] : []
}

export type DockerMount = { source: string; target: string; readOnly?: boolean }

export function mountArgs(mounts: readonly DockerMount[] | undefined): string[] {
  if (!mounts?.length) return []
  const args: string[] = []
  for (const mount of mounts) {
    if (!mount.source || !mount.target) {
      throw new DockerError("plan", "Docker mount requires a non-empty source and target")
    }
    if (mount.source.includes(":") || mount.target.includes(":")) {
      throw new DockerError("plan", `Docker mount paths cannot contain ':' (${mount.source} -> ${mount.target})`)
    }
    if (!mount.target.startsWith("/")) {
      throw new DockerError("plan", `Docker mount target must be an absolute path: ${mount.target}`)
    }
    args.push("-v", `${mount.source}:${mount.target}${mount.readOnly ? ":ro" : ""}`)
  }
  return args
}

export type DockerPort = { host: number; container: number; hostIp?: string }

const loopback = new Set(["127.0.0.1", "::1", "[::1]", "localhost"])

export function portArgs(ports: readonly DockerPort[] | undefined): string[] {
  if (!ports?.length) return []
  const args: string[] = []
  for (const port of ports) {
    const ip = port.hostIp ?? "127.0.0.1"
    if (!loopback.has(ip.toLowerCase())) {
      throw new DockerError("plan", `Docker port publication must bind a loopback address: ${ip}`)
    }
    if (!Number.isInteger(port.host) || port.host < 1 || port.host > 65535) {
      throw new DockerError("plan", `Docker host port must be an integer between 1 and 65535: ${port.host}`)
    }
    if (!Number.isInteger(port.container) || port.container < 1 || port.container > 65535) {
      throw new DockerError("plan", `Docker container port must be an integer between 1 and 65535: ${port.container}`)
    }
    const host = ip.includes(":") && !ip.startsWith("[") ? `[${ip}]` : ip
    args.push("-p", `${host}:${port.host}:${port.container}`)
  }
  return args
}

export function envArgs(env: Record<string, string | undefined> | undefined): string[] {
  if (!env) return []
  const args: string[] = []
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key))
      throw new DockerError("plan", `Invalid Docker environment variable: ${key}`)
    args.push("--env", `${key}=${value}`)
  }
  return args
}

export function labelArgs(labels: Record<string, string> | undefined): string[] {
  if (!labels) return []
  const args: string[] = []
  for (const [key, value] of Object.entries(labels)) {
    if (!key) throw new DockerError("plan", "Docker label key cannot be empty")
    args.push("--label", `${key}=${value}`)
  }
  return args
}

export type ContainerRunOptions = {
  image: string
  command?: readonly string[]
  name?: string
  platform?: string
  user?: string
  uid?: number
  gid?: number
  securityOptions?: string | string[]
  securityOpt?: readonly string[]
  capDrop?: readonly string[]
  network?: string
  mounts?: readonly DockerMount[]
  ports?: readonly DockerPort[]
  env?: Record<string, string | undefined>
  labels?: Record<string, string>
  workdir?: string
  entrypoint?: string
  interactive?: boolean
  tty?: boolean
  init?: boolean
  remove?: boolean
}

export function containerRunArgs(options: ContainerRunOptions): string[] {
  if (!options.image) throw new DockerError("plan", "Docker image is required")
  const args = ["run"]
  if (options.remove !== false) args.push("--rm")
  if (options.init !== false) args.push("--init")
  if (options.name) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(options.name)) {
      throw new DockerError("plan", `Invalid Docker container name: ${options.name}`)
    }
    args.push("--name", options.name)
  }
  if (options.platform) args.push("--platform", options.platform)
  if (options.network) {
    if (!/^[A-Za-z0-9_.-]+$/.test(options.network)) {
      throw new DockerError("plan", `Invalid Docker network: ${options.network}`)
    }
    args.push("--network", options.network)
  }
  for (const cap of options.capDrop ?? []) {
    if (!/^[A-Za-z0-9_.-]+$/.test(cap)) {
      throw new DockerError("plan", `Invalid Docker capability: ${cap}`)
    }
    args.push("--cap-drop", cap)
  }
  for (const opt of options.securityOpt ?? []) {
    if (!opt.trim() || opt.startsWith("-")) {
      throw new DockerError("plan", `Invalid Docker security option: ${opt}`)
    }
    args.push("--security-opt", opt)
  }
  const user =
    options.user ?? containerUser({ securityOptions: options.securityOptions, uid: options.uid, gid: options.gid })
  if (user) args.push("--user", user)
  args.push(...mountArgs(options.mounts))
  args.push(...portArgs(options.ports))
  args.push(...envArgs(options.env))
  args.push(...labelArgs(options.labels))
  if (options.workdir) args.push("-w", options.workdir)
  if (options.entrypoint) args.push("--entrypoint", options.entrypoint)
  if (options.interactive) args.push("-i")
  if (options.tty) args.push("-t")
  args.push(options.image, ...(options.command ?? []))
  return args
}

export type DockerImageBuildOptions = {
  image: string
  context: string
  platform?: string
  dockerfile?: string
  buildArgs?: Record<string, string | undefined>
  labels?: Record<string, string>
  cacheFrom?: readonly string[]
  cacheTo?: string
  pull?: boolean
}

export function imageBuildArgs(options: DockerImageBuildOptions): string[] {
  if (!options.image) throw new DockerError("plan", "Docker image tag is required")
  if (!options.context) throw new DockerError("plan", "Docker build context is required")
  const args = ["build"]
  if (options.platform) args.push("--platform", options.platform)
  if (options.pull) args.push("--pull")
  if (options.dockerfile) args.push("-f", options.dockerfile)
  for (const [key, value] of Object.entries(options.buildArgs ?? {})) {
    if (value === undefined) continue
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      throw new DockerError("plan", `Invalid Docker build argument: ${key}`)
    }
    args.push("--build-arg", `${key}=${value}`)
  }
  args.push(...labelArgs(options.labels))
  for (const source of options.cacheFrom ?? []) args.push("--cache-from", source)
  if (options.cacheTo) args.push("--cache-to", options.cacheTo)
  args.push("-t", options.image, options.context)
  return args
}

const inspectFormat = "{{.Os}}/{{.Architecture}}"

export function imageInspectArgs(image: string): string[] {
  if (!image) throw new DockerError("plan", "Docker image is required")
  return ["image", "inspect", "--format", inspectFormat, image]
}

export function imagePlatformMatches(inspected: string | undefined, platform: string | undefined): boolean {
  if (!platform) return true
  const normalize = (value: string) => value.trim().toLowerCase().split("/").slice(0, 2).join("/")
  return normalize(inspected ?? "") === normalize(platform)
}

export type DockerImageIdentity = { digest: string; platform: string }

const identityFormat = "{{.Id}}|{{.Os}}/{{.Architecture}}"

export function imageIdentityArgs(image: string): string[] {
  if (!image) throw new DockerError("plan", "Docker image is required")
  return ["image", "inspect", "--format", identityFormat, image]
}

export function parseImageIdentity(output: string): DockerImageIdentity | undefined {
  const [rawId = "", rawPlatform = ""] = output.trim().split("|")
  const digest = rawId.trim().replace(/^sha256:/, "")
  const platform = rawPlatform.trim()
  if (!/^[0-9a-f]{64}$/.test(digest) || !platform) return undefined
  return { digest, platform }
}

export async function inspectDockerImage(
  image: string,
  runtime: DockerCommandRuntime = bunDockerRuntime(),
): Promise<DockerImageIdentity | undefined> {
  const result = await runtime.exec(imageIdentityArgs(image), { capture: true }).catch(commandFailure)
  if (result.code !== 0) return undefined
  return parseImageIdentity(result.stdout)
}

export function containerCleanupArgs(name: string): string[] {
  if (!name) throw new DockerError("plan", "Docker container name is required for cleanup")
  return ["rm", "-f", name]
}

export async function ensureDockerImage(
  options: DockerImageBuildOptions & { force?: boolean },
  runtime: DockerCommandRuntime = bunDockerRuntime(),
): Promise<{ image: string; built: boolean }> {
  if (options.force !== true) {
    const inspected = await runtime.exec(imageInspectArgs(options.image), { capture: true }).catch(commandFailure)
    if (inspected.code === 0 && imagePlatformMatches(inspected.stdout, options.platform)) {
      return { image: options.image, built: false }
    }
  }
  const result = await runtime.exec(imageBuildArgs(options)).catch(commandFailure)
  if (result.code !== 0) {
    const detail = (result.stderr || result.stdout).trim()
    throw new DockerError(
      "build",
      `Docker image build failed for ${options.image} (exit ${result.code})${detail ? `: ${detail}` : ""}`,
    )
  }
  return { image: options.image, built: true }
}

export type ContainerResult = {
  code: number
  interrupted: boolean
  cleanup: ManagedPolicyCleanup
}

function cleanupOutcome(
  options: ContainerRunOptions,
  interrupted: boolean,
  results: DockerCommandResult[],
): ManagedPolicyCleanup {
  if (!interrupted) {
    if (options.remove === false) return { status: "skipped", detail: "Container retained because --rm is disabled" }
    return { status: "clean" }
  }
  if (!options.name) return { status: "skipped", detail: "No container name was provided for cleanup" }
  const failed = results.find(
    (result) =>
      result.code !== 0 && !/no such container|already in progress|is not running/i.test(result.stderr + result.stdout),
  )
  if (failed) {
    return {
      status: "failed",
      detail: (failed.stderr || failed.stdout).trim() || `docker rm exited ${failed.code}`,
    }
  }
  return { status: "clean" }
}

export async function runContainer(
  options: ContainerRunOptions,
  runtime: DockerRuntime = bunDockerRuntime(),
): Promise<ContainerResult> {
  const args = containerRunArgs(options)
  const child = (() => {
    try {
      return runtime.spawn(args)
    } catch (error) {
      throw new DockerError("unavailable", `Failed to start docker: ${explain(error)}`)
    }
  })()
  const state = { interrupted: false }
  let timer: ReturnType<typeof setTimeout> | undefined
  const onSignal = () => {
    if (state.interrupted) return
    state.interrupted = true
    child.kill("SIGTERM")
    timer = setTimeout(() => child.kill("SIGKILL"), 5_000)
  }
  runtime.signals.on("SIGINT", onSignal)
  runtime.signals.on("SIGTERM", onSignal)
  const waited = await child.exited.finally(() => {
    if (timer) clearTimeout(timer)
    runtime.signals.off("SIGINT", onSignal)
    runtime.signals.off("SIGTERM", onSignal)
  })
  const results: DockerCommandResult[] = []
  if (state.interrupted && options.name) {
    results.push(await runtime.exec(containerCleanupArgs(options.name), { capture: true }).catch(commandFailure))
  }
  const cleanup = cleanupOutcome(options, state.interrupted, results)
  if (state.interrupted) {
    return { code: MANAGED_POLICY_EXIT_CODES.interrupted, interrupted: true, cleanup }
  }
  const code = cleanup.status === "failed" && waited === 0 ? MANAGED_POLICY_EXIT_CODES.failed : waited
  return { code, interrupted: false, cleanup }
}
