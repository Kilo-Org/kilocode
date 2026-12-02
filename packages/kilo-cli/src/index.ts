#!/usr/bin/env bun

import "./env"
import "./global-boot"
import "./preload"
import { ensurePluginRuntime } from "@opencode/plugin/runtime"
import { probeSecretService } from "./account/keyring"

export { ensurePluginRuntime }

// The native store readiness selects the managed account once, before any command runs. A host sets only the wire
// capability; an inherited issuer value never diverts a command into the account surface.
const capable = process.env.KILO_CLI_MANAGED_ACCOUNT_WIRE === "1" && process.platform === "linux"
if (process.argv[2] === "serve") {
  process.env.KILO_CLI_TOKEN_ISSUER = capable && (await probeSecretService()) ? "uts" : "legacy"
} else if (!process.env.KILO_CLI_TOKEN_ISSUER && capable) {
  // Every other command inherits the same startup selection when the host did not pin an issuer.
  process.env.KILO_CLI_TOKEN_ISSUER = (await probeSecretService()) ? "uts" : "legacy"
}
// Only the standalone account verb is resolved here. `run`, the TUI, and every other command start normally.
if (process.argv[2] === "account") {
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
