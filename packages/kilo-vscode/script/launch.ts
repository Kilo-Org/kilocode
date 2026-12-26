#!/usr/bin/env bun
/**
 * Build the Kilo VS Code extension and launch it in a development host.
 *
 * Usage:
 *   bun script/launch.ts [options] [workspace]
 *
 * Options:
 *   --no-build        Skip the build step (reuse last build)
 *   --workspace PATH  Folder to open in VS Code (default: repo root)
 *   --mode dev|vsix   "dev" uses --extensionDevelopmentPath, "vsix" packages a VSIX (default: dev)
 *   --app-path PATH   Explicit path to the VS Code executable (auto-detected if omitted)
 *   --state-dir PATH  Directory for isolated VS Code user-data/extensions (default: OS temp per repo)
 *   --kilo-storage-dir PATH  Directory for isolated Kilo XDG storage
 *   --isolated        Shortcut for a persistent isolated instance under <repo>/.kilo-dev
 *   --insiders        Prefer VS Code Insiders over stable
 *   --wait            Block until the VS Code window is closed
 *   --clean           Wipe isolated VS Code dirs and Kilo storage before launching
 *   --preserve-settings  Merge defaults into existing VS Code user settings
 *   --accessible      Enable VS Code accessibility support for assistive-technology testing
 *
 * Environment:
 *   VSCODE_EXEC_PATH  Path to VS Code executable (same as --app-path)
 *
 * Cross-platform: macOS, Linux, and Windows are all supported.
 *
 * The script uses a stable directory per repo checkout under the OS temp dir
 * so nothing accumulates — the same dirs are reused on every launch.
 */
import { $ } from "bun"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { delimiter, join, resolve } from "node:path"
import { spawn } from "node:child_process"
import { editorSpawn } from "./editor-spawn"

const win = process.platform === "win32"
const root = join(import.meta.dir, "..")
const repo = resolve(root, "..", "..")
const temp = tmpdir().trimEnd()

// ---------------------------------------------------------------------------
// Argument parsing
// ---------------------------------------------------------------------------

const valued = new Set(["workspace", "mode", "app-path", "state-dir", "kilo-storage-dir"])

function parse(argv: string[]) {
  const result: Record<string, string | boolean> = {}
  const values: string[] = []

  for (let i = 0; i < argv.length; i++) {
    const item = argv[i]!
    if (!item.startsWith("--")) {
      values.push(item)
      continue
    }

    if (item.startsWith("--no-")) {
      result[item.slice(5)] = false
      continue
    }

    const parts = item.slice(2).split("=", 2)
    const key = parts[0]!
    const raw = parts[1]
    if (raw !== undefined) {
      result[key] = raw
      continue
    }

    const next = argv[i + 1]
    if (!valued.has(key) || !next || next.startsWith("--")) {
      result[key] = true
      continue
    }

    result[key] = next
    i++
  }

  if (typeof result.workspace !== "string" && values[0]) result.workspace = values[0]
  return result
}

function expand(input: string) {
  const value = input.trim()
  if (value === "~") return homedir()
  if (value.startsWith(`~${process.platform === "win32" ? "\\" : "/"}`)) return join(homedir(), value.slice(2))
  return resolve(value)
}

const opts = parse(process.argv.slice(2))

// --isolated defaults both the VS Code state and Kilo storage to <repo>/.kilo-dev
const isolated = opts["isolated"] === true
const dev = join(repo, ".kilo-dev")

// Stable per-repo directory under OS temp — no accumulation
const hash = createHash("sha256").update(repo).digest("hex").slice(0, 12)
const base =
  typeof opts["state-dir"] === "string"
    ? expand(opts["state-dir"])
    : isolated
      ? join(dev, "vscode")
      : join(temp, `kilo-vscode-dev-${hash}`)
const userDir = join(base, "user-data")
const extDir = join(base, "extensions")
const kilo =
  typeof opts["kilo-storage-dir"] === "string" ? expand(opts["kilo-storage-dir"]) : isolated ? dev : undefined

