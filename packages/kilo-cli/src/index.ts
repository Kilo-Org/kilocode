#!/usr/bin/env bun

import "./env"
import "./global-boot"
import "./preload"
import { ensurePluginRuntime } from "@opencode/plugin/runtime"

export { ensurePluginRuntime }

// Load the account implementation only in opt-in mode; static imports would evaluate it on legacy startup.
// The issuer defaults to the Kilo-managed account; only the `account` verb is resolved here. Every other
// invocation starts the ordinary CLI, whose managed behavior follows the grant-aware account mode: `serve` keeps
// the legacy Gateway until a managed grant exists, and only the matched host capability
// `KILO_CLI_MANAGED_ACCOUNT_WIRE=1` selects the managed contract an old host cannot consume.
const issuer = process.env.KILO_CLI_TOKEN_ISSUER ?? "uts"
if (issuer !== "uts" && issuer !== "legacy") {
  console.error("KILO_CLI_TOKEN_ISSUER must be legacy or uts.")
  process.exit(1)
}
if (issuer === "uts" && process.argv[2] === "account") {
  // Deferred: an ordinary CLI start must not load the account store, keyring, or issuer client.
  const [{ runAccount }, { KiloBinary }] = await Promise.all([import("./account"), import("./binary")])
  process.exit(await runAccount(process.argv.slice(2), KiloBinary))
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
