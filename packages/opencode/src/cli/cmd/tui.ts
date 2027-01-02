import { cmd } from "@/cli/cmd/cmd"
import { type rpc } from "../tui/worker"
import path from "path"
import { text as streamText } from "node:stream/consumers"
import { fileURLToPath } from "url"
import { UI } from "@/cli/ui"
import { errorMessage } from "@opencode-ai/tui/util/error"
import { withTimeout } from "@/util/timeout"
import { withNetworkOptions, resolveNetworkOptionsNoConfig, hasArg } from "@/cli/network"
import { Filesystem } from "@/util/filesystem"
import type { GlobalEvent } from "@kilocode/sdk/v2"
import type { EventSource } from "@opencode-ai/tui/context/sdk"
import { writeHeapSnapshot } from "v8"
import type { StartInput } from "@/kilocode/cli/cmd/tui/thread" // kilocode_change - runtime imports deferred into handlers
import { win32InstallCtrlCGuard } from "@opencode-ai/tui/terminal-win32"
import { validate as validateSession } from "@/kilocode/cli/cmd/tui" // kilocode_change
// kilocode_change start - correlate the TUI worker with its parent process
import {
  KILO_PROCESS_ROLE,
  KILO_RUN_ID,
  ensureRunID,
  sanitizedProcessEnv,
} from "@opencode-ai/core/util/opencode-process"
// kilocode_change end
import type { RemoteExitBridgeClient } from "@/kilocode/cli/cmd/tui/remote-exit-bridge" // kilocode_change - runtime import deferred
import type { Exit } from "@opencode-ai/tui/context/exit" // kilocode_change
import { KiloRpc } from "@/kilocode/util/rpc" // kilocode_change - gates requests on worker readiness
import { ConfigContentFile, type Loaded } from "@/config/content-file" // kilocode_change
import { directFetch, loopbackCapableBind, loopbackUrl } from "@/kilocode/cli/cmd/tui/local-transport" // kilocode_change - loopback authority and proxy-free transport

declare global {
  const KILO_WORKER_PATH: string
}

type RpcClient = ReturnType<typeof KiloRpc.client<typeof rpc>> // kilocode_change

// kilocode_change start - bridge remote exit only for the embedded worker transport
export function embeddedRemoteExitClient<T>(external: boolean, client: T | undefined): T | undefined {
  return external ? undefined : client
}

export async function runEmbeddedRemoteExitBridge(input: {
  client: RemoteExitBridgeClient
  exit: Exit
  done: Promise<unknown>
  timeoutMs?: number
}) {
  const { createParentRemoteExitBridge } = await import("@/kilocode/cli/cmd/tui/remote-exit-bridge")
  const timeoutMs = input.timeoutMs ?? 5_000
  const bridge = createParentRemoteExitBridge(input.client, input.exit)
  let ready = false
  try {
    try {
      await withTimeout(bridge.ready(), timeoutMs, "remote exit startup timed out")
      ready = true
    } catch {
      await bridge.dispose(timeoutMs).catch(() => {})
    }
    await input.done
  } finally {
    if (ready) await bridge.dispose(timeoutMs).catch(() => {})
  }
}
// kilocode_change end

// kilocode_change start - share the extracted TUI runner between daemon and worker paths
async function start(input: StartInput, remoteExitClient?: RpcClient) {
  const { Effect } = await import("effect")
  const { run } = await import("../tui/layer")
  const { createLegacyTuiPluginHost } = await import("@/plugin/tui/runtime")
  const pluginHost = createLegacyTuiPluginHost()
  if (!remoteExitClient) {
    await Effect.runPromise(run({ ...input, pluginHost }))
    return
  }

  const ready = Promise.withResolvers<Exit>()
  const done = Effect.runPromise(run({ ...input, pluginHost, onExit: ready.resolve }))
  const exit = await Promise.race([ready.promise, done.then(() => undefined)])
  if (!exit) return
  await runEmbeddedRemoteExitBridge({ client: remoteExitClient, exit, done })
}
// kilocode_change end

