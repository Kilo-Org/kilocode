import { spawn } from "node:child_process"
import { generateKeyPairSync } from "node:crypto"
import { homedir } from "node:os"
import { isAbsolute, join } from "node:path"
import { AccountError, client, environment } from "./uts"
import { withAccountStore } from "./store"

function accountDirectory() {
  const xdg = process.env.XDG_DATA_HOME
  return join(xdg && isAbsolute(xdg) ? xdg : join(homedir(), ".local", "share"), "kilo-uts")
}

export async function runAccount(args: string[], binary: string): Promise<number> {
  // The dispatcher resolves this command from the native store readiness; the account itself reports the store
  // state, so the command must not re-read the startup selector.
  const [command, action, option, ...rest] = args
  const usage = "Usage: " + binary + " account login [--device] | status | profile | balance | logout"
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
    !["login", "status", "profile", "balance", "logout"].includes(action) ||
    rest.length ||
    (option !== undefined && (action !== "login" || option !== "--device"))
  ) {
    console.error(
      "UTS is available only for the personal account commands; unset KILO_CLI_TOKEN_ISSUER to use ordinary CLI and IDE features.",
    )
    console.error(usage)
    return 1
  }
  if (process.platform !== "linux") {
    console.error("Kilo UTS account commands currently require Linux with Secret Service, gdbus, and secret-tool.")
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
    return await withAccountStore(accountDirectory(), env, async (store) => {
      const record = await store.read(signal)
      if (action === "logout") {
        if (record && record.phase !== "enrolling") {
          const refresh = record.phase === "revoking" ? record.refresh : record.grant.refresh
          if (record.phase !== "revoking") await store.write({ phase: "revoking", refresh }, signal)
          await oauth.revoke(refresh, signal)
        }
        await store.clear(signal)
        console.log("Signed out of the Kilo personal account")
        return 0
      }
      if (record?.phase === "verifying")
        throw new AccountError("A Kilo sign-in is pending revocation; run " + binary + " account logout")
      if (record?.phase === "revoking")
        throw new AccountError("Kilo sign-out is pending; run " + binary + " account logout again")
      if (action === "login") {
        if (record?.phase === "active")
          throw new AccountError(
            "A Kilo grant already exists; run " + binary + " account logout before signing in again",
          )
        return signIn()
      }
      const grant = record?.phase === "active" ? record.grant : undefined
      if (!grant) throw new AccountError("Not signed in to the Kilo personal account")
      if (action === "status") {
        if (!(await oauth.status(grant, signal)))
          throw new AccountError("Kilo sign-in is inactive; run " + binary + " account logout before signing in again")
        console.log("Signed in to the Kilo personal account")
        return 0
      }
      const payload = JSON.stringify(
        action === "balance" ? await oauth.balance(grant, signal) : await oauth.profile(grant, signal),
      )
      const written = Promise.withResolvers<void>()
      process.stdout.write(payload + "\n", (error) => (error ? written.reject(error) : written.resolve()))
      await written.promise
      return 0

      async function signIn() {
        const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
          .privateKey.export({ type: "pkcs8", format: "der" })
          .toString("base64url")
        await store.write({ phase: "enrolling", key }, signal)
        const browser =
          option !== "--device" &&
          process.stdin.isTTY &&
          process.stdout.isTTY &&
          !process.env.SSH_CONNECTION &&
          !process.env.SSH_TTY &&
          (process.env.DISPLAY || process.env.WAYLAND_DISPLAY)
        const grant = await oauth
          .acquire(
            browser ? "browser" : "device",
            key,
            (challenge) => {
              if (challenge.kind === "browser") console.log("Open " + challenge.url)
              else console.log("Open " + challenge.url + "\nEnter code: " + challenge.code)
            },
            (url) => {
              const launched = Promise.withResolvers<void>()
              const browser = spawn("xdg-open", [url], { detached: true, stdio: "ignore" })
              browser.once("error", launched.reject)
              browser.once("spawn", () => {
                browser.unref()
                launched.resolve()
              })
              return launched.promise
            },
            signal,
          )
          .catch(async (error: unknown) => {
            await store.clear()
            throw error
          })
        let verifying = false
        try {
          await store.write({ phase: "verifying", grant })
          verifying = true
          await oauth.profile(grant, signal)
          signal.throwIfAborted()
          await store.write({ phase: "active", grant }, signal)
        } catch (error) {
          if (verifying) await store.fenceRevocation().catch(() => undefined)
          try {
            await oauth.revoke(grant.refresh, AbortSignal.timeout(10_000))
            await store.clear()
          } catch {
            if (!verifying) await store.write({ phase: "revoking", refresh: grant.refresh }).catch(() => undefined)
            console.error("Kilo could not finish revoking the unsaved grant; revoke the device from your account.")
          }
          throw error
        }
        console.log("Signed in to the Kilo personal account")
        return 0
      }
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
