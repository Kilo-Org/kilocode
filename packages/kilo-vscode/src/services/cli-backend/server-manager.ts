import { type ChildProcess } from "child_process"
import { spawn } from "../../util/process"
import * as crypto from "crypto"
import * as fs from "fs"
import * as path from "path"
import * as vscode from "vscode"
import { resolveLocalBwrapEnv, resolveTreeSitterEnv } from "./cli-resources"
import { t } from "./i18n"
import { ensureServerCwd, scanServerPort } from "./server-utils"
import { organizationEnv, WORKSPACE_ORGANIZATION_KEY } from "./workspace-organization"

export interface ServerInstance {
  port: number
  password: string
  process: ChildProcess
}

const STARTUP_TIMEOUT_SECONDS = 30
const STARTUP_OUTPUT_LIMIT = 1024
const PROCESS_EXIT_WAIT_MS = 5000

type WorkspaceFolderLike = { uri: { fsPath: string } }
type ServerExitListener = (code: number | null, signal: NodeJS.Signals | null) => void

/**
 * Process-control seam used by {@link terminateProcessForRestart}. Production code wires it to a
 * real ChildProcess; tests inject fakes to cover the SIGTERM/SIGKILL escalation without spawning.
 */
export interface RestartProcessControls {
  kill: (signal: NodeJS.Signals) => void
  isAlive: () => boolean
  waitForExit: (timeoutMs: number) => Promise<void>
}

/**
 * Kill a wedged CLI process with the restart discipline (#16497): SIGTERM, wait, escalate to
 * SIGKILL when the process ignores it, and refuse to proceed if even SIGKILL did not take effect.
 * Extracted as a pure, vscode-free function so the escalation state machine is unit testable.
 * Throws when the manager was disposed mid-restart or when the process survives SIGKILL.
 */
export async function terminateProcessForRestart(
  controls: RestartProcessControls,
  isDisposed: () => boolean,
): Promise<void> {
  controls.kill("SIGTERM")
  await controls.waitForExit(PROCESS_EXIT_WAIT_MS)
  if (isDisposed()) throw new Error("ServerManager is disposed")
  if (controls.isAlive()) {
    console.warn("[Kilo New] ServerManager: ⚠️ Wedged CLI ignored SIGTERM, sending SIGKILL")
    controls.kill("SIGKILL")
    await controls.waitForExit(PROCESS_EXIT_WAIT_MS)
  }
  if (controls.isAlive()) {
    throw new Error("CLI process survived SIGKILL; refusing to start a replacement")
  }
  if (isDisposed()) throw new Error("ServerManager is disposed")
}

export function resolveServerCwd(folders: readonly WorkspaceFolderLike[] | undefined, storage: string): string {
  return folders?.[0]?.uri.fsPath ?? storage
}

export function resolveIndexingEnv(folders: readonly WorkspaceFolderLike[] | undefined): Record<string, string> {
  if (folders && folders.length > 0) return {}
  return { KILO_DISABLE_CODEBASE_INDEXING: "vscode-no-workspace" }
}

export function resolveManagedServerEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return {
    ...env,
    KILO_DISABLE_CHANNEL_DB: "true",
    // VS Code does not consume the backend's file.watcher.updated events.
    KILO_EXPERIMENTAL_DISABLE_FILEWATCHER: "true",
  }
}

export function resolveClaudeMigrationEnv(env: NodeJS.ProcessEnv, enabled: boolean): string {
  return env.KILO_EXPERIMENTAL_CLAUDE_MIGRATION ?? String(enabled)
}