const shouldBuild = opts["build"] !== false
const mode = typeof opts["mode"] === "string" ? opts["mode"] : "dev"
const workspace = typeof opts["workspace"] === "string" && opts["workspace"].trim() ? expand(opts["workspace"]) : repo
const insiders = opts["insiders"] === true
const explicit = typeof opts["app-path"] === "string" ? expand(opts["app-path"]) : undefined
const blocking = opts["wait"] === true
const clean = opts["clean"] === true
const preserve = opts["preserve-settings"] === true
const accessible = opts["accessible"] === true

// ---------------------------------------------------------------------------
// VS Code executable detection
// ---------------------------------------------------------------------------

function which(name: string): string | null {
  const paths = (process.env.PATH ?? "").split(delimiter).filter(Boolean)
  const exts = win ? [".cmd", ".exe", ".bat", ""] : [""]

  for (const dir of paths) {
    for (const ext of exts) {
      const full = join(dir, name.endsWith(ext) ? name : `${name}${ext}`)
      if (existsSync(full)) return full
    }
  }

  return null
}

function detect(): string {
  const env = explicit ?? process.env["VSCODE_EXEC_PATH"]
  if (env && existsSync(env)) return env

  const candidates: string[] = []
  const prefer = insiders ? "insiders" : "stable"

  if (process.platform === "darwin") {
    const order =
      prefer === "insiders"
        ? [
            "/Applications/Visual Studio Code - Insiders.app/Contents/MacOS/Code - Insiders",
            "/Applications/Visual Studio Code.app/Contents/MacOS/Code",
          ]
        : [
            "/Applications/Visual Studio Code.app/Contents/MacOS/Code",
            "/Applications/Visual Studio Code - Insiders.app/Contents/MacOS/Code - Insiders",
          ]
    candidates.push(...order)
  }

  if (process.platform === "linux") {
    const stable = [
      "/usr/share/code/code",
      "/usr/bin/code",
      "/snap/code/current/usr/share/code/code",
      "/var/lib/flatpak/exports/bin/com.visualstudio.code",
    ]
    const ins = [
      "/usr/share/code-insiders/code-insiders",
      "/usr/bin/code-insiders",
      "/snap/code-insiders/current/usr/share/code-insiders/code-insiders",
      "/var/lib/flatpak/exports/bin/com.visualstudio.code.insiders",
    ]
    candidates.push(...(prefer === "insiders" ? [...ins, ...stable] : [...stable, ...ins]))
  }

  if (win) {
    const local = process.env["LOCALAPPDATA"] ?? ""
    const program = process.env["PROGRAMFILES"] ?? "C:\\Program Files"

    const stable = [
      join(local, "Programs", "Microsoft VS Code", "Code.exe"),
      join(program, "Microsoft VS Code", "Code.exe"),
    ]
    const ins = [
      join(local, "Programs", "Microsoft VS Code Insiders", "Code - Insiders.exe"),
      join(program, "Microsoft VS Code Insiders", "Code - Insiders.exe"),
    ]
    candidates.push(...(prefer === "insiders" ? [...ins, ...stable] : [...stable, ...ins]))
  }

  const found = candidates.find((c) => existsSync(c))
  if (found) return found

  // Last resort: PATH lookup
  const path = insiders ? (which("code-insiders") ?? which("code")) : (which("code") ?? which("code-insiders"))
  if (path) return path

  console.error(
    `Could not find VS Code. Set VSCODE_EXEC_PATH or pass --app-path.\n` +
      `Searched:\n${candidates.map((c) => `  ${c}`).join("\n")}`,
  )
  process.exit(1)
}

// ---------------------------------------------------------------------------
// CLI path detection (needed for --mode vsix)
// ---------------------------------------------------------------------------

