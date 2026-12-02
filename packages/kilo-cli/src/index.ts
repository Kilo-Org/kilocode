#!/usr/bin/env bun

import "./env"
import "./global-boot"
import "./preload"
import { ensurePluginRuntime } from "@opencode/plugin/runtime"

export { ensurePluginRuntime }

// Load the account implementation only in opt-in mode; static imports would evaluate it on legacy startup.
// `KILO_CLI_TOKEN_ISSUER=uts` turns on the personal account commands; `serve` uses the managed Gateway wiring only when
// the matched host capability `KILO_CLI_MANAGED_ACCOUNT_WIRE=1` is also present, so an old host stays legacy at startup.
// Every other app mode refuses the selector rather than starting the legacy Gateway.
const issuer = process.env.KILO_CLI_TOKEN_ISSUER
if (issuer !== undefined && issuer !== "legacy") {
  if (issuer !== "uts") {
    console.error("KILO_CLI_TOKEN_ISSUER must be legacy or uts.")
    process.exit(1)
  }
  if (process.argv[2] !== "serve") {
    const [{ runAccount }, { KiloBinary }] = await Promise.all([import("./account"), import("./binary")])
    process.exit(await runAccount(process.argv.slice(2), KiloBinary))
  }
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
    await runStdioServe(parsed, ensurePluginRuntime)
  }
}
if (!handled) await import("./main")
