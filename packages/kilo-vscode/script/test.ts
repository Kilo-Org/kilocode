// Runs `bun test` with HOME and the XDG bases in a fresh temporary directory. Bun reads the home directory once when
// it starts, so `os.homedir()` would keep the real one if only the test preload changed HOME: code with a home
// fallback (the v1 store lookup, settings paths) would then reach the real Kilo folders.
import { mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { playwrightBrowsers } from "../test/setup/playwright-path"

const home = await mkdtemp(path.join(os.tmpdir(), "kilo-vscode-test-"))
const child = Bun.spawn({
  cmd: [process.execPath, "test", ...process.argv.slice(2)],
  env: {
    ...process.env,
    PLAYWRIGHT_BROWSERS_PATH: playwrightBrowsers(),
    HOME: home,
    USERPROFILE: home,
    KILO_VSCODE_TEST_HOME: home,
    XDG_DATA_HOME: path.join(home, "data"),
    XDG_CONFIG_HOME: path.join(home, "config"),
    XDG_STATE_HOME: path.join(home, "state"),
    XDG_CACHE_HOME: path.join(home, "cache"),
  },
  stdin: "inherit",
  stdout: "inherit",
  stderr: "inherit",
})
const interrupt = () => child.kill("SIGINT")
process.once("SIGINT", interrupt)
const code = await child.exited
process.off("SIGINT", interrupt)
await rm(home, { recursive: true, force: true })
process.exitCode = code
