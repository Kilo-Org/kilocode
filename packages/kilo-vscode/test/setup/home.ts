// Keep the tests out of the real home: code that resolves the Kilo config, data or state directory (settings paths,
// plans, Agent Manager files, the v1 store lookup) reads HOME and the XDG bases. `bun run test` (script/test.ts)
// starts Bun with them in a temporary directory, which also moves `os.homedir()`; a direct `bun test` gets a fresh
// directory here, which moves the XDG paths but not `os.homedir()`.
import { mkdtempSync, rmSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { playwrightBrowsers } from "./playwright-path"

const owned = process.env.KILO_VSCODE_TEST_HOME === undefined
const home = process.env.KILO_VSCODE_TEST_HOME ?? mkdtempSync(path.join(os.tmpdir(), "kilo-vscode-test-"))
process.env.PLAYWRIGHT_BROWSERS_PATH = playwrightBrowsers()
process.env.HOME = home
process.env.USERPROFILE = home
process.env.OPENCODE_TEST_HOME = home
process.env.XDG_DATA_HOME = path.join(home, "data")
process.env.XDG_CONFIG_HOME = path.join(home, "config")
process.env.XDG_STATE_HOME = path.join(home, "state")
process.env.XDG_CACHE_HOME = path.join(home, "cache")
// A shell started by a Kilo app or a v1 CLI can carry a config directory, a session store or a dev profile.
for (const name of [
  "KILO_CONFIG",
  "KILO_CONFIG_DIR",
  "KILO_DB",
  "KILO_V2_PROFILE",
  "OPENCODE_CONFIG",
  "OPENCODE_CONFIG_DIR",
  "OPENCODE_DB",
])
  delete process.env[name]
if (owned) process.once("exit", () => rmSync(home, { recursive: true, force: true }))

// Stop the run before any test loads if a path above no longer points into the temporary home.
const outside = ["HOME", "XDG_DATA_HOME", "XDG_CONFIG_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME"].filter(
  (name) => !path.resolve(process.env[name] ?? "/").startsWith(home),
)
if (!owned && !os.homedir().startsWith(home)) outside.push("os.homedir()")
if (outside.length) throw new Error(`test preload: ${outside.join(", ")} must point into ${home}`)
