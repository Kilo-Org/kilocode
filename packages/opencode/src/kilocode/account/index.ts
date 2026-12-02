import { spawn } from "node:child_process"
import { AccountError } from "./uts"
import { enroll, localAccount, revokeAccount } from "./local"

function browserCommand(url: string): [string, string[]] {
  if (process.platform === "darwin") return ["open", [url]]
  if (process.platform === "win32") return ["cmd", ["/c", "start", "", url]]
  return ["xdg-open", [url]]
}

export async function runAccount(args: string[], binary: string): Promise<number> {
  if (process.env.KILO_CLI_TOKEN_ISSUER !== "uts") {
    console.error("KILO_CLI_TOKEN_ISSUER must be legacy or uts.")
    return 1
  }
  const [command, action, option, ...rest] = args
  const usage = "Usage: " + binary + " account login [--device] | status | profile | logout"
  if (command === "account" && (action === "--help" || action === "-h") && option === undefined) {
    console.log(usage)
    return 0
  }
  if (command === "account" && action === "models") {
    console.error("Kilo account models is unavailable until the Gateway accepts scoped UTS credentials.")
    return 1
  }
  if (
    command !== "account" ||
    !action ||
    !["login", "status", "profile", "logout"].includes(action) ||
    rest.length ||
    (option !== undefined && (action !== "login" || option !== "--device"))
  ) {
    console.error(
      "UTS is available for the personal account commands and serve; unset KILO_CLI_TOKEN_ISSUER for ordinary CLI features.",
    )
    console.error(usage)
    return 1
  }
  const cancel = new AbortController()
  const abort = () => cancel.abort()
  process.once("SIGINT", abort)
  process.once("SIGTERM", abort)
  try {
    const { signal } = cancel
    return await localAccount(async (store, oauth) => {
      if (action === "logout") {
        await revokeAccount(store, oauth, signal)
        console.log("Signed out of the Kilo personal account")
        return 0
      }
      if (action === "login") {
        const browser =
          Boolean(
          option !== "--device" &&
          process.stdin.isTTY &&
          process.stdout.isTTY &&
          !process.env.SSH_CONNECTION &&
          !process.env.SSH_TTY &&
          (process.env.DISPLAY || process.env.WAYLAND_DISPLAY),
        )
        await enroll(
          store,
          oauth,
          browser ? "browser" : "device",
          (challenge) => {
            if (challenge.kind === "browser") console.log("Open " + challenge.url)
            else console.log("Open " + challenge.url + "\nEnter code: " + challenge.code)
          },
          (url) => {
            const launched = Promise.withResolvers<void>()
            const [program, args] = browserCommand(url)
            const browser = spawn(program, args, { detached: true, stdio: "ignore" })
            browser.once("error", launched.reject)
            browser.once("spawn", () => {
              browser.unref()
              launched.resolve()
            })
            return launched.promise
          },
          signal,
          async (grant) => {
            await oauth.profile(grant, signal)
            return { result: undefined, subject: grant.sub }
          },
          true,
        )
        console.log("Signed in to the Kilo personal account")
        return 0
      }
      const record = await store.read(signal)
      if (record?.phase === "revoking" || record?.phase === "verifying")
        throw new AccountError("Kilo sign-out is pending; run " + binary + " account logout again", "revocation_pending")
      const grant = record?.phase === "active" ? record.grant : undefined
      if (!grant) throw new AccountError("Not signed in to the Kilo personal account")
      if (action === "status") {
        if (!(await oauth.status(grant, signal)))
          throw new AccountError("Kilo sign-in is inactive; run " + binary + " account logout before signing in again")
        console.log("Signed in to the Kilo personal account")
        return 0
      }
      const payload = JSON.stringify((await oauth.profile(grant, signal)).profile)
      const written = Promise.withResolvers<void>()
      process.stdout.write(payload + "\n", (error) => (error ? written.reject(error) : written.resolve()))
      await written.promise
      return 0
    })
  } catch (error) {
    if (cancel.signal.aborted) console.error("Kilo account operation cancelled")
    else if (error instanceof AccountError) console.error(error.message)
    else console.error("Kilo account operation failed; check the connection and account store, then retry.")
    return 1
  } finally {
    process.removeListener("SIGINT", abort)
    process.removeListener("SIGTERM", abort)
  }
}
