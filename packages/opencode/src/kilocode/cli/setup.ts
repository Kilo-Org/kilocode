import type { Argv } from "yargs"
import * as Log from "@opencode-ai/core/util/log"
import { InstallationBuildKind, InstallationVersion } from "@opencode-ai/core/installation/version"
import { KiloShutdown } from "@/kilocode/cli/shutdown"
import { KiloMoved } from "@/kilocode/cli/moved"
import { createHelpCommand } from "@/kilocode/help-command"
import { completion, hasLazyCommandSelection } from "@/kilocode/cli/lazy-commands"
import {
  AutoCommand,
  CloudCommand,
  ConfigCLICommand,
  DaemonCommand,
  DevAliasCommand,
  DevSetupCommand,
  KiloAccountCommand,
  KiloConsoleCommand,
  ProfileCommand,
  PtySmokeCommand,
  RemoteCommand,
  RollCallCommand,
  WorktreeCommand,
} from "@/kilocode/cli/lazy-kilo-commands"

const log = Log.create({ service: "kilocode.cli" })

// All Kilo-specific CLI customization lives here so the shared upstream entrypoint
// (src/index.ts) only needs a handful of thin call-sites behind kilocode_change markers.
// This keeps index.ts close to upstream and reduces merge conflicts on every sync.
//
// Startup cost note: this module is imported eagerly from src/index.ts, so its static
// import graph must stay light. Heavy dependencies (telemetry, gateway auth migration,
// AppRuntime, config, auth, session-export, JSON migration) are dynamically imported
// inside the function that needs them, following the deferral pattern upstream applied
// in opencode#30453. The registered command modules must follow the same rule: a light
// top level, with implementation imports inside their handlers.
export namespace KiloCli {
  let info = false
  let narrow = false

  export function workerTui(opts: { [key: string]: unknown }) {
    return !hasLazyCommandSelection() && opts.mini !== true && !opts.worktree
  }

  // Register only the Kilo-specific commands. Upstream commands stay in index.ts's chain so
  // upstream merges that add or remove commands keep working without touching this file.
  export function register<T>(cli: Argv<T>): Argv<T> {
    cli
      .command(KiloAccountCommand)
      .command(KiloConsoleCommand)
      .command(CloudCommand)
      .command(RollCallCommand)
      .command(ProfileCommand)
      .command(AutoCommand)
      .command(RemoteCommand)
      .command(DaemonCommand)
      .command(ConfigCLICommand)
      .command(WorktreeCommand)
    if (process.env.KILO_PTY_SMOKE === "1") cli.command(PtySmokeCommand)
    if (InstallationBuildKind !== "release") cli.command(DevSetupCommand).command(DevAliasCommand)
    // Safe self-reference: `cli` is a typed parameter and yargs `.command()` returns the same
    // instance, so the help command can resolve the fully-built root at handler time. This also
    // sidesteps the self-referential type error the old inline registration hit in index.ts.
    cli.command(createHelpCommand(() => cli))
    return cli
  }

  // Exits with KiloMoved.CODE once Kilo v2 has taken over this machine. bootstrap() calls it
  // for every yargs command; index.ts calls it for `kilo account`, which returns before yargs.
  export function moved() {
    KiloMoved.check()
  }

  export async function runner() {
    if (!process.argv.includes("__background-process-runner")) return false
    return (await import("@/kilocode/background-process/runner")).BackgroundProcessRunner.maybe()
  }

  // Runs from the upstream `.middleware`, before any command handler. Env tagging is additive so
  // it never has to modify upstream's own env assignments.
  export async function bootstrap(opts: { [key: string]: unknown }): Promise<void> {
    // Completion runs on every Tab press and only lists commands/options, so
    // it takes the same fast path as help/version instead of opening the
    // database, loading config and starting telemetry (#17034).
    info = opts.help === true || opts.version === true || completion()
    if (info) return
    // Before anything that writes Kilo files: once Kilo v2 has taken over this machine,
    // the v1 CLI must not open kilo.db or migrate legacy storage. `kilo help` only prints, so
    // after a move it skips the rest of bootstrap like --help instead of stopping.
    if (Array.isArray(opts._) && opts._[0] === "help" && KiloMoved.detect()) {
      info = true
      return
    }
    moved()
    narrow = workerTui(opts)

    const { KiloLog } = await import("@/kilocode/log")
    await KiloLog.init()

    const gateway = await import("@kilocode/kilo-gateway")
    if (!process.env[gateway.ENV_FEATURE])
      process.env[gateway.ENV_FEATURE] = process.argv.includes("serve") ? "unknown" : "cli"
    if (!process.env[gateway.ENV_VERSION]) process.env[gateway.ENV_VERSION] = InstallationVersion
    process.env.KILO = "1"

    // Must run before AppRuntime initializes the SQLite database, or the marker
    // exists before legacy JSON can be imported.
    const { JsonMigration } = await import("@/kilocode/storage/json-migration")
    await JsonMigration.bootstrap()

    const runtime = narrow ? await import("@/kilocode/cli/bootstrap-runtime") : undefined
    const app = narrow ? undefined : await import("@/effect/app-runtime")
    const cfg = runtime
      ? await runtime.KiloCliBootstrapRuntime.getGlobal()
      : await app!.AppRuntime.runPromise((await import("@/config/config")).Config.Service.use((c) => c.getGlobal()))

    const { Global } = await import("@opencode-ai/core/global")
    const { Telemetry } = await import("@kilocode/kilo-telemetry")
    await Telemetry.init({
      dataPath: Global.Path.data,
      version: InstallationVersion,
      enabled: cfg.experimental?.openTelemetry !== false,
      async posthog(signal) {
        if (runtime) return runtime.KiloCliBootstrapRuntime.posthog(signal)
        const [{ Auth }, { Config }, telemetry] = await Promise.all([
          import("@/auth"),
          import("@/config/config"),
          import("@/kilocode/telemetry"),
        ])
        return app!.AppRuntime.runPromise(
          Auth.Service.use((auth) => Config.Service.use((cfg) => telemetry.posthog(auth, cfg))),
          {
            signal,
          },
        )
      },
    })

    Telemetry.trackCliStart(Telemetry.neutral)
    // Overlap the event upload with command execution so exit is not delayed by
    // a network round trip (#10242).
    Telemetry.flushInBackground()
  }

  // Runs from the `finally` block on every exit path.
  export async function shutdown(): Promise<void> {
    // Check completion directly as well: bootstrap may not have run if
    // parsing short-circuited before the middleware.
    if (info || completion()) return
    const { Telemetry } = await import("@kilocode/kilo-telemetry")
    const code = typeof process.exitCode === "number" ? process.exitCode : undefined
    Telemetry.trackCliExit(code, Telemetry.neutral)
    const { SessionExport } = await import("@/kilocode/session-export")
    try {
      await SessionExport.shutdown()
      // Bound telemetry shutdown so an unreachable endpoint (offline, firewall,
      // DNS adblock resolving the host to 0.0.0.0) cannot block process exit on
      // short-lived commands like `kilo --help` / `kilo --version` (#9788).
      try {
        await Telemetry.shutdown(2000)
      } catch (err) {
        log.warn("telemetry shutdown failed", { err })
      }
    } finally {
      await KiloShutdown.run()
      if (narrow) {
        const { KiloCliBootstrapRuntime } = await import("@/kilocode/cli/bootstrap-runtime")
        await KiloCliBootstrapRuntime.dispose()
        return
      }
      const { InstanceRuntime } = await import("@/project/instance-runtime")
      await InstanceRuntime.disposeAllInstances() // safety net (no-op if already disposed)
    }
  }
}
