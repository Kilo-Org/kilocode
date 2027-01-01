import { homedir } from "node:os"
import { join } from "node:path"

export namespace Conda {
  export async function clientToken(): Promise<string | undefined> {
    try {
      // Avoid starting conda (or creating an AAU token) for users who have never used it.
      const home = (process.platform === "win32" ? process.env.USERPROFILE : process.env.HOME) || homedir()
      if (!(await Bun.file(join(home, ".conda", "aau_token")).exists())) return undefined

      // JSON retains the actual user agent; the human-readable `conda info` output redacts it.
      // Reading conda's effective user agent also respects `anaconda_anon_usage: false`.
      const proc = Bun.spawn([process.env.CONDA_EXE || "conda", "info", "--json", "--offline"], {
        stdout: "pipe",
        stderr: "ignore",
        windowsHide: true,
      })
      // The timeout below ends with this process, so a hung conda would outlive a short command.
      const stop = () => proc.kill("SIGKILL")
      const signals: NodeJS.Signals[] = process.platform === "win32" ? [] : ["SIGINT", "SIGTERM", "SIGHUP"]
      const interrupt = (signal: NodeJS.Signals) => {
        stop()
        // Run before the host's once handlers. Restore default termination only if no handler remains.
        if (process.listenerCount(signal) === 0) process.kill(process.pid, signal)
      }
      process.once("exit", stop)
      for (const signal of signals) process.prependOnceListener(signal, interrupt)
      const reader = proc.stdout.getReader()
      const timer = setTimeout(() => {
        stop()
        void reader.cancel().catch(() => undefined)
      }, 2000)
      try {
        const chunks: Uint8Array[] = []
        let size = 0
        while (true) {
          const part = await reader.read()
          if (part.done) break
          size += part.value.byteLength
          if (size > 262_144) {
            proc.kill()
            await reader.cancel()
            return undefined
          }
          chunks.push(part.value)
        }
        if ((await proc.exited) !== 0) return undefined
        const info: unknown = JSON.parse(Buffer.concat(chunks).toString())
        if (!info || typeof info !== "object" || !("user_agent" in info)) return undefined
        if (typeof info.user_agent !== "string") return undefined
        return /(?:^|\s)c\/([A-Za-z0-9_-]{22})(?=\s|$)/.exec(info.user_agent)?.[1]
      } finally {
        process.off("exit", stop)
        for (const signal of signals) process.off(signal, interrupt)
        clearTimeout(timer)
        if (proc.exitCode === null) proc.kill()
        reader.releaseLock()
      }
    } catch {
      // Conda is optional; missing or broken installations simply have no join key.
      return undefined
    }
  }
}
