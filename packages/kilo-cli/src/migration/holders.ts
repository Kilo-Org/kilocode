// Which other processes have the v1 session store open. The backup copies `kilo.db` and its WAL as files, which is only
// a consistent copy while no other program can write them, and a Kilo v1 app that was already running when the user
// confirmed doesn't stop by itself.
export * as MigrationHolders from "./holders"

import { readdir, readFile, readlink, realpath } from "node:fs/promises"

/** A process holding one of the files: its command name and PID. */
export type Holder = { readonly pid: number; readonly command: string }

/**
 * The processes other than this one that have any of `files` open. macOS and Linux ask `lsof`; Linux without `lsof`
 * reads `/proc`. Windows has no tool to ask, so it returns none there: the backup's comparison with the original still
 * catches a program that writes during the copy.
 */
export async function find(files: readonly string[]): Promise<Holder[]> {
  if (files.length === 0 || process.platform === "win32") return []
  const found = (await lsof(files)) ?? (process.platform === "linux" ? await proc(files) : [])
  return found.filter((holder) => holder.pid !== process.pid)
}

/** `lsof -F pc` output for `files`, or undefined when `lsof` can't run. */
async function lsof(files: readonly string[]) {
  const child = (() => {
    try {
      return Bun.spawn(["lsof", "-w", "-F", "pc", "--", ...files], { stdout: "pipe", stderr: "ignore" })
    } catch {
      return undefined
    }
  })()
  if (!child) return undefined
  const output = await new Response(child.stdout).text()
  const code = await child.exited
  // lsof exits 1 when no process has the files open, and also for a file it can't find; any output still counts.
  if (code !== 0 && code !== 1) return undefined
  return parse(output)
}

/** Parses `lsof -F pc`: a `p<pid>` line, then `c<command>`, per process. */
export function parse(output: string): Holder[] {
  const holders: Holder[] = []
  for (const line of output.split("\n")) {
    if (line.startsWith("p")) holders.push({ pid: Number(line.slice(1)), command: "" })
    if (line.startsWith("c") && holders.length > 0)
      holders[holders.length - 1] = { ...holders[holders.length - 1]!, command: line.slice(1) }
  }
  return holders.filter((holder) => Number.isInteger(holder.pid) && holder.pid > 0)
}

/** The processes whose open file descriptors point at `files`, read from `/proc`. */
export async function proc(files: readonly string[], root = "/proc") {
  // Linux reports the resolved path, even if the profile was opened through a symlink.
  const wanted = new Set(await Promise.all(files.map((file) => realpath(file).catch(() => file))))
  const pids = (await readdir(root).catch(() => [])).filter((name) => /^\d+$/.test(name))
  const found = await Promise.all(
    pids.map(async (pid) => {
      const fds = await readdir(`${root}/${pid}/fd`).catch(() => [])
      const targets = await Promise.all(fds.map((fd) => readlink(`${root}/${pid}/fd/${fd}`).catch(() => "")))
      if (!targets.some((target) => wanted.has(target))) return []
      const command = (await readFile(`${root}/${pid}/comm`, "utf8").catch(() => "")).trim()
      return [{ pid: Number(pid), command }]
    }),
  )
  return found.flat()
}