function createWorkerFetch(client: RpcClient): typeof fetch {
  const fn = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init)
    const body = request.body ? await request.text() : undefined
    const result = await client.call("fetch", {
      url: request.url,
      method: request.method,
      headers: Object.fromEntries(request.headers.entries()),
      body,
    })
    return new Response(result.body, {
      status: result.status,
      headers: result.headers,
    })
  }
  return fn as typeof fetch
}

function createEventSource(client: RpcClient): EventSource {
  return {
    subscribe: async (handler) => {
      return client.on<GlobalEvent>("global.event", (e) => {
        handler(e)
      })
    },
  }
}

async function target() {
  if (typeof KILO_WORKER_PATH !== "undefined") return KILO_WORKER_PATH
  const dist = new URL("./cli/tui/worker.js", import.meta.url)
  if (await Filesystem.exists(fileURLToPath(dist))) return dist
  return new URL("../tui/worker.ts", import.meta.url)
}

async function input(value?: string) {
  const piped = process.stdin.isTTY ? undefined : await streamText(process.stdin)
  if (!value) return piped
  if (!piped) return value
  return piped + "\n" + value
}

export function resolveThreadDirectory(project?: string, envPWD = process.env.PWD, cwd = process.cwd()) {
  // kilocode_change start - ignore stale PWD from wrappers such as `bun --cwd`, except kilo-dev's caller cwd
  const dev = process.env.KILO_DEV_CWD
  const real = Filesystem.resolve(cwd)
  const root = dev
    ? Filesystem.resolve(dev)
    : envPWD && Filesystem.resolve(envPWD) === real
      ? Filesystem.resolve(envPWD)
      : real
  // kilocode_change end
  if (project) return Filesystem.resolve(path.isAbsolute(project) ? project : path.join(root, project))
  return dev ? root : real // kilocode_change
}

