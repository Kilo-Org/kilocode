#!/usr/bin/env bun

import "./env"
import "./global-boot"
import "./preload"
import { ensurePluginRuntime } from "@opencode/plugin/runtime"
import { probeSecretService } from "./account/keyring"

export { ensurePluginRuntime }

if (process.argv[2] === "serve") {
  const capable = process.env.KILO_CLI_MANAGED_ACCOUNT_WIRE === "1" && process.platform === "linux"
  if (capable) {
    // Only the Linux server owns the Secret Service account store; an existing grant stays authoritative.
    const { managedAccount } = await import("./managed-mode")
    const managed = managedAccount(true) || (await probeSecretService())
    process.env.KILO_CLI_TOKEN_ISSUER = managed ? "uts" : "legacy"
  } else {
    process.env.KILO_CLI_TOKEN_ISSUER = "legacy"
  }
}
const issuer = process.env.KILO_CLI_TOKEN_ISSUER
if (issuer && issuer !== "legacy") {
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
