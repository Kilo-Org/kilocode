import { loginFlow, openAccountBrowser } from "./browser"
import { createInterface } from "node:readline/promises"
import { AccountError } from "./uts"
import { enroll, localAccount, revokeAccount } from "./local"
import { legacyKiloPresent, removeLegacyKiloAuth } from "./legacy"

export async function runAccount(args: string[], binary: string): Promise<number> {
  const [command, action, option, ...rest] = args
  const usage = "Usage: " + binary + " account login [--device] | status | profile | logout"
  if (command === "account" && (action === "--help" || action === "-h") && option === undefined) {
    console.log(usage)
    return 0
  }
  if (
    command !== "account" ||
    !action ||
    !["login", "status", "profile", "logout"].includes(action) ||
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
    return await localAccount(async (store, oauth) => {
      if (action === "logout") {
        const result = await revokeAccount(store, oauth, signal)
        if (result === "local_reset") {
          console.log(
            "Removed local Kilo account metadata. The old session could not be revoked because its credential was missing.",
          )
        } else {
          console.log("Signed out of the Kilo personal account")
        }
        return 0
      }
      if (action === "login") {
        const reconnect = legacyKiloPresent()
        const prior = store.verifiedSubject()
        if (reconnect) console.log("Legacy Kilo account found; reconnecting through the managed sign-in")
        await enroll(
          store,
          oauth,
          loginFlow(option === "--device", process.stdin.isTTY && process.stdout.isTTY),
          (challenge) => {
            if (challenge.kind === "browser") console.log("Open " + challenge.url)
            else console.log("Open " + challenge.url + "\nEnter code: " + challenge.code)
          },
          openAccountBrowser,
          signal,
          async (grant) => {
            const validated = await oauth.profile(grant, signal)
            // The hosted rule: publish only a subject this store already verified, or one the user approves.
            if (prior !== null && grant.sub !== prior)
              throw new AccountError(
                "That Kilo account does not match the account saved on this device. Sign out first to switch accounts.",
                "account_mismatch",
              )
            if (prior === null) {
              if (!process.stdin.isTTY) throw new AccountError("Approve the Kilo account in an interactive terminal", "cancelled")
              const prompt = createInterface({ input: process.stdin, output: process.stderr })
              try {
                const answer = await prompt.question("Reconnect as " + validated.profile.email + "? [y/N] ")
                if (!/^y(es)?$/i.test(answer.trim())) throw new AccountError("Kilo reconnect was cancelled", "cancelled")
              } finally {
                prompt.close()
              }
            }
            return { result: validated.profile.email, subject: grant.sub }
          },
          true,
        )
        if (reconnect) removeLegacyKiloAuth()
        console.log(reconnect ? "Reconnected the Kilo personal account" : "Signed in to the Kilo personal account")
        return 0
      }
      const record = await store.read(signal)
      if (record?.phase === "revoking" || record?.phase === "verifying")
        throw new AccountError(
          "Kilo sign-out is pending; run " + binary + " account logout again",
          "revocation_pending",
        )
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