export class ServerManager {
  private instance: ServerInstance | null = null
  private startupPromise: Promise<ServerInstance> | null = null
  // Single-flight CLI restart for wedged database recovery (#16497)
  private restartPromise: Promise<ServerInstance> | null = null
  private disposed = false

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly onExit?: ServerExitListener,
    private readonly env?: () => Promise<Record<string, string>>,
  ) {}

  /**
   * The live CLI process, or null before start and after exit. Its identity is stable while one process serves and
   * changes only when a replacement process starts.
   */
  getInstance(): ServerInstance | null {
    return this.instance
  }

  /**
   * Get or start the server instance
   */
  async getServer(): Promise<ServerInstance> {
    if (this.disposed) throw new Error("ServerManager is disposed")
    console.log("[Kilo New] ServerManager: 🔍 getServer called")
    if (this.instance) {
      console.log("[Kilo New] ServerManager: ♻️ Returning existing instance:", { port: this.instance.port })
      return this.instance
    }

    if (this.startupPromise) {
      console.log("[Kilo New] ServerManager: ⏳ Startup already in progress, waiting...")
      return this.startupPromise
    }

    console.log("[Kilo New] ServerManager: 🚀 Starting new server instance...")
    this.startupPromise = this.startServer()
    try {
      this.instance = await this.startupPromise
      // A dispose during startup must not leave a freshly spawned CLI registered as the active instance.
      if (this.disposed) {
        ServerManager.killProcess(this.instance.process)
        this.instance = null
        throw new Error("ServerManager is disposed")
      }
      console.log("[Kilo New] ServerManager: ✅ Server started successfully:", { port: this.instance.port })
      return this.instance
    } finally {
      this.startupPromise = null
    }
  }

  /**
   * Restart the CLI process (single-flight). Used when deep health probes show
   * the process is alive but its SQLite database is wedged: every database-backed
   * request then hangs forever and only a fresh process recovers IPC controls.
   * Kills the current process group with the same SIGTERM/SIGKILL discipline as
   * dispose(), then starts a replacement through the normal startup path.
   */
  async restart(): Promise<ServerInstance> {
    if (this.restartPromise) return this.restartPromise
    if (this.disposed) throw new Error("ServerManager is disposed")
    this.restartPromise = this.doRestart().finally(() => {
      this.restartPromise = null
    })
    return this.restartPromise
  }

  private async doRestart(): Promise<ServerInstance> {
    const current = this.instance
    if (current) {
      console.warn(`[Kilo New] ServerManager: 🔁 Restarting wedged CLI process, PID: ${current.process.pid}`)
      await terminateProcessForRestart(
        {
          kill: (signal) => ServerManager.killProcess(current.process, signal),
          isAlive: () => isProcessAlive(current.process),
          waitForExit: (timeoutMs) => waitForProcessExit(current.process, timeoutMs),
        },
        () => this.disposed,
      )
      this.instance = null
    }
    return this.getServer()
  }

  private async startServer(): Promise<ServerInstance> {
    const password = crypto.randomBytes(32).toString("hex")
    const cliPath = this.getCliPath()
    console.log("[Kilo New] ServerManager: 📍 CLI path:", cliPath)
    console.log("[Kilo New] ServerManager: 🔐 Generated password (length):", password.length)

    // Verify the CLI binary exists
    if (!fs.existsSync(cliPath)) {
      throw new Error(
        `CLI binary not found at expected path: ${cliPath}. Please ensure the CLI is built and bundled with the extension.`,
      )
    }

    const stat = fs.statSync(cliPath)
    console.log("[Kilo New] ServerManager: 📄 CLI isFile:", stat.isFile())
    console.log("[Kilo New] ServerManager: 📄 CLI mode (octal):", (stat.mode & 0o777).toString(8))

    const extraEnv = await this.env?.()
    const folders = vscode.workspace.workspaceFolders
    const spawnCwd = resolveServerCwd(folders, this.context.globalStorageUri.fsPath)
    ensureServerCwd(spawnCwd)
    const inheritedEnv = { ...process.env, ...extraEnv }
    return new Promise((resolve, reject) => {
      console.log("[Kilo New] ServerManager: 🎬 Spawning CLI process:", cliPath, ["serve", "--port", "0"])
      const cfg = vscode.workspace.getConfiguration("kilo-code.new")
      const claudeCompat = cfg.get<boolean>("claudeCodeCompat", false)
      const claudeMigration = resolveClaudeMigrationEnv(
        inheritedEnv,
        cfg.get<boolean>("experimental.claudeMigration", false),
      )
      const indexingEnv = resolveIndexingEnv(folders)
      const localCli =
        this.context.extensionMode === vscode.ExtensionMode.Development ||
        fs.existsSync(path.join(this.context.extensionPath, "bin", ".cli-version"))
      const bwrapEnv = process.env.KILO_BWRAP_PATH ? {} : resolveLocalBwrapEnv(this.context.extensionPath, localCli)
      // TLS / corporate-proxy support:
      //   - Default NODE_USE_SYSTEM_CA=1 so the bundled Bun CLI trusts the OS
      //     trust store (Windows cert store, macOS keychain, Linux /etc/ssl).
      //     Mirrors VS Code's `http.systemCertificates` default (true).
      //   - Allow users behind MITM proxies to point at a custom CA bundle via
      //     `kilo-code.new.extraCaCerts` (NODE_EXTRA_CA_CERTS).
      //   - Honor VS Code's `http.proxyStrictSSL=false` as an explicit opt-out
      //     from verification, matching what VS Code already does for its own
      //     requests. Users explicitly set that; we don't flip it ourselves.
      // All three are overridable by the user's environment.
      const extraCaCerts = cfg.get<string>("extraCaCerts", "").trim()
      const proxyStrictSSL = vscode.workspace.getConfiguration("http").get<boolean>("proxyStrictSSL", true)
      const serverProcess = spawn(cliPath, ["serve", "--port", "0"], {
        cwd: spawnCwd,
        env: {
          NODE_USE_SYSTEM_CA: "1",
          ...(extraCaCerts && { NODE_EXTRA_CA_CERTS: extraCaCerts }),
          ...(!proxyStrictSSL && { NODE_TLS_REJECT_UNAUTHORIZED: "0" }),
          ...resolveManagedServerEnv(process.env),
          // VS Code's http.proxy / http.noProxy settings are not reflected in
          // process.env, so spawned children bypass the user's configured proxy
          // and fail behind corporate firewalls. Forward them as the standard
          // HTTP_PROXY / HTTPS_PROXY / NO_PROXY env vars that Bun's fetch and
          // most HTTP clients already respect.
          ...buildProxyEnv(),
          // Force mimalloc (the allocator Bun ships with) to return freed pages
          // to the OS immediately instead of retaining them in its arenas.
          // Without this, Bun.spawn's piped stdio accumulates ~2 MB of native
          // RSS per call on Windows, causing the Agent Manager (which polls git
          // once per second per worktree) to reach multi-GB RSS in minutes.
          // See oven-sh/bun#18265 and Jarred's workaround note in #21560.
          MIMALLOC_PURGE_DELAY: "0",
          KILO_SERVER_PASSWORD: password,
          // The CLI watches this PID and exits if the extension host is hard-killed without a
          // chance to run dispose(), so it is never orphaned. See parent-watchdog.ts.
          KILO_PARENT_PID: String(process.pid),
          KILO_CLIENT: "vscode",
          KILO_ENABLE_QUESTION_TOOL: "true",
          KILOCODE_FEATURE: "vscode-extension",
          ...indexingEnv,
          ...organizationEnv(this.context.workspaceState.get(WORKSPACE_ORGANIZATION_KEY)),
          KILO_APP_NAME: "kilo-code",
          KILO_EDITOR_NAME: vscode.env.appName,
          KILO_PLATFORM: "vscode",
          KILO_MACHINE_ID: vscode.env.machineId,
          KILO_APP_VERSION: this.context.extension.packageJSON.version,
          KILO_VSCODE_VERSION: vscode.version,
          KILOCODE_VERSION: this.context.extension.packageJSON.version,
          KILOCODE_EDITOR_NAME: `${vscode.env.appName} ${vscode.version}`,
          ...(!claudeCompat && { KILO_DISABLE_CLAUDE_CODE: "true" }),
          ...resolveTreeSitterEnv(this.context.extensionPath),
          ...bwrapEnv,
          ...extraEnv,
          KILO_CLI_TOKEN_ISSUER: undefined,
          KILO_TELEMETRY_HOST_DISABLED: vscode.env.isTelemetryEnabled ? "0" : "1",
          KILO_EXPERIMENTAL_CLAUDE_MIGRATION: claudeMigration,
        },
        stdio: ["ignore", "pipe", "pipe"],
        detached: true,
      })
      console.log("[Kilo New] ServerManager: 📦 Process spawned with PID:", serverProcess.pid)

      let resolved = false
      let output = ""
      const stderrLines: string[] = []

      serverProcess.stdout?.on("data", (data: Buffer) => {
        const chunk = data.toString()
        console.log("[Kilo New] ServerManager: 📥 CLI Server stdout:", chunk)

        const state = scanServerPort(output, chunk, STARTUP_OUTPUT_LIMIT)
        output = state.output
        const port = state.port
        if (port !== null && !resolved) {
          resolved = true
          console.log("[Kilo New] ServerManager: 🎯 Port detected:", port)
          resolve({ port, password, process: serverProcess })
        }
      })

      serverProcess.stderr?.on("data", (data: Buffer) => {
        const errorOutput = data.toString()
        console.error("[Kilo New] ServerManager: ⚠️ CLI Server stderr:", errorOutput)
        stderrLines.push(errorOutput)
      })

      serverProcess.on("error", (err: NodeJS.ErrnoException) => {
        console.error("[Kilo New] ServerManager: ❌ Process error:", err)
        if (!resolved) {
          const spawnErr = err as NodeJS.ErrnoException & { spawnargs?: string[] }
          const code = err.code || err.name || "UNKNOWN"
          const header = t("server.spawnFailed", { code })
          const lines = [
            `Error: ${err.message}`,
            ...(err.code ? [`Code: ${err.code}`] : []),
            ...(err.errno !== undefined ? [`Errno: ${err.errno}`] : []),
            ...(err.syscall ? [`Syscall: ${err.syscall}`] : []),
            ...(err.path ? [`Path: ${err.path}`] : []),
            ...(Array.isArray(spawnErr.spawnargs) ? [`Spawn args: ${JSON.stringify(spawnErr.spawnargs)}`] : []),
          ]
          const { userMessage, userDetails } = toErrorMessage(header, [...lines, ...stderrLines], cliPath)
          reject(new ServerStartupError(userMessage, userDetails))
        }
      })

      serverProcess.on("exit", (code, signal) => {
        console.warn("[Kilo New] ServerManager: 🛑 Process exited:", { code, signal })
        if (this.instance?.process === serverProcess) {
          this.instance = null
          this.onExit?.(code, signal)
        }
        if (!resolved) {
          if (code === MOVED_EXIT_CODE) {
            // `exit` can fire before stderr drains; `close` follows once it has, so the CLI's
            // full message (restore address, backup folder) reaches the details.
            serverProcess.once("close", () => {
              const moved = movedError(code, stderrLines, cliPath)
              if (!moved) return
              reject(new ServerStartupError(moved.userMessage, moved.userDetails))
              notifyMoved()
            })
            return
          }
          const msg = signal
            ? t("server.processSignaled", { signal })
            : t("server.processExited", { code: code ?? "unknown" })
          const { userMessage, userDetails } = toErrorMessage(msg, stderrLines, cliPath)
          reject(new ServerStartupError(userMessage, userDetails))
        }
      })

      setTimeout(() => {
        if (!resolved) {
          console.error(`[Kilo New] ServerManager: ⏰ Server startup timeout (${STARTUP_TIMEOUT_SECONDS}s)`)
          ServerManager.killProcess(serverProcess)
          const { userMessage, userDetails } = toErrorMessage(
            t("server.startupTimeout", { seconds: STARTUP_TIMEOUT_SECONDS }),
            stderrLines,
            cliPath,
          )
          reject(new ServerStartupError(userMessage, userDetails))
        }
      }, STARTUP_TIMEOUT_SECONDS * 1000)
    })
  }

  private getCliPath(): string {
    // Always use the bundled binary from the extension directory
    const binName = process.platform === "win32" ? "kilo.exe" : "kilo"
    const cliPath = path.join(this.context.extensionPath, "bin", binName)
    console.log("[Kilo New] ServerManager: 📦 Using CLI path:", cliPath)
    return cliPath
  }

  /**
   * Kill a process and its entire process group.
   * On Unix, we send the signal to -pid (negative) to reach the whole group.
   * On Windows, process.kill() on the child handle is sufficient.
   */
  private static killProcess(proc: ChildProcess, signal: NodeJS.Signals = "SIGTERM"): void {
    if (proc.pid === undefined) {
      return
    }
    try {
      if (process.platform !== "win32") {
        // Negative PID targets the entire process group
        process.kill(-proc.pid, signal)
      } else {
        proc.kill(signal)
      }
    } catch {
      // Process already gone — ignore
    }
  }

  dispose(): void {
    if (!this.instance) {
      this.disposed = true // block restarts after extension deactivation (#16497)
      return
    }
    const proc = this.instance.process
    this.instance = null
    this.disposed = true

    console.log("[Kilo New] ServerManager: 🔴 Disposing — sending SIGTERM to process group, PID:", proc.pid)
    ServerManager.killProcess(proc, "SIGTERM")

    // SIGKILL fallback after 5s. Ensures the process tree dies even if SIGTERM is ignored
    // or Instance.disposeAll() hangs past the serve.ts shutdown timeout.
    const timer = setTimeout(() => {
      if (proc.exitCode === null) {
        console.warn("[Kilo New] ServerManager: ⚠️ Process did not exit after SIGTERM, sending SIGKILL")
        ServerManager.killProcess(proc, "SIGKILL")
      }
    }, PROCESS_EXIT_WAIT_MS)
    // unref so this timer doesn't prevent the extension host from exiting
    timer.unref()
    proc.on("exit", () => clearTimeout(timer))
  }
}

