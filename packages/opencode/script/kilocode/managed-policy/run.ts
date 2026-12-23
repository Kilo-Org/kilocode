#!/usr/bin/env bun
import { existsSync, mkdirSync } from "node:fs"
import { join, resolve } from "node:path"

const dir = import.meta.dir
const packageRoot = resolve(dir, "../../..")
const repoRoot = resolve(dir, "../../../../..")
const artifactsRoot = join(packageRoot, ".artifacts")

function usage() {
  return [
    "Usage: bun script/kilocode/managed-policy/run.ts [options] [-- selectors...]",
    "",
    "Options:",
    "  --zsh              Run the 11-case zsh group (defaults to SHELL, BIN-04-, CFG-16-, RL-01-)",
    "  --no-build         Reuse the existing dist/@kilocode/cli-<target>/bin/kilo",
    "  --help             Show this help",
    "",
    "Selectors match exact scenario IDs, group names (CFG, BIN, TOOL, SHELL, KEYS, MCP, CUSTOM, RELOAD),",
    "or ID prefixes ending in '-' (for example BIN-04-). With no selectors the full 102-case Bash",
    "matrix runs. Use '--' to separate selectors from options.",
  ].join("\n")
}

function parse(argv: string[]) {
  const flags = new Set<string>()
  const selectors: string[] = []
  let passthrough = false
  for (const arg of argv) {
    if (passthrough) {
      selectors.push(arg)
      continue
    }
    if (arg === "--") {
      passthrough = true
      continue
    }
    if (arg === "--zsh" || arg === "--no-build" || arg === "--help" || arg === "-h") {
      flags.add(arg === "-h" ? "--help" : arg)
      continue
    }
    if (arg.startsWith("--")) throw new Error(`Unknown option: ${arg}\n\n${usage()}`)
    selectors.push(arg)
  }
  return { flags, selectors }
}

function slug() {
  return Math.random().toString(36).slice(2, 8)
}

async function sha256(path: string) {
  const hash = new Bun.CryptoHasher("sha256")
  for await (const chunk of Bun.file(path).stream()) hash.update(chunk)
  return hash.digest("hex")
}

