#!/usr/bin/env bun

import "./env"
import "./global-boot"
import "./preload"
import { validateClientConfig } from "@opencode/core/kilocode/config-content"

if (process.argv[2] !== "serve") validateClientConfig()

// The standalone account commands are resolved by verb, before any server work. They are the same managed UTS
// account the host uses: there is no issuer selector and no legacy credential entry point.
if (process.argv[2] === "account") {
  const [{ runAccount }, { KiloBinary }, { drainAccountMaintenance }] = await Promise.all([
    import("./account"), import("./binary"), import("./account/store"),
  ])
  const exitCode = await runAccount(process.argv.slice(2), KiloBinary)
  await drainAccountMaintenance()
  process.exit(exitCode)
}

// The session database file, before a server reads it. After ./preload, so the upstream modules it loads go through
// the same loader as the rest of the CLI.
const { KiloDatabase } = await import("./database")
await KiloDatabase.select(process.env)

if (process.argv[2] === "serve") {
  const { scopeServeOrganization } = await import("./account/managed-window")
  const kept: string[] = []
  let org: string | undefined
  for (let i = 3; i < process.argv.length; i++) {
    const arg = process.argv[i]
    if (arg === "--org") {
      org = process.argv[++i] ?? ""
      continue
    }
    if (arg?.startsWith("--org=")) {
      org = arg.slice("--org=".length)
      continue
    }
    if (arg !== undefined) kept.push(arg)
  }
  if (org !== undefined) {
    try {
      scopeServeOrganization(org)
    } catch (error) {
      process.stderr.write((error instanceof Error ? error.message : String(error)) + "\n")
      process.exit(1)
    }
    process.argv = [...process.argv.slice(0, 3), ...kept]
  }
}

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
