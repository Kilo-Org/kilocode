import os from "node:os"
import path from "node:path"

/**
 * Where Playwright finds its installed browsers for the current environment: `PLAYWRIGHT_BROWSERS_PATH`, else its
 * per-platform cache. The test home moves HOME and `XDG_CACHE_HOME`, so the runner and the preload pin this before
 * moving them; otherwise a test that launches Playwright's Chromium looks in the empty temporary cache.
 */
export function playwrightBrowsers(env: NodeJS.ProcessEnv = process.env, home = os.homedir()) {
  if (env.PLAYWRIGHT_BROWSERS_PATH) return env.PLAYWRIGHT_BROWSERS_PATH
  if (process.platform === "darwin") return path.join(home, "Library", "Caches", "ms-playwright")
  if (process.platform === "win32") return path.join(env.LOCALAPPDATA ?? path.join(home, "AppData", "Local"), "ms-playwright")
  return path.join(env.XDG_CACHE_HOME || path.join(home, ".cache"), "ms-playwright")
}