export const TuiThreadCommand = cmd({
  command: "$0 [project]",
  describe: "start kilo tui", // kilocode_change
  builder: (yargs) =>
    withNetworkOptions(yargs)
      .positional("project", {
        type: "string",
        describe: "path to start kilo in", // kilocode_change
      })
      .option("model", {
        type: "string",
        alias: ["m"],
        describe: "model to use in the format of provider/model",
      })
      .option("continue", {
        alias: ["c"],
        describe: "continue the last session",
        type: "boolean",
      })
      .option("session", {
        alias: ["s"],
        type: "string",
        describe: "session id to continue",
      })
      .option("fork", {
        type: "boolean",
        describe: "fork the session when continuing (use with --continue or --session)",
      })
      .option("cloud-fork", {
        type: "boolean",
        describe: "fetch session from cloud and continue locally (use with --session)",
      })
      // kilocode_change start - create/reuse a git worktree before starting
      .option("worktree", {
        type: "string",
        describe: "create (or reuse) a git worktree with this name and start kilo there",
      })
      // kilocode_change end
      .option("prompt", {
        type: "string",
        describe: "prompt to use",
      })
      .option("agent", {
        type: "string",
        describe: "agent to use",
      })
      .option("auto", {
        type: "boolean",
        describe: "auto-approve permissions that are not explicitly denied (dangerous!)",
        default: false,
      })
      .option("yolo", {
        type: "boolean",
        hidden: true,
        default: false,
      })
      .option("dangerously-skip-permissions", {
        type: "boolean",
        hidden: true,
        default: false,
      })
      .option("mini", {
        type: "boolean",
        describe: "start the minimal interactive interface",
        default: false,
      })
      .option("replay", {
        type: "boolean",
        hidden: true,
      })
      .option("no-replay", {
        type: "boolean",
        describe: "disable mini session history replay on resume and after resize",
      })
      .option("replay-limit", {
        type: "number",
        describe: "cap visible mini replay to the newest N messages",
      })
      .option("demo", {
        type: "boolean",
        hidden: true,
      }),
  handler: async (args) => {
    if (args.replay === true) {
      UI.error("--replay is not supported; replay is enabled by default")
      process.exitCode = 1
      return
    }
    const noReplay = args.replay === false || args.noReplay === true

    if (args.mini) {
      const network = ["--port", "--hostname", "--mdns", "--no-mdns", "--mdns-domain", "--cors"].find((option) =>
        process.argv.some((arg) => arg === option || arg.startsWith(option + "=")),
      )
      if (network) {
        UI.error(`${network} cannot be used with --mini`)
        process.exitCode = 1
        return
      }

      const { runMini } = await import("./run")
      await runMini({
        directory: resolveThreadDirectory(args.project),
        continue: args.continue,
        session: args.session,
        fork: args.fork,
        model: args.model,
        agent: args.agent,
        prompt: args.prompt,
        replay: noReplay ? false : undefined,
        replayLimit: args.replayLimit,
        demo: args.demo,
      })
      return
    }

    const unsupported = [
      ["--no-replay", noReplay],
      ["--replay-limit", args.replayLimit !== undefined],
      ["--demo", args.demo !== undefined],
    ].find((entry) => entry[1])?.[0]
    if (unsupported) {
      UI.error(`${unsupported} requires --mini`)
      process.exitCode = 1
      return
    }

    // kilocode_change start - lazy Kilo implementations so other CLI commands
    // don't pay their module cost at startup
    const { importCloudSession, localSessionID, validateCloudFork, reportCloudImportError } = await import("@/kilocode/cloud-session")
    const { KiloTuiThreadDaemon } = await import("@/kilocode/cli/cmd/tui/thread")
    const { preload } = await import("@/kilocode/cli/cmd/tui")
    const { resolveTuiDirectory } = await import("@/kilocode/cli/cmd/tui-worktree")
    // kilocode_change end
    const unguard = win32InstallCtrlCGuard()
    const shutdown = {
      pending: undefined as Promise<void> | undefined,
      exiting: false,
    }
    try {
      // kilocode_change
      if (args.fork && !args.continue && !args.session) {
        UI.error("--fork requires --continue or --session")
        process.exitCode = 1
        return
      }
      // kilocode_change start
      const cloudForkError = validateCloudFork(args)
      if (cloudForkError) {
        UI.error(cloudForkError)
        process.exitCode = 1
        return
      }
      // kilocode_change end

      // kilocode_change start - validate the bind before creating a worktree or spawning the worker
      const network = resolveNetworkOptionsNoConfig(args)
      const external = hasArg("--port") || hasArg("--hostname") || network.mdns === true
      const managedAccount = !external
      const unsupportedBind = external && !loopbackCapableBind(network.hostname)
      const rejectUnsupportedBind = () => {
        UI.error(
          `Managed Kilo sign-in cannot cancel or confirm on ${network.hostname}. Use --hostname 127.0.0.1 or 0.0.0.0; \`kilo account login\` signs in without the TUI.`,
        )
        process.exitCode = 1
      }
      // Resolve daemon attachment once: a daemon renders the server's account state, so --hostname is
      // irrelevant to it. Without a daemon, refuse a bind that cannot host managed sign-in before a
      // worktree is created, and never probe again after one exists.
      const attachment = await KiloTuiThreadDaemon.resolve()
      if (unsupportedBind && attachment.daemon === undefined) {
        rejectUnsupportedBind()
        return
      }
      // kilocode_change end

      // Resolve relative --project paths from PWD, then use the real cwd after
      // chdir so the thread and worker share the same directory key.
      // kilocode_change start - `--worktree <name>` creates/reuses a worktree; resuming
      // an explicit `--session <id>` tries to restart in that session's worktree
      const next = await resolveTuiDirectory(args, resolveThreadDirectory(args.project)).catch((error) => {
        UI.error(errorMessage(error))
        process.exitCode = 1
      })
      if (!next) return
      // kilocode_change end
      const file = await target()
      // kilocode_change start
      const preloads = preload(typeof KILO_WORKER_PATH !== "undefined", () =>
        import.meta.resolve("@opentui/solid/preload"),
      )
      // kilocode_change end
      try {
        process.chdir(next)
      } catch {
        UI.error("Failed to change directory to " + next)
        return
      }
      const cwd = Filesystem.resolve(process.cwd())
      // kilocode_change start - default TUI sessions attach to the daemon unless explicitly disabled;
      // the resolved attachment is reused so no second probe can race the worktree setup
      if (await KiloTuiThreadDaemon.attach({ args, cwd, input: () => input(args.prompt), start }, attachment)) return
      // kilocode_change end
      // kilocode_change start - consume file-backed config before the worker starts so the worker can seed it
      let configSeed: Loaded | null = null
      try {
        configSeed = ConfigContentFile.consume()
      } catch (error) {
        UI.error(errorMessage(error))
        process.exitCode = 1
        return
      }
      // kilocode_change end
      const auth = KiloTuiThreadDaemon.workerAuth(managedAccount) // kilocode_change - protect TUI-owned HTTP routes from unauthenticated local callers
      // kilocode_change start - propagate stable run metadata and an explicit worker role
      const env = sanitizedProcessEnv({
        [KILO_PROCESS_ROLE]: "worker",
        [KILO_RUN_ID]: ensureRunID(),
        ...auth.env,
        KILO_BACKGROUND_PROCESS_PORTS: "true",
      })
      // kilocode_change end
      const worker = new Worker(file, {
        preload: preloads, // kilocode_change
        env, // kilocode_change
      })
      worker.onerror = (e) => {
        console.error("TUI worker error", e.error ?? e.message)
      }
      const client = KiloRpc.client<typeof rpc>(worker) // kilocode_change - queues until the worker is ready
      // kilocode_change start - seed the worker with the config consumed on the main thread
      const seeded = configSeed ? client.call("seedConfigContent", configSeed) : undefined
      // kilocode_change end
      const reload = () => {
        client.call("reload", undefined).catch((err) => console.error("TUI worker reload failed", err))
      }
      process.on("SIGUSR2", reload)

      let stopped = false
      const stop = async () => {
        if (stopped) return
        stopped = true
        process.off("SIGUSR2", reload)
        await withTimeout(client.call("shutdown", undefined), 5000).catch((err) =>
          console.error("TUI worker shutdown failed", err),
        )
        worker.terminate()
      }
      // kilocode_change start - graceful shutdown on external signals
      // The worker's postMessage for the RPC result may never be delivered
      // after shutdown because the worker's event loop drains. Send the
      // shutdown request without awaiting the response, wait for the worker
      // to exit naturally or force-terminate after a timeout.
      // Guard against multiple invocations (SIGHUP + SIGTERM + onExit).
      const shutdownAndExit = (input: { reason: string; code: number; signal?: NodeJS.Signals }) => {
        if (shutdown.exiting) return
        shutdown.exiting = true
        console.info("Shutting down TUI thread", {
          reason: input.reason,
          signal: input.signal,
          code: input.code,
          pid: process.pid,
          ppid: process.ppid,
        })
        stop()
          .catch((err) => {
            console.error("Failed to terminate TUI worker during shutdown", {
              reason: input.reason,
              signal: input.signal,
              error: err,
            })
          })
          .finally(() => {
            unguard?.()
            process.exit(input.code)
          })
      }
      process.once("SIGHUP", () => shutdownAndExit({ reason: "signal", signal: "SIGHUP", code: 129 }))
      process.once("SIGTERM", () => shutdownAndExit({ reason: "signal", signal: "SIGTERM", code: 143 }))
      // kilocode_change - external kill -INT takes the same graceful path as SIGHUP/SIGTERM.
      // Interactive Ctrl-C in the TUI is a raw-mode keypress, not a signal.
      process.once("SIGINT", () => shutdownAndExit({ reason: "signal", signal: "SIGINT", code: 130 }))
      // In some terminal/tab-close paths the parent shell is terminated without
      // forwarding a signal to this process, leaving the TUI orphaned. Detect
      // parent PID re-parenting and exit explicitly.
      const parent = process.ppid
      const orphanWatch = setInterval(() => {
        const orphaned = (() => {
          if (process.ppid !== parent) return true
          if (parent === 1) return false
          try {
            process.kill(parent, 0)
            return false
          } catch (err) {
            const code = (err as NodeJS.ErrnoException).code
            if (code !== "ESRCH") {
              console.debug("TUI parent liveness check failed", {
                parent,
                code,
                error: err,
              })
              return false
            }
            console.debug("TUI detected dead parent process", {
              parent,
              error: err,
            })
            return true
          }
        })()
        if (!orphaned) return
        shutdownAndExit({ reason: "parent-exit", code: 0 })
      }, 1000)
      orphanWatch.unref()
      // kilocode_change end

      // kilocode_change start - a worker that never answers used to leave the TUI on a blank
      // screen forever. The client queues requests until it is ready, so surface the failure
      // here and exit through the normal shutdown path instead of hanging.
      if (!(await client.ready)) {
        UI.error(`TUI worker did not start within ${client.timeout / 1000}s`)
        shutdownAndExit({ reason: "worker-timeout", code: 1 })
        return
      }
      // kilocode_change end

      try {
        // kilocode_change start - wait for the worker config seed before any worker config load
        if (seeded) {
          try {
            await seeded
          } catch (error) {
            UI.error(errorMessage(error))
            process.exitCode = 1
            return
          }
        }
        // kilocode_change end
        // kilocode_change start - listener startup belongs to the same teardown as the TUI
        const prompt = await input(args.prompt)
        const { TuiConfig } = await import("@/config/tui")
        const config = await TuiConfig.get()

        let listener: { url: string } | undefined
        if (external) {
          listener = await client.call("server", network)
        } else {
          try {
            listener = await client.call("managedAccountServer", undefined)
          } catch (error) {
            // A listener that never bound must leave the user with a retry, not a dead TUI. Set the
            // exit code and return: the finally below awaits the worker teardown once, then the
            // normal process exit honors this code.
            UI.error("Kilo sign-in could not start its local listener. Retry the command.")
            console.error("Kilo managed listener failed to start", error)
            process.exitCode = 1
            return
          }
        }
        const transport = {
          // A wildcard bind's authority fails the account peer check; the local SDK talks to loopback.
          url: listener ? loopbackUrl(listener.url) : "http://kilo.internal",
          // The private listener carries the worker's Basic credentials, so it never uses a proxy.
          fetch: listener ? directFetch : createWorkerFetch(client),
          headers: auth.headers,
          events: !listener || managedAccount ? createEventSource(client) : undefined,
        }

        // --cloud-fork's session id is only local after the import below.
        setTimeout(() => {
          client.call("checkUpgrade", { directory: cwd }).catch((err) => console.error("Upgrade check failed", err))
        }, 1000).unref?.()
        // kilocode_change end
        // kilocode_change start - import cloud session before TUI renders
        if (args.cloudFork && args.session) {
          UI.println("Importing session from cloud...")
          const { createKiloClient } = await import("@kilocode/sdk/v2")
          const sdk = createKiloClient({
            baseUrl: transport.url,
            fetch: transport.fetch,
            headers: transport.headers, // kilocode_change
            directory: cwd,
          })
          try {
            const id = await importCloudSession(sdk, args.session)
            args.session = id
            args.cloudFork = false
          } catch (err) {
            reportCloudImportError(err)
            shutdownAndExit({ reason: "cloud-fork-failed", code: 1 })
            return
          }
        }
        // kilocode_change end

        try {
          await validateSession({
            url: transport.url, // kilocode_change
            sessionID: localSessionID(args), // kilocode_change
            directory: cwd,
            fetch: transport.fetch,
            headers: transport.headers, // kilocode_change
          })
        } catch (error) {
          UI.error(errorMessage(error))
          process.exitCode = 1
          return
        }

        // kilocode_change start
        await start(
          {
            // kilocode_change - shared lazy loader also supports daemon attach
            url: transport.url,
            async onSnapshot() {
              const tui = writeHeapSnapshot("tui.heapsnapshot")
              const server = await client.call("snapshot", undefined)
              return [tui, server]
            },
            config,
            directory: cwd,
            fetch: transport.fetch,
            headers: transport.headers,
            events: transport.events,
            args: {
              continue: args.continue,
              sessionID: args.session,
              agent: args.agent,
              model: args.model,
              prompt,
              fork: args.fork,
              auto: args.auto || args.yolo || args["dangerously-skip-permissions"],
            },
          },
          embeddedRemoteExitClient(external, client),
        )
        // kilocode_change end
      } finally {
        await stop()
      }
    } finally {
      try {
        unguard?.()
      } catch (err) {
        console.error("Failed to remove Windows Ctrl+C guard", err)
      }
    }
    if (shutdown.exiting) return
    process.exit(0)
  },
})