export class ServerStartupError extends Error {
  readonly userMessage: string
  readonly userDetails: string
  constructor(userMessage: string, userDetails: string) {
    super(userDetails)
    this.name = "ServerStartupError"
    this.userMessage = userMessage
    this.userDetails = userDetails
  }
}

function stripAnsi(str: string): string {
  return str.replace(/\x1b\[[0-9;]*m/g, "")
}

/**
 * Resolve once the process exits, or after `timeoutMs` if it keeps running.
 * The caller is responsible for escalating (e.g. SIGKILL) on timeout.
 *
 * The timer is unref'd so it never keeps the extension host alive on its own. This cannot strand
 * the promise: this branch only runs while `proc` is still alive, and a live ChildProcess is itself
 * an active libuv handle that keeps the event loop running until the exit event or the timeout.
 */
function waitForProcessExit(proc: ChildProcess, timeoutMs: number): Promise<void> {
  if (!isProcessAlive(proc)) return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      proc.off("exit", onExit)
      resolve()
    }, timeoutMs)
    timer.unref?.()
    const onExit = () => {
      clearTimeout(timer)
      resolve()
    }
    proc.once("exit", onExit)
  })
}

/** A process is alive until Node records either an exit code or a terminating signal. */
function isProcessAlive(proc: ChildProcess): boolean {
  return proc.exitCode === null && proc.signalCode === null
}

