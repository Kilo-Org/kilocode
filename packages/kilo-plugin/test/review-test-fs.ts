import { rm } from "node:fs/promises"

const RETRYABLE_RM_CODES = new Set(["EBUSY", "EPERM", "ENOTEMPTY"])

/**
 * Removes a temporary test directory, explicitly retrying transient Windows handle locks (`EBUSY`/`EPERM`/`ENOTEMPTY`)
 * because Bun's `fs/promises.rm({ maxRetries })` does not reliably retry `EBUSY` after aborted `git.exe` subprocesses.
 */
export async function removeTempDir(dir: string) {
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      await rm(dir, { recursive: true, force: true })
      return
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error ? String(error.code) : undefined
      if (code === "ENOENT") return
      if (!code || !RETRYABLE_RM_CODES.has(code) || attempt === 29) throw error
      await Bun.sleep(100)
    }
  }
}
