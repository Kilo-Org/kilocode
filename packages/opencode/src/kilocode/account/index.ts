import { constants } from "node:fs"
import { lstat, mkdir, open, rename, rm } from "node:fs/promises"
import { homedir } from "node:os"
import { isAbsolute, join } from "node:path"
import { randomUUID } from "node:crypto"
import { z } from "zod"
import { client, environment, Grant } from "./uts"

const Store = z.discriminatedUnion("phase", [
  z.object({ phase: z.literal("active"), grant: Grant }),
  z.object({ phase: z.literal("revoking"), refresh: Grant.shape.refresh }),
])
type Store = z.infer<typeof Store>

const USAGE = "Usage: kilo account login [--device] | status | profile | models | logout"

function missing(error: unknown) {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT"
}

async function read(file: string): Promise<Store | undefined> {
  const fd = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW).catch((error: unknown) => {
    if (!missing(error)) throw error
  })
  if (!fd) return undefined
  try {
    const metadata = await fd.stat()
    if (
      !metadata.isFile() ||
      metadata.size > 8192 ||
      (process.getuid && (metadata.uid !== process.getuid() || (metadata.mode & 0o077) !== 0))
    ) {
      throw new Error("Kilo account store is not private")
    }
    const decoded = Store.safeParse(JSON.parse(await fd.readFile("utf8")))
    if (!decoded.success) throw new Error("Invalid Kilo account store")
    return decoded.data
  } finally {
    await fd.close()
  }
}

async function write(file: string, value: Store) {
  const temp = file + "." + randomUUID()
  const fd = await open(temp, "wx", 0o600)
  try {
    try {
      await fd.writeFile(JSON.stringify(value))
      await fd.sync()
    } finally {
      await fd.close()
    }
    await rename(temp, file)
  } finally {
    await rm(temp, { force: true })
  }
}

function preferBrowser() {
  return (
    process.stdin.isTTY &&
    process.stdout.isTTY &&
    !process.env.SSH_CONNECTION &&
    !process.env.SSH_TTY &&
    (process.platform !== "linux" || !!(process.env.DISPLAY || process.env.WAYLAND_DISPLAY))
  )
}

export async function runAccount(
  args: string[],
  lock: <T>(
    key: string,
    fn: () => Promise<T>,
    options: { dir: string; signal: AbortSignal; timeoutMs: number },
  ) => Promise<T>,
  openBrowser: (url: string) => Promise<unknown>,
): Promise<number> {
  if (process.env.KILO_CLI_TOKEN_ISSUER !== "uts") {
    console.error("KILO_CLI_TOKEN_ISSUER must be legacy or uts.")
    return 1
  }
  const [command, action, option, ...rest] = args
  if (command === "account" && (action === "--help" || action === "-h") && option === undefined) {
    console.log(USAGE)
    return 0
  }
  if (
    command !== "account" ||
    !action ||
    !["login", "status", "profile", "models", "logout"].includes(action) ||
    rest.length ||
    (option !== undefined && (action !== "login" || option !== "--device"))
  ) {
    console.error(
      "UTS is available only for the personal account commands; unset KILO_CLI_TOKEN_ISSUER to use ordinary CLI and IDE features.",
    )
    console.error(USAGE)
    return 1
  }
  const cancel = new AbortController()
  const abort = () => cancel.abort()
  process.once("SIGINT", abort)
  process.once("SIGTERM", abort)
  try {
    const { signal } = cancel
    const env = environment(process.env.KILO_CLI_UTS_ENVIRONMENT)
    const oauth = client(env)
    const xdg = process.env.XDG_DATA_HOME
    const dir = join(xdg && isAbsolute(xdg) ? xdg : join(homedir(), ".local", "share"), "kilo-uts")
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const metadata = await lstat(dir)
    if (
      !metadata.isDirectory() ||
      (process.getuid && (metadata.uid !== process.getuid() || (metadata.mode & 0o077) !== 0))
    ) {
      throw new Error("Kilo account directory is not private")
    }
    const file = join(dir, env + ".json")
    return await lock(
      "kilo-uts-" + env,
      async () => {
        const stored = await read(file)
        if (action === "logout") {
          if (stored) {
            const refresh = stored.phase === "active" ? stored.grant.refresh : stored.refresh
            if (stored.phase === "active") await write(file, { phase: "revoking", refresh })
            await oauth.revoke(refresh, signal)
            await rm(file)
          }
          console.log("Signed out of the Kilo personal account")
          return 0
        }
        if (stored?.phase === "revoking") throw new Error("Kilo sign-out is pending; run account logout again")
        if (action === "login") {
          if (stored) throw new Error("A Kilo grant already exists; run account logout before signing in again")
          // One cross-process lease covers completion, including writing the grant. A concurrent login or logout cannot
          // replace a grant while a browser or device callback is waiting, or receive a stale result from another CLI.
          const grant = await oauth.acquire(
            option !== "--device" && preferBrowser() ? "browser" : "device",
            (challenge) => {
              if (challenge.kind === "browser") console.log("Open " + challenge.url)
              else console.log("Open " + challenge.url + "\nEnter code: " + challenge.code)
            },
            openBrowser,
            signal,
          )
          try {
            signal.throwIfAborted()
            await write(file, { phase: "active", grant })
          } catch (error) {
            await oauth.revoke(grant.refresh, AbortSignal.timeout(10_000)).catch(() => {
              console.error("Kilo could not revoke the unsaved grant; revoke the device from your account.")
            })
            throw error
          }
          console.log("Signed in to the Kilo personal account")
          return 0
        }
        if (action === "status") {
          const active = stored && (await oauth.status(stored.grant, signal))
          console.log(active ? "Signed in to the Kilo personal account" : "Not signed in to the Kilo personal account")
          return active ? 0 : 1
        }
        if (!stored) throw new Error("Not signed in to the Kilo personal account")
        if (action === "profile" || action === "models") {
          const payload = JSON.stringify(await oauth.read(action, stored.grant, signal))
          const written = Promise.withResolvers<void>()
          process.stdout.write(payload + "\n", (error) => (error ? written.reject(error) : written.resolve()))
          await written.promise
        }
        return 0
      },
      { dir, signal, timeoutMs: 1000 },
    )
  } catch (error) {
    // Do not print network bodies, parser input, OAuth URLs or credentials in diagnostics.
    if (cancel.signal.aborted) console.error("Kilo account operation cancelled")
    else if (
      error instanceof Error &&
      /^(Kilo |Invalid Kilo|Invalid KILO_CLI_UTS_ENVIRONMENT|Invalid response|Not signed in|Unexpected Kilo|Missing Kilo|A Kilo grant)/.test(
        error.message,
      )
    ) {
      console.error(error.message)
    } else
      console.error(
        "Kilo account operation failed; check the connection and account store, and retry when no operation is running.",
      )
    return 1
  } finally {
    process.removeListener("SIGINT", abort)
    process.removeListener("SIGTERM", abort)
  }
}