/**
 * Translate VS Code's `http.proxy` / `http.noProxy` / `http.proxySupport`
 * settings into the standard proxy env vars, so the spawned CLI honors the
 * user's proxy configuration. Returns an empty object when no override is
 * needed, so callers can spread unconditionally.
 *
 * `http.proxySupport: "off"` is VS Code's opt-in way to disable proxy support
 * entirely; when set, we explicitly clear the env vars so ambient shell
 * HTTP_PROXY/http_proxy doesn't leak into the spawned child.
 */
export function buildProxyEnv(): Record<string, string> {
  const httpConfig = vscode.workspace.getConfiguration("http")
  const proxyInfo = httpConfig.inspect<string>("proxy")
  const noProxyInfo = httpConfig.inspect<string[]>("noProxy")
  const proxySupport = httpConfig.get<string>("proxySupport")

  if (proxySupport === "off") {
    return { HTTP_PROXY: "", HTTPS_PROXY: "", NO_PROXY: "", http_proxy: "", https_proxy: "", no_proxy: "" }
  }

  const proxy = httpConfig.get<string>("proxy")
  const noProxy = httpConfig.get<string[]>("noProxy")
  const proxySet =
    proxyInfo !== undefined &&
    [
      proxyInfo.globalValue,
      proxyInfo.workspaceValue,
      proxyInfo.workspaceFolderValue,
      proxyInfo.globalLanguageValue,
      proxyInfo.workspaceLanguageValue,
      proxyInfo.workspaceFolderLanguageValue,
    ].some((value) => value !== undefined)
  const noProxySet =
    noProxyInfo !== undefined &&
    [
      noProxyInfo.globalValue,
      noProxyInfo.workspaceValue,
      noProxyInfo.workspaceFolderValue,
      noProxyInfo.globalLanguageValue,
      noProxyInfo.workspaceLanguageValue,
      noProxyInfo.workspaceFolderLanguageValue,
    ].some((value) => value !== undefined)
  const env: Record<string, string> = {}
  if (proxy && proxy.trim() !== "") {
    env.HTTP_PROXY = proxy
    env.HTTPS_PROXY = proxy
    env.http_proxy = proxy
    env.https_proxy = proxy
  }
  if (proxySet && proxy !== undefined && proxy.trim() === "") {
    env.HTTP_PROXY = ""
    env.HTTPS_PROXY = ""
    env.http_proxy = ""
    env.https_proxy = ""
  }
  if (Array.isArray(noProxy) && noProxy.length > 0) {
    env.NO_PROXY = noProxy.join(",")
    env.no_proxy = noProxy.join(",")
  }
  if (noProxySet && Array.isArray(noProxy) && noProxy.length === 0) {
    env.NO_PROXY = ""
    env.no_proxy = ""
  }
  return env
}

