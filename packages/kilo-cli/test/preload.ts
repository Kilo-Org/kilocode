// Keep the tests out of the real home: the global paths are read when the core modules load, so they point at a
// fresh directory before any test imports them, as script/startup.ts does for the startup ratchet.
import { mkdtempSync, rmSync } from "node:fs"
import os from "node:os"
import path from "node:path"

const home = mkdtempSync(path.join(os.tmpdir(), "kilo-cli-test-"))
process.env.HOME = home
process.env.USERPROFILE = home
process.env.LOCALAPPDATA = home
process.env.KILO_CLI_UTS_ENVIRONMENT = "development"
process.env.OPENCODE_TEST_HOME = home
process.env.XDG_DATA_HOME = path.join(home, "data")
process.env.XDG_CONFIG_HOME = path.join(home, "config")
process.env.XDG_STATE_HOME = path.join(home, "state")
process.env.XDG_CACHE_HOME = path.join(home, "cache")
// A shell started by a Kilo app or a v1 CLI can carry a config directory or a session store; drop them so no test
// reaches a real one.
for (const name of ["KILO_CONFIG", "KILO_CONFIG_DIR", "KILO_DB", "OPENCODE_CONFIG", "OPENCODE_CONFIG_DIR", "OPENCODE_DB"])
  delete process.env[name]
process.once("exit", () => rmSync(home, { recursive: true, force: true }))

// Stop the run before any test loads if a path above no longer points into the temporary home.
const outside = ["HOME", "OPENCODE_TEST_HOME", "XDG_DATA_HOME", "XDG_CONFIG_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME"].filter(
  (name) => !path.resolve(process.env[name] ?? "/").startsWith(home),
)
if (outside.length) throw new Error(`test preload: ${outside.join(", ")} must point into ${home}`)
