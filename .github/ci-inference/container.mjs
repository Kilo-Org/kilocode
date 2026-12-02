// kilocode_change - new file
import { execFileSync, spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import { realpathSync } from "node:fs"
import { delimiter, join } from "node:path"

const image = "docker.io/library/node:24-bookworm@sha256:cc20f01f0ea153efb1ec65804424f45637920784bba93874171d228c386fcb5f"
const args = process.argv.slice(2)
const verifyDocs = args.length === 1 && args[0] === "--verify-docs"
const profile = verifyDocs ? "verify" : process.env.CI_INFERENCE_MOUNTS || "inspect"
const config = verifyDocs ? null : JSON.parse(process.env.KILO_CONFIG_CONTENT || "{}")
const legacy = process.env.CI_INFERENCE_SOURCE === "legacy"
const routeEnv = []
const dockerEnv = { PATH: process.env.PATH }
if (!verifyDocs && legacy) {
  dockerEnv.KILO_API_KEY = process.env.KILO_API_KEY
  dockerEnv.KILO_ORG_ID = process.env.KILO_ORG_ID
  routeEnv.push("--env", "KILO_API_KEY", "--env", "KILO_ORG_ID")
} else if (!verifyDocs) {
  const origin = process.env.CI_INFERENCE_ORIGIN
  if (process.env.CI_INFERENCE_SOURCE !== "org-bot" || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin || "")) {
    throw new Error("Missing local CI inference broker")
  }
  const model = args[args.findIndex((arg) => arg === "-m" || arg === "--model") + 1]
  if (!/^kilo\/[\w./:-]+$/.test(model || "")) throw new Error("CI inference requires a Kilo model")
  const modelId = model.slice("kilo/".length)
  config.provider ??= {}
  const provider = (config.provider.kilo ??= {})
  provider.options = { ...provider.options, apiKey: "ci-transport", baseURL: `${origin}/api/v1` }
  provider.models ??= {}
  provider.models[modelId] = { ...provider.models[modelId], ai_sdk_provider: "openrouter" }
  routeEnv.push("--env", `KILO_API_URL=${origin}`, "--env", `KILO_AI_GATEWAY_URL=${origin}/api/v1`)
}
if (!verifyDocs) dockerEnv.KILO_CONFIG_CONTENT = JSON.stringify(config)

const workspace = realpathSync(process.env.GITHUB_WORKSPACE)
const uid = process.getuid()
const gid = process.getgid()
const path = ["/ci-node/bin", "/usr/local/sbin", "/usr/local/bin", "/usr/sbin", "/usr/bin", "/sbin", "/bin"]
const mounts = [
  "--mount", `type=bind,src=${workspace},dst=${workspace},readonly`,
]
function bind(relative, readOnly = false) {
  const file = join(workspace, relative)
  if (realpathSync(file) !== file) throw new Error(`Not a workspace mount: ${relative}`)
  mounts.push("--mount", `type=bind,src=${file},dst=${file}${readOnly ? ",readonly" : ""}`)
}

if (profile === "tracker") bind("v2-port-out")
else if (profile !== "inspect" && profile !== "docs" && profile !== "verify") {
  throw new Error("Unknown CI workspace profile")
}

let command = ["kilo", ...args]
if (!verifyDocs) {
  const prefix = realpathSync(execFileSync("npm", ["prefix", "-g"], { cwd: "/", encoding: "utf8" }).trim())
  mounts.push("--mount", `type=bind,src=${prefix},dst=/ci-node,readonly`)
  routeEnv.push(
    "--env", "KILO_DISABLE_AUTOUPDATE=1", "--env", "KILO_DISABLE_DEFAULT_PLUGINS=1",
    "--env", "KILO_DISABLE_PROJECT_CONFIG=1", "--env", "KILO_CONFIG_CONTENT",
  )
}
if (profile === "docs" || verifyDocs) {
  const doc = "packages/kilo-docs"
  const source = join(workspace, doc)
  if (realpathSync(source) !== source) throw new Error("Not a workspace docs directory")
  const bun = spawnSync("sh", ["-c", "command -v bun"], { cwd: "/", encoding: "utf8" })
  if (bun.status !== 0 || !bun.stdout.trim()) throw new Error("Bun is required in the docs sandbox")
  mounts.push(
    "--mount", `type=bind,src=${realpathSync(bun.stdout.trim())},dst=/usr/local/bin/bun,readonly`,
    "--mount", `type=bind,src=${source},dst=/ci-docs-src,readonly`,
    "--tmpfs", `${source}:uid=${uid},gid=${gid},mode=0700`,
  )
  const excludes = ["--exclude=./.next"]
  if (!verifyDocs) {
    // Checks can generate files in the sandbox. Only pages, navigation and
    // the batch summaries need to persist in the caller's checkout.
    mounts.push("--tmpfs", `${source}/lib:uid=${uid},gid=${gid},mode=0700`)
    bind(`${doc}/pages`)
    bind(`${doc}/lib/nav`)
    bind("docs-sync-out/agent")
    excludes.push("--exclude=./pages", "--exclude=./lib/nav")
  }
  if (process.env.CI_DOCS_VERIFY_LOG && !verifyDocs) {
    mounts.push(
      "--mount", `type=bind,src=${process.env.CI_DOCS_VERIFY_LOG},dst=${workspace}/docs-sync-out/verify.log,readonly`,
    )
  }
  command = [
    "bash", "-ceu", `set -o pipefail
tar -C /ci-docs-src ${excludes.join(" ")} -cf - . | tar --no-overwrite-dir -xf - -C ${doc}
exec "$@"`, "docs-sandbox",
    ...(verifyDocs
      ? ["bash", "-ceu", "bun run --filter @kilocode/kilo-docs build && bun run --filter @kilocode/kilo-docs test"]
      : command),
  ]
}

const child = spawn("docker", [
  "run", "--rm", "--init", "--interactive", "--network", verifyDocs ? "none" : "host", "--cap-drop", "ALL",
  "--security-opt", "no-new-privileges", "--user", `${uid}:${gid}`,
  "--workdir", process.cwd(), ...mounts,
  "--env", `PATH=${path.join(delimiter)}`, "--env", "HOME=/tmp", "--env", "CI=true",
  "--env", "NEXT_TELEMETRY_DISABLED=1",
  ...routeEnv,
  image, ...command,
], { stdio: "inherit", env: dockerEnv })
const forward = (signal) => child.kill(signal)
process.once("SIGTERM", forward)
process.once("SIGINT", forward)
try {
  const [code] = await once(child, "exit")
  process.exitCode = code ?? 1
} catch {
  console.error("Could not run the isolated CI command")
  process.exitCode = 1
} finally {
  process.off("SIGTERM", forward)
  process.off("SIGINT", forward)
}
