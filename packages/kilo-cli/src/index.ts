#!/usr/bin/env bun

import "./env"
import "./global-boot"
import "./preload"
import { ensurePluginRuntime } from "@opencode/plugin/runtime"

export { ensurePluginRuntime }

// Load the account implementation only in opt-in mode; static imports would evaluate it on legacy startup.
if (process.env.KILO_CLI_TOKEN_ISSUER !== undefined && process.env.KILO_CLI_TOKEN_ISSUER !== "legacy") {
  const [{ runAccount }, { Flock }, { openUrl }] = await Promise.all([
    import("./account"),
    import("@opencode/util/flock"),
    import("@opencode/util/open"),
  ])
  process.exit(await runAccount(process.argv.slice(2), Flock.withLock, openUrl))
}

// The session database file, before a server reads it. After ./preload, so the upstream modules it loads go through
// the same loader as the rest of the CLI.
const { KiloDatabase } = await import("./database")
await KiloDatabase.select(process.env)

let handled = false
if (process.argv[2] === "serve" && !process.env.OPENCODE_SSH_ASKPASS_PORT) {
  const { parseStdioServeArgs, runStdioServe } = await import("./stdio-serve")
  const parsed = parseStdioServeArgs(process.argv.slice(2))
  if (parsed) {
    handled = true
    await runStdioServe(parsed)
  }
}
if (!handled) await import("./main")
