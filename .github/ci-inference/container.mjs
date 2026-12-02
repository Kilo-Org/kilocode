// kilocode_change - new file
import { execFileSync, spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import { realpathSync } from "node:fs"
import { delimiter } from "node:path"

const image = "docker.io/library/node:24-bookworm@sha256:cc20f01f0ea153efb1ec65804424f45637920784bba93874171d228c386fcb5f"
const args = process.argv.slice(2)
const config = JSON.parse(process.env.KILO_CONFIG_CONTENT || "{}")
const legacy = process.env.CI_INFERENCE_SOURCE === "legacy"
const routeEnv = []
const dockerEnv = { PATH: process.env.PATH }
if (legacy) {
  dockerEnv.KILO_API_KEY = process.env.KILO_API_KEY
  dockerEnv.KILO_ORG_ID = process.env.KILO_ORG_ID
  routeEnv.push("--env", "KILO_API_KEY", "--env", "KILO_ORG_ID")
} else {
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
dockerEnv.KILO_CONFIG_CONTENT = JSON.stringify(config)

const workspace = realpathSync(process.env.GITHUB_WORKSPACE)
const prefix = realpathSync(execFileSync("npm", ["prefix", "-g"], { encoding: "utf8" }).trim())
const path = ["/ci-node/bin", "/usr/local/sbin", "/usr/local/bin", "/usr/sbin", "/usr/bin", "/sbin", "/bin"]
const mounts = [
  "--volume", `${workspace}:${workspace}`,
  // The agent's subprocesses share the runner UID: without these read-only
  // overlays they could rewrite the workflow scripts later host steps run,
  // or plant git smudge filters/replace refs in the writable .git that a
  // later host-side git restore would execute or honor.
  "--volume", `${workspace}/.github:${workspace}/.github:ro`,
  "--volume", `${workspace}/.git:${workspace}/.git:ro`,
  "--volume", `${prefix}:/ci-node:ro`,
]
const bun = spawnSync("sh", ["-c", "command -v bun"], { encoding: "utf8" })
if (bun.status === 0 && bun.stdout.trim()) mounts.push("--volume", `${realpathSync(bun.stdout.trim())}:/usr/local/bin/bun:ro`)

const child = spawn("docker", [
  "run", "--rm", "--init", "--interactive", "--network", "host", "--cap-drop", "ALL",
  "--security-opt", "no-new-privileges", "--user", `${process.getuid()}:${process.getgid()}`,
  "--workdir", process.cwd(), ...mounts,
  "--env", `PATH=${path.join(delimiter)}`, "--env", "HOME=/tmp", "--env", "CI=true",
  ...routeEnv,
  "--env", "KILO_DISABLE_AUTOUPDATE=1", "--env", "KILO_DISABLE_DEFAULT_PLUGINS=1",
  "--env", "KILO_DISABLE_PROJECT_CONFIG=1", "--env", "KILO_CONFIG_CONTENT",
  image, "kilo", ...args,
], { stdio: "inherit", env: dockerEnv })
const forward = (signal) => child.kill(signal)
process.once("SIGTERM", forward)
process.once("SIGINT", forward)
try {
  const [code] = await once(child, "exit")
  process.exitCode = code ?? 1
} catch {
  console.error("Could not run the isolated Kilo CLI")
  process.exitCode = 1
} finally {
  process.off("SIGTERM", forward)
  process.off("SIGINT", forward)
}