// The bundled CLI exits with this code when Kilo v2 has taken over this machine
// (`<XDG data home>/kilo/v2-install.json` exists). Owned by packages/opencode/src/kilocode/cli/moved.ts.
const MOVED_EXIT_CODE = 78
const RESTORE_URL = "https://kilo.ai/docs/getting-started/restore-v1"

/**
 * The startup error for a CLI that stopped because the machine moved to Kilo v2, or undefined for any other exit.
 * The CLI's own stderr (restore address and backup folder) stays in the details.
 */
export function movedError(code: number | null, stderr: string[], cliPath?: string) {
  if (code !== MOVED_EXIT_CODE) return
  const msg = t("server.movedToV2")
  const lines = stderr.some((line) => line.includes(RESTORE_URL)) ? stderr : [...stderr, RESTORE_URL]
  const result = toErrorMessage(msg, lines, cliPath)
  return { userMessage: msg, userDetails: result.userDetails }
}

function notifyMoved() {
  const open = t("server.movedToV2.restore")
  void vscode.window.showErrorMessage(t("server.movedToV2"), open).then((choice) => {
    if (choice !== open) return
    void vscode.env.openExternal(vscode.Uri.parse(RESTORE_URL))
  })
}

export function toErrorMessage(
  error: string,
  stderrLines: string[],
  cliPath?: string,
): {
  userMessage: string
  userDetails: string
  error: string
} {
  let lines = stderrLines.flatMap((line) => line.split("\n"))

  const errorLine = lines.map(stripAnsi).find((line) => /Error:\s+/.test(line))
  const userMessage = errorLine
    ? errorLine.match(/Error:\s+(.+)/)![1].trim()
    : stripAnsi([...lines].reverse().find((line) => line.trim() !== "") ?? error).trim()

  lines = [error, ...lines]
  if (cliPath && cliPath.trim() !== "") {
    lines = [`CLI path: ${cliPath}`, ...lines]
  }

  const detailsText = lines.map(stripAnsi).join("\n").trim()

  return {
    userMessage,
    userDetails: detailsText,
    error,
  }
}
