#!/usr/bin/env bun

import "./env"
import "./global-boot"
import "./preload"
import { ensurePluginRuntime } from "@opencode/plugin/runtime"
import { Flock } from "@opencode/util/flock"
import { openUrl } from "@opencode/util/open"
import { runAccount } from "./account"

export { ensurePluginRuntime }

// Do not start the generic auth store, a daemon or stdio serve in the narrow UTS account mode.
if (process.env.KILO_CLI_TOKEN_ISSUER !== undefined && process.env.KILO_CLI_TOKEN_ISSUER !== "legacy") {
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
