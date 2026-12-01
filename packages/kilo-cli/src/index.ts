#!/usr/bin/env bun

import "./env"
import "./global-boot"
import "./preload"
import { ensurePluginRuntime } from "@opencode/plugin/runtime"

export { ensurePluginRuntime }

// Load the account implementation only in opt-in mode; static imports would evaluate it on legacy startup.
// `KILO_CLI_TOKEN_ISSUER=uts` is the managed account mode: `serve` runs with the managed Gateway wiring (no legacy
// Kilo credential or network startup), and the personal account commands stay available. Every other app mode
// refuses there rather than starting the legacy Gateway.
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
    await runStdioServe(parsed)
  }
}
if (!handled) await import("./main")
