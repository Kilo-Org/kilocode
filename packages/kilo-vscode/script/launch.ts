// Builds the extension and opens it in a separate VS Code instance: per-worktree user data and extensions so parallel
// dev hosts do not collide, and one gitignored server profile shared across worktrees of the same repo (`--isolated`
// for a per-worktree profile, `--fresh` for a temporary one). The installed Kilo CLI login is reused.
// Usage: bun run extension [--fresh] [--isolated] [workspace]
import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { buildExtension } from "./build"
import { reuse } from "./cli-login"
import { launchProfile } from "./launch-profile"
import { sanitizePathEnv } from "../src/util/env-paths"

const root = path.resolve(import.meta.dir, "..")
const args = Bun.argv.slice(2)
const fresh = args.includes("--fresh")
const isolated = args.includes("--isolated")
const workspace = path.resolve(args.find((arg) => !arg.startsWith("--")) ?? process.env.INIT_CWD ?? process.cwd())
// The instance socket lives in the user data directory, and a unix socket path is limited to 103 characters. A deep
// worktree path would exceed that, so the VS Code state directory is per-worktree under the OS temp directory.
const state = fresh
  ? await mkdtemp(path.join(tmpdir(), "kilo-vscode-v2-"))
  : path.join(tmpdir(), `kilo-vscode-v2-${createHash("sha256").update(root).digest("hex").slice(0, 12)}`)
await mkdir(state, { recursive: true })

// Disable VS Code's built-in AI features so Copilot does not activate in the development host, and workspace trust so
// the scratch workspace opens without a prompt and the Agent Manager, git and terminals work right away.
const userDir = path.join(state, "user")
await mkdir(path.join(userDir, "User"), { recursive: true })
await writeFile(
  path.join(userDir, "User", "settings.json"),
  JSON.stringify({ "chat.disableAIFeatures": true, "security.workspace.trust.enabled": false }, null, 2) + "\n",
)

const profile = launchProfile({ root, state, env: process.env, fresh, isolated })
await mkdir(profile, { recursive: true })
// Build the extension in-process and seed the CLI login concurrently; they touch disjoint directories.
const [, reused] = await Promise.all([
  buildExtension().catch((error: unknown) => {
    console.error(error)
    process.exit(1)
  }),
  reuse({ profile, workspace, script: path.resolve(root, "..", "..", "script", "dev-isolated.ts") }).catch(
    (error: unknown) => {
      console.warn(
        `auth: could not reuse the Kilo CLI login: ${error instanceof Error ? error.message : String(error)}`,
      )
      return false
    },
  ),
])
if (reused) console.log("auth: reusing the installed Kilo CLI login")

const code =
  [
    process.env.VSCODE_EXEC_PATH,
    "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code",
    "/Applications/Visual Studio Code - Insiders.app/Contents/Resources/app/bin/code-insiders",
  ].find((file) => file && existsSync(file)) ?? "code"

console.log(`workspace: ${workspace}\nstate: ${state}\nprofile: ${profile}`)
// Strip Electron/VS Code variables so the new instance does not attach to the process that started it, for example a
// VS Code task or the extension host terminal.
const env = Object.fromEntries(
  Object.entries(sanitizePathEnv(process.env)).filter(([key]) => !key.startsWith("ELECTRON_") && !key.startsWith("VSCODE_")),
)
const child = Bun.spawn(
  [
    code,
    "--new-window",
    `--user-data-dir=${userDir}`,
    `--extensions-dir=${path.join(state, "extensions")}`,
    `--extensionDevelopmentPath=${root}`,
    workspace,
  ],
  {
    env: { ...env, KILO_V2_PROFILE: profile },
    stdout: "inherit",
    stderr: "inherit",
  },
)
process.exit(await child.exited)