async function main() {
  const { flags, selectors } = parse(process.argv.slice(2))
  if (flags.has("--help")) {
    console.log(usage())
    return
  }
  const zsh = flags.has("--zsh")
  const targetSlug = process.arch === "arm64" ? "linux-arm64" : "linux-x64"
  const dockerPlatform = process.arch === "arm64" ? "linux/arm64" : "linux/amd64"
  const targetDir = join(packageRoot, "dist", "@kilocode", `cli-${targetSlug}`, "bin")
  const binary = join(targetDir, "kilo")
  const image = "kilo-tui-policy-lab:local"
  const chosen = selectors.length ? selectors : zsh ? ["SHELL", "BIN-04-", "CFG-16-", "RL-01-"] : []

  if (!flags.has("--no-build")) {
    console.log(`[policy-tui] building ${targetSlug} CLI for the terminal lab`)
    const proc = Bun.spawn(["bun", "run", "script/build.ts", `--target=${targetSlug}`], {
      cwd: packageRoot,
      env: { ...process.env, KILO_SKIP_BUNDLED_BWRAP: "1" },
      stdout: "inherit",
      stderr: "inherit",
    })
    const code = await proc.exited
    if (code !== 0) throw new Error(`CLI build failed with exit code ${code}`)
  } else if (!existsSync(binary)) {
    throw new Error(`Missing CLI binary for --no-build: ${binary}`)
  }
  if (!existsSync(binary)) throw new Error(`CLI binary not found after build: ${binary}`)

  const id = slug()
  const artifactDir = join(artifactsRoot, `policy-${id}`)
  const driverDir = join(artifactDir, "driver")
  mkdirSync(driverDir, { recursive: true })
  console.log(`[policy-tui] bundling container driver into ${driverDir}`)
  const bundle = await Bun.build({
    entrypoints: [join(dir, "container.ts"), join(dir, "seed.ts")],
    outdir: driverDir,
    target: "bun",
    format: "esm",
    sourcemap: "none",
  })
  if (!bundle.success) {
    throw new Error(`Failed to bundle TUI lab driver:\n${bundle.logs.map(String).join("\n")}`)
  }
  const mcp = await Bun.build({
    entrypoints: [join(repoRoot, "packages/opencode/test/fixture/mcp-lifecycle-stdio.ts")],
    outdir: driverDir,
    naming: "mcp-lifecycle-stdio.js",
    target: "bun",
    format: "esm",
    sourcemap: "none",
  })
  if (!mcp.success) {
    throw new Error(`Failed to bundle stdio MCP fixture:\n${mcp.logs.map(String).join("\n")}`)
  }

  console.log(`[policy-tui] building Docker lab image ${image}`)
  const dockerBuild = Bun.spawn(
    [
      "docker",
      "build",
      "--platform",
      dockerPlatform,
      "-t",
      image,
      "-f",
      join(dir, "docker", "Dockerfile"),
      join(dir, "docker"),
    ],
    { stdout: "inherit", stderr: "inherit" },
  )
  const buildCode = await dockerBuild.exited
  if (buildCode !== 0) throw new Error(`Docker image build failed with exit code ${buildCode}`)

  const sha = await sha256(binary)
  const containerName = `kilo-tui-policy-${id}`
  const uid = typeof process.getuid === "function" ? process.getuid() : undefined
  const gid = typeof process.getgid === "function" ? process.getgid() : undefined
  const info = Bun.spawnSync(["docker", "info", "--format", "{{json .SecurityOptions}}"], {
    stdout: "pipe",
    stderr: "pipe",
  })
  const security = info.exitCode === 0 ? new TextDecoder().decode(info.stdout) : ""
  const mapped = /rootless|userns/i.test(security)
  const userArgs = !mapped && uid !== undefined && gid !== undefined ? ["--user", `${uid}:${gid}`] : []
  const args = [
    "run",
    "--rm",
    "--init",
    ...userArgs,
    "--name",
    containerName,
    "--platform",
    dockerPlatform,
    "-v",
    `${targetDir}:/opt/kilo/bin:ro`,
    "-v",
    `${artifactDir}:/artifacts`,
    "-e",
    "HOME=/tmp/kilo-home",
    "-e",
    "KILO_BIN=/opt/kilo/bin/kilo",
    "-e",
    "KILO_SEED=/artifacts/driver/seed.js",
    "-e",
    "KILO_ARTIFACTS=/artifacts",
    "-e",
    `KILO_MODE=${zsh ? "zsh" : "bash"}`,
    "-e",
    `KILO_SELECTORS=${chosen.join(",")}`,
    "-e",
    "KILO_STDIO_MCP_FIXTURE=/artifacts/driver/mcp-lifecycle-stdio.js",
    "-e",
    `KILO_BINARY_SHA=${sha}`,
    "-e",
    `KILO_TARGET=${targetSlug}`,
    "-e",
    `KILO_IMAGE=${image}`,
    image,
    "bun",
    "/artifacts/driver/container.js",
  ]
  console.log(
    `[policy-tui] running ${zsh ? "zsh" : "bash"} matrix in container ${containerName} (${chosen.length ? chosen.join(",") : "all cases"})`,
  )
  const cleanup = () => {
    Bun.spawnSync(["docker", "rm", "-f", containerName], { stdout: "ignore", stderr: "ignore" })
  }
  const onSignal = () => {
    cleanup()
    process.exit(130)
  }
  process.on("SIGINT", onSignal)
  process.on("SIGTERM", onSignal)
  try {
    const docker = Bun.spawn(["docker", ...args], { stdout: "inherit", stderr: "inherit" })
    const code = await docker.exited
    if (code !== 0) console.error(`[policy-tui] container exited with code ${code}`)
    console.log(`[policy-tui] artifacts: ${artifactDir}`)
    console.log(`[policy-tui] report: ${join(artifactDir, "report.json")}`)
    process.exitCode = code
  } finally {
    process.off("SIGINT", onSignal)
    process.off("SIGTERM", onSignal)
  }
}

await main()
