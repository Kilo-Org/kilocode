import { loginFlow, openAccountBrowser } from "./browser"
import { createInterface } from "node:readline/promises"
import { z } from "zod"
import { AccountError } from "./uts"
import { enroll, localAccount, revokeAccount, selectPolicyOrganization } from "./local"
import { legacyKiloPresent, removeLegacyKiloAuth } from "./legacy"

export async function runAccount(args: string[], binary: string): Promise<number> {
  const [command, action, option, ...rest] = args
  const usage = "Usage: " + binary + " account login [--device] | select-organization <id> | status | profile | logout"
  const org = action === "select-organization" ? z.uuid().safeParse(option).data?.toLowerCase() : undefined
  if (command === "account" && (action === "--help" || action === "-h") && option === undefined) {
    console.log(usage)
    return 0
  }
  if (
    command !== "account" ||
    !action ||
    !["login", "select-organization", "status", "profile", "logout"].includes(action) ||
    rest.length ||
    (action === "select-organization" ? !org : option !== undefined && (action !== "login" || option !== "--device"))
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
      if (org) {
        await selectPolicyOrganization(
          store,
          oauth,
          org,
          () => console.log("Complete organization selection in your browser."),
          openAccountBrowser,
          signal,
        )
        console.log("Selected Kilo organization " + org)
        return 0
      }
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
        if (reconnect) {
          const owning = store.version()
          const current = await store.read(signal)
          if (current?.phase === "active") {
            // An earlier reconnect committed the managed account but could not retire the old credential. Retire it
            // only after the issuer still proves this grant active and this read still owns the account; otherwise the
            // remaining credential belongs to a state the user must sign out of, not one success can erase.
            if (!(await oauth.status(current.grant, signal)))
              throw new AccountError(
                "Kilo sign-in is inactive; run " +
                  binary +
                  " account logout before signing in again",
                "inactive",
              )
            if (store.version() === owning) {
              if (!removeLegacyKiloAuth()) {
                console.error(
                  "The Kilo personal account is active, but the old Kilo credential could not be removed. " +
                    "Run `" +
                    binary +
                    " account login` again to retry.",
                )
                return 1
              }
              console.log("Signed in to the Kilo personal account")
              return 0
            }
          }
        }
        // Only a reconnect compares identities; an ordinary standalone sign-in publishes the account the user
        // just authenticated, including after a sign-out that switched accounts.
        const prior = reconnect ? store.verifiedSubject() : null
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
            if (reconnect) {
              if (prior !== null && grant.sub !== prior)
                throw new AccountError(
                  "That Kilo account does not match the account saved on this device. Sign out first to switch accounts.",
                  "account_mismatch",
                )
              if (prior === null) {
                if (!process.stdin.isTTY)
                  throw new AccountError("Approve the Kilo account in an interactive terminal", "cancelled")
                const prompt = createInterface({ input: process.stdin, output: process.stderr })
                // A terminal Ctrl+C is delivered to readline, not the process, so it aborts the enrollment itself.
                // The question's signal then rejects and the shared cancellation cleanup releases the held grant.
                prompt.on("SIGINT", abort)
                try {
                  const answer = await prompt.question("Reconnect as " + validated.profile.email + "? [y/N] ", {
                    signal,
                  })
                  if (!/^y(es)?$/i.test(answer.trim()))
                    throw new AccountError("Kilo reconnect was cancelled", "cancelled")
                } finally {
                  prompt.off("SIGINT", abort)
                  prompt.close()
                }
              }
            }
            return { result: validated.profile.email, subject: grant.sub }
          },
          true,
        )
        if (reconnect && !removeLegacyKiloAuth()) {
          // The grant is already committed: report the leftover credential separately so the command can retry it.
          console.error(
            "The Kilo personal account is active, but the old Kilo credential could not be removed. " +
              "Run `" +
              binary +
              " account login` again to retry.",
          )
        }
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
