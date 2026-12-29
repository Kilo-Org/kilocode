#!/usr/bin/env bun

/**
 * Opt-in build path for the split-mode JetBrains e2e package.
 *
 * Builds the plugin ZIP, local repo CLI archive and compiled uiTest driver, then exports
 * plugin ZIP, CLI archive, driver classpath, target and hashes into build/e2e/package (or --out).
 * Strict execution consumes that directory with `bun script/e2e-driver.ts --package <manifest>`.
 */

import { existsSync } from "node:fs"
import { join, resolve } from "node:path"
import { verifyE2EPackage } from "./e2e-package-lib"

const root = resolve(import.meta.dir, "..")
const gradlew = process.platform === "win32" ? "gradlew.bat" : "./gradlew"

function parse(argv: string[]) {
  const values: Record<string, string> = {}
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!
    if (arg === "--help" || arg === "-h") {
      values.help = "true"
      continue
    }
    if (arg !== "--out") throw new Error(`unknown argument: ${arg}`)
    const value = argv[++index]
    if (!value) throw new Error(`missing value for ${arg}`)
    values.out = value
  }
  return values
}

let args: Record<string, string>
try {
  args = parse(Bun.argv.slice(2))
} catch (err) {
  console.error(`[jetbrains-e2e] ${err instanceof Error ? err.message : String(err)}`)
  process.exit(2)
}
if (args.help) {
  console.log("Usage: bun script/e2e-package.ts [--out <dir>]")
  console.log("Builds and exports the split-mode JetBrains e2e package (plugin ZIP, CLI archive, driver classpath, target, hashes).")
  console.log("The manifest driver.classpath references this checkout's Gradle-cache/build-output paths; keep them available or reuse the same host/paths.")
  process.exit(0)
}

const out = args.out ? resolve(args.out) : join(root, "build/e2e/package")
const command = [
  gradlew,
  "exportE2ePackage",
  "--no-daemon",
  "--no-configuration-cache",
  "--console=plain",
  "-Pkilo.e2e=true",
  "-Pkilo.cli.pinned=false",
  `-Pkilo.e2e.out=${out}`,
]
const child = Bun.spawn(command, { cwd: root, stdout: "inherit", stderr: "inherit", stdin: "inherit" })
const code = await child.exited
if (code !== 0) process.exit(code)

const manifest = join(out, "manifest.json")
if (!existsSync(manifest)) {
  console.error(`[jetbrains-e2e] Gradle succeeded but did not export ${manifest}`)
  process.exit(1)
}
try {
  await verifyE2EPackage(manifest)
} catch (err) {
  console.error(`[jetbrains-e2e] exported package verification failed: ${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
}
console.log(`[jetbrains-e2e] package manifest: ${manifest}`)
