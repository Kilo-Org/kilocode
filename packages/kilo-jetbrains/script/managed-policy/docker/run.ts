#!/usr/bin/env bun
import { existsSync, mkdirSync, readdirSync, statSync } from "node:fs"
import { join, resolve } from "node:path"

const dir = import.meta.dir
const root = resolve(dir, "../../../../..")
const image = process.env.KILO_LAB_IMAGE ?? "kilo-policy-lab:local"
const volume = process.env.KILO_LAB_STATE_VOLUME ?? "kilo-policy-lab-state"
const platform = process.env.KILO_LAB_PLATFORM
const distributions = join(root, "packages/kilo-jetbrains/build/distributions")
const artifacts = process.env.KILO_LAB_ARTIFACTS_DIR
  ? resolve(process.cwd(), process.env.KILO_LAB_ARTIFACTS_DIR)
  : join(root, "packages/kilo-jetbrains/.artifacts")

function fail(message: string): never {
  console.error(`[kilo-policy-lab] ${message}`)
  process.exit(2)
}

async function docker(args: string[], opts: { tty?: boolean; capture?: boolean } = {}) {
  const cmd = ["docker", ...args]
  if (opts.tty && process.stdin.isTTY && process.stdout.isTTY) cmd.splice(2, 0, "-it")
  if (opts.capture) {
    const child = Bun.spawn(cmd, { cwd: root, stdout: "pipe", stderr: "pipe" })
    const [code, out, err] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ])
    return { code, out, err }
  }
  const child = Bun.spawn(cmd, { cwd: root, stdin: "inherit", stdout: "inherit", stderr: "inherit" })
  return { code: await child.exited, out: "", err: "" }
}

function platformArgs() {
  return platform ? ["--platform", platform] : []
}

async function build(force: boolean) {
  if (!force) {
    const existing = await docker(["image", "inspect", image], { capture: true })
    if (existing.code === 0) return
  }
  const result = await docker(["build", ...platformArgs(), "-t", image, dir])
  if (result.code !== 0) process.exit(result.code)
}

function latestPluginZip() {
  if (!existsSync(distributions)) return undefined
  return readdirSync(distributions)
    .filter((name) => /^kilo\.jetbrains-.*\.zip$/.test(name))
    .map((name) => join(distributions, name))
    .sort((left, right) => statSync(right).mtimeMs - statSync(left).mtimeMs)[0]
}

function mounts(extra: string[] = []) {
  mkdirSync(artifacts, { recursive: true })
  mkdirSync(join(root, "packages/kilo-jetbrains/.artifacts"), { recursive: true })
  return [
    "-v",
    `${volume}:/state`,
    "-v",
    `${root}:/work:ro`,
    "-v",
    `${artifacts}:/work/packages/kilo-jetbrains/.artifacts`,
    ...extra,
  ]
}

function runArgs() {
  return ["run", "--rm", "--init", ...platformArgs()]
}

function parseFlags(argv: string[], values: string[], booleans: string[] = []) {
  const options: Record<string, string | true> = {}
  const rest: string[] = []
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!
    if (arg.startsWith("--") && booleans.includes(arg.slice(2))) {
      options[arg.slice(2)] = true
      continue
    }
    if (arg.startsWith("--") && values.includes(arg.slice(2))) {
      const value = argv[index + 1]
      if (!value || value.startsWith("--")) fail(`Missing value for ${arg}`)
      options[arg.slice(2)] = value
      index += 1
      continue
    }
    rest.push(arg)
  }
  return { options, rest }
}

async function install(argv: string[]) {
  const { options, rest } = parseFlags(argv, ["kilo-zip", "core-archive"], ["no-build", "build"])
  if (rest.length > 0) fail(`Unexpected install arguments: ${rest.join(" ")}`)
  const zip = options["kilo-zip"] ? resolve(process.cwd(), String(options["kilo-zip"])) : latestPluginZip()
  if (!zip || !existsSync(zip)) fail("No plugin ZIP found. Build it or pass --kilo-zip <path>.")
  const core = options["core-archive"] ? resolve(process.cwd(), String(options["core-archive"])) : undefined
  if (core && !existsSync(core)) fail(`Missing Core archive: ${core}`)
  await build(options.build === true || options["no-build"] !== true)
  const extra = ["-v", `${zip}:/input/kilo.zip:ro`]
  const args = ["--kilo-zip", "/input/kilo.zip"]
  if (core) {
    extra.push("-v", `${core}:/input/core.tar.gz:ro`)
    args.push("--core-archive", "/input/core.tar.gz")
  }
  const result = await docker([...runArgs(), ...mounts(extra), image, "install", ...args])
  process.exit(result.code)
}

async function desktop(argv: string[]) {
  const { options, rest } = parseFlags(argv, ["timeout"], ["no-build", "build"])
  if (rest.length > 0) fail(`Unexpected desktop arguments: ${rest.join(" ")}`)
  await build(options.build === true || options["no-build"] !== true)
  const args = ["desktop"]
  if (options.timeout) args.push("--timeout", String(options.timeout))
  const result = await docker([...runArgs(), "-p", "127.0.0.1:6080:6080", ...mounts(), image, ...args], { tty: true })
  process.exit(result.code)
}

async function matrix(argv: string[]) {
  const { options, rest } = parseFlags(argv, [], ["no-build", "build"])
  await build(options.build === true || options["no-build"] !== true)
  const result = await docker([...runArgs(), "-p", "127.0.0.1:6080:6080", ...mounts(), image, "matrix", ...rest])
  process.exit(result.code)
}

async function evidence(argv: string[]) {
  const { options, rest } = parseFlags(argv, [], ["no-build", "build"])
  if (rest.length > 0) fail(`Unexpected evidence arguments: ${rest.join(" ")}`)
  await build(options.build === true || options["no-build"] !== true)
  const result = await docker([...runArgs(), ...mounts(), image, "evidence"])
  process.exit(result.code)
}

async function shell() {
  await build(false)
  const result = await docker(
    [...runArgs(), "-p", "127.0.0.1:6080:6080", ...mounts(), "--entrypoint", "bash", image, "-l"],
    { tty: true },
  )
  process.exit(result.code)
}

const [command, ...argv] = process.argv.slice(2)
if (command === "build") {
  await build(true)
  process.exit(0)
}
if (command === "install") await install(argv)
if (command === "desktop") await desktop(argv)
if (command === "matrix") await matrix(argv)
if (command === "evidence") await evidence(argv)
if (command === "shell") await shell()

console.log(
  [
    "Usage: bun script/managed-policy/docker/run.ts <command> [options]",
    "",
    "Commands:",
    "  install [--kilo-zip PATH] [--core-archive PATH] [--no-build]  Install/verify the plugin, lab plugin and Core cache",
    "  desktop [--timeout SECONDS] [--no-build]                     Start noVNC + persistent IDE for first-run dialogs",
    "  matrix [--no-build] [--zsh] [-- <scenario selectors...>]      Run the full headful managed-policy matrix",
    "  evidence [--no-build]                                        Print installed versions and digests",
    "  shell                                                        Open a shell inside the lab container",
    "",
    "Environment: KILO_LAB_IMAGE, KILO_LAB_STATE_VOLUME, KILO_LAB_PLATFORM",
  ].join("\n"),
)
process.exit(command === "help" || command === "--help" ? 0 : 2)