function codeCli(app: string): string {
  const name = app.toLowerCase().includes("insiders") ? "code-insiders" : "code"
  const direct = which(name)
  if (direct) return direct

  if (process.platform === "darwin") {
    const bundled = app.includes("Insiders")
      ? "/Applications/Visual Studio Code - Insiders.app/Contents/Resources/app/bin/code"
      : "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code"
    if (existsSync(bundled)) return bundled
  }

  console.error(`VS Code CLI (${name}) not found on PATH. Install the shell command or use --mode dev instead.`)
  process.exit(1)
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function newest(paths: string[]) {
  return [...paths].sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
}

// ---------------------------------------------------------------------------
// Build
// ---------------------------------------------------------------------------

async function compile() {
  if (!shouldBuild && existsSync(join(root, "dist", "extension.js"))) {
    console.log("[launch] Skipping build (--no-build)")
    return
  }

  if (!shouldBuild) console.log("[launch] dist/extension.js is missing in this worktree, building first...")
  await ensureDependencies()
  console.log("[launch] Building extension...")
  await $`bun run build:launch`.cwd(root).env(cleanEnv(process.env))
  console.log("[launch] Build complete")
}

function cleanEnv(input: NodeJS.ProcessEnv) {
  const env = { ...input, HOME: homedir().trim() }
  for (const key of ["XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_CONFIG_HOME", "XDG_STATE_HOME", "KILO_TEST_HOME"]) {
    const value = env[key]
    if (value !== undefined) env[key] = value.trim()
  }
  return env
}

async function ensureDependencies() {
  const required = [
    { name: "esbuild", dir: root },
    { name: "@opencode-ai/core/npm", dir: join(repo, "packages", "opencode") },
    { name: "@hey-api/openapi-ts", dir: join(repo, "packages", "sdk", "js") },
  ]
  const ready = required.every((item) => {
    try {
      Bun.resolveSync(item.name, item.dir)
      return true
    } catch {
      return false
    }
  })
  if (ready) return

  console.log("[launch] Worktree dependencies are missing, installing...")
  await $`bun install --frozen-lockfile`.cwd(repo).env(cleanEnv(process.env))
}

// ---------------------------------------------------------------------------
// VSIX packaging (only for --mode vsix)
// ---------------------------------------------------------------------------

async function packageVsix(out: string): Promise<string> {
  await $`bunx vsce package --no-dependencies --skip-license -o ${out}/`.cwd(root)
  const files = newest(
    readdirSync(out)
      .filter((f) => f.endsWith(".vsix"))
      .map((f) => join(out, f)),
  )
  const vsix = files.at(0)
  if (!vsix) {
    console.error(`No VSIX was created in ${out}`)
    process.exit(1)
  }
  return vsix
}

async function installVsix(path: string, app: string) {
  const cmd = codeCli(app)
  // Bun shell loses quoting for shim paths with spaces (e.g. `C:\Program Files\nodejs\code.cmd`),
  // so pass the arguments as an array instead.
  const result = Bun.spawnSync(
    [cmd, `--extensions-dir=${extDir}`, `--user-data-dir=${userDir}`, "--install-extension", path, "--force"],
    { cwd: root, stderr: "pipe" },
  )
  if (result.exitCode !== 0) throw new Error(`Failed to install VSIX: ${result.stderr.toString().trim()}`)
}

// ---------------------------------------------------------------------------
// Settings for isolated instance
// ---------------------------------------------------------------------------

function settings(keep: boolean, enabled: boolean) {
  const dir = join(userDir, "User")
  const file = join(dir, "settings.json")
  const defaults = {
    "chat.disableAIFeatures": true,
    "editor.accessibilitySupport": enabled ? "on" : "off",
    "extensions.autoCheckUpdates": false,
    "extensions.autoUpdate": false,
    "extensions.ignoreRecommendations": true,
    "security.workspace.trust.enabled": false,
    "task.allowAutomaticTasks": "off",
    "telemetry.telemetryLevel": "off",
    "update.mode": "none",
    "workbench.startupEditor": "none",
    "workbench.tips.enabled": false,
    "window.commandCenter": false,
  }

  mkdirSync(dir, { recursive: true })
  const cfg =
    keep && existsSync(file)
      ? { ...defaults, ...load(file), ...(enabled ? { "editor.accessibilitySupport": "on" } : {}) }
      : defaults

  writeFileSync(file, JSON.stringify(cfg, null, 2) + "\n")
}

function load(file: string) {
  try {
    const cfg = JSON.parse(readFileSync(file, "utf8"))
    if (cfg && typeof cfg === "object" && !Array.isArray(cfg)) return cfg as Record<string, unknown>
  } catch (err) {
    console.warn(
      `[launch] Could not parse existing settings.json, rewriting defaults: ${err instanceof Error ? err.message : String(err)}`,
    )
    return {}
  }

  console.warn("[launch] Existing settings.json root is not an object, rewriting defaults")
  return {}
}

// ---------------------------------------------------------------------------
// Launch
// ---------------------------------------------------------------------------

async function launch() {
  await compile()

  if (clean) {
    console.log("[launch] Cleaning previous state...")
    rmSync(base, { recursive: true, force: true })
    if (kilo) rmSync(kilo, { recursive: true, force: true })
  }

  mkdirSync(userDir, { recursive: true })
  mkdirSync(extDir, { recursive: true })

  const app = detect()

  settings(preserve, accessible)

  const args = [workspace, `--extensions-dir=${extDir}`, `--user-data-dir=${userDir}`, "--skip-release-notes"]

  if (mode === "dev") {
    args.push(`--extensionDevelopmentPath=${root}`)
    args.push("--disable-extension=kilocode.kilo-code")
  }

  if (mode === "vsix") {
    const out = join(base, "vsix")
    mkdirSync(out, { recursive: true })
    const vsix = await packageVsix(out)
    await installVsix(vsix, app)
    console.log(`[launch] Installed VSIX: ${vsix}`)
  }

  if (blocking) {
    args.push("--wait")
  }

  // Strip Electron/VS Code env vars so the spawned instance doesn't attach
  // to the current Electron process (e.g. when launched from a VS Code task).
  const env = cleanEnv(process.env)
  if (kilo) {
    env.XDG_DATA_HOME = join(kilo, "data")
    env.XDG_CONFIG_HOME = join(kilo, "config")
    env.XDG_STATE_HOME = join(kilo, "state")
    env.XDG_CACHE_HOME = join(kilo, "cache")
    // Some Kilo paths resolve off os.homedir() instead of XDG (the legacy
    // ~/.kilocode/cli/config.json credential and the macOS managed account
    // store under ~/Library/Application Support/kilo-uts). Redirect HOME into
    // the isolated dir so those never read or write the real user's auth.
    env.HOME = join(kilo, "home")
    mkdirSync(env.HOME, { recursive: true })
  }
  for (const key of Object.keys(env)) {
    if (key.startsWith("ELECTRON_") || key.startsWith("VSCODE_")) delete env[key]
  }

  console.log(`[launch] Starting VS Code (${mode} mode)`)
  console.log(`[launch] Executable: ${app}`)
  console.log(`[launch] Workspace:  ${workspace}`)
  console.log(`[launch] State:      ${base}`)
  if (kilo) console.log(`[launch] Kilo state: ${kilo}`)
  console.log(`[launch] Accessibility support: ${accessible ? "on" : "off"}`)

  if (blocking) {
    const result = Bun.spawnSync([app, ...args], {
      cwd: workspace,
      env,
      stdio: ["ignore", "inherit", "inherit"],
    })
    console.log(`[launch] VS Code exited (code ${result.exitCode})`)
    return
  }

  // Argument arrays keep paths with spaces intact; see editorSpawn for the rationale.
  const editor = editorSpawn(app, args, workspace, env)
  const child = spawn(editor.command, editor.args, editor.options)
  child.unref()

  console.log(`[launch] VS Code launched (pid ${child.pid})`)
}

try {
  await launch()
} catch (err) {
  console.error(`[launch] ERROR: ${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
}
