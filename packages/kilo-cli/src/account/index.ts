import { spawn } from "node:child_process"
import { generateKeyPairSync } from "node:crypto"
import { createInterface } from "node:readline/promises"
import { AccountError, client } from "./uts"
import { canonicalLegacyDatabase, cleanupLegacyDatabase, readLegacyCleanup, selectLegacyDatabase } from "./legacy"
import { accountLocation } from "./location"
import { withAccountStore, type LegacyCleanup } from "./store"

export async function runAccount(args: string[], binary: string): Promise<number> {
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
    console.error(usage)
    return 1
  }
  const cancel = new AbortController()
  const abort = () => cancel.abort()
  process.once("SIGINT", abort)
  process.once("SIGTERM", abort)
  try {
    const { signal } = cancel
    const { dir, env } = accountLocation()
    const oauth = client(env)
    const database = action === "login" ? await selectLegacyDatabase() : undefined
    return await withAccountStore(dir, env, async (store) => {
      const record = await store.read(signal)
      if (action === "logout") return signOut()
      if (record?.phase === "verifying")
        throw new AccountError("A Kilo sign-in is pending revocation; run " + binary + " account logout")
      if (record?.phase === "revoking" || (!record && (await store.metadata()).revoking))
        throw new AccountError("Kilo sign-out is pending; run " + binary + " account logout again")
      if (action === "login") return record?.phase === "active" ? alreadySignedIn(record.grant) : signIn()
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

      async function signOut() {
        if (!record) await store.clear(signal)
        else if (record.phase === "enrolling") await store.clear(signal, "enrollment_abandoned")
        else {
          const refresh = record.phase === "revoking" ? record.refresh : record.grant.refresh
          if (record.phase !== "revoking") await store.write({ phase: "revoking", refresh }, signal)
          await oauth.revoke(refresh, signal)
          await store.clear(signal, "issuer_revoked")
        }
        console.log("Signed out of the Kilo personal account")
        return 0
      }

      function requireConfirmationTerminal() {
        if (!process.stdin.isTTY || !process.stdout.isTTY)
          throw new AccountError("Reconnect to Kilo in an interactive terminal to confirm the verified account.")
      }

      async function confirmLegacy(email: string) {
        requireConfirmationTerminal()
        const input = createInterface({ input: process.stdin, output: process.stdout })
        try {
          const answer = await input.question("Reconnect to the verified Kilo account " + JSON.stringify(email) + "? [y/N] ", { signal })
          if (answer.trim().toLowerCase() !== "y") throw new AccountError("Kilo reconnect cancelled")
        } finally {
          input.close()
        }
      }

      async function alreadySignedIn(grant: Parameters<typeof oauth.profile>[0]) {
        const pending = (await store.metadata()).legacyCleanup
        if (pending) {
          if (!database || await canonicalLegacyDatabase(database) !== pending.database)
            throw new AccountError("Kilo is signed in. Retry account login in the profile where you started reconnecting to finish cleanup.")
          if (!await finishCleanup(pending)) return 1
        } else {
          const cleanup = await readLegacyCleanup(database)
          if (cleanup) {
            requireConfirmationTerminal()
            await confirmLegacy((await oauth.profile(grant, signal)).email)
            if (!await finishCleanup(cleanup)) return 1
          }
        }
        console.log("Already signed in to the Kilo personal account")
        return 0
      }

      async function finishCleanup(cleanup: LegacyCleanup) {
        try {
          cleanupLegacyDatabase(cleanup.database, cleanup.ids)
          await store.clearCleanupPending()
          return true
        } catch {
          console.error("Kilo is signed in, but the legacy credentials could not be removed; retry account login interactively.")
          return false
        }
      }

      async function verifyReconnect(expected: string | null, grant: Parameters<typeof oauth.profile>[0]) {
        const profile = await oauth.profile(grant, signal)
        const cleanup = await readLegacyCleanup(database)
        if (!cleanup) return undefined
        if (expected === null) await confirmLegacy(profile.email)
        else if (expected !== grant.sub)
          throw new AccountError("That Kilo account does not match the account this profile expects.")
        return cleanup
      }

      async function signIn() {
        const expected = (await store.metadata()).accountId
        if (expected === null && await readLegacyCleanup(database)) requireConfirmationTerminal()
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
            await store.clear(undefined, "enrollment_abandoned")
            throw error
          })
        let verifying = false
        let cleanup: LegacyCleanup | undefined
        try {
          await store.write({ phase: "verifying", grant })
          verifying = true
          cleanup = await verifyReconnect(expected, grant)
          signal.throwIfAborted()
          await store.write({ phase: "active", grant }, signal, cleanup)
        } catch (error) {
          if (verifying) await store.fenceRevocation().catch(() => undefined)
          try {
            await oauth.revoke(grant.refresh, AbortSignal.timeout(10_000))
          } catch {
            if (!verifying) await store.write({ phase: "revoking", refresh: grant.refresh }).catch(() => undefined)
            console.error("Kilo could not finish revoking the unsaved grant; revoke the device from your account.")
            throw error
          }
          await store.clear(undefined, "issuer_revoked")
          throw error
        }
        if (cleanup && !await finishCleanup(cleanup)) return 1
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
