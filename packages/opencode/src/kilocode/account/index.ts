import { AccountContextError } from "../permission/account-context-wire"
import { loginFlow, openAccountBrowser } from "./browser"
import { z } from "zod"
import { AccountError, type Display } from "./uts"
import {
  enroll,
  localAccount,
  localAccountVersion,
  retireInactiveAccount,
  revokeAccount,
  selectPolicyOrganization,
  verifyOrganizationSelection,
} from "./local"
import { formatOrgLabel, readLocalManagedAccountSummary, runAccountStatus } from "./status"

export async function runAccount(args: string[], binary: string): Promise<number> {
  const [command, action, option, ...rest] = args
  const usage =
    "Usage: " +
    binary +
    " account login [--device] | select-organization <id> [--device] | personal | status | profile | logout"
  const personal =
    (action === "select-organization" && option === "personal") || (action === "personal" && option === undefined)
  const org = action === "select-organization" ? z.uuid().safeParse(option).data?.toLowerCase() : undefined
  const device = action === "select-organization" && org !== undefined && rest.length === 1 && rest[0] === "--device"
  if (command === "account" && (action === "--help" || action === "-h") && option === undefined) {
    console.log(usage)
    return 0
  }
  if (
    command !== "account" ||
    !action ||
    !["login", "select-organization", "personal", "status", "profile", "logout"].includes(action) ||
    (action === "select-organization"
      ? !org && !personal
      : option !== undefined && (action !== "login" || option !== "--device")) ||
    (rest.length !== 0 && !device)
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
    if (org || personal) {
      await selectPolicyOrganization(
        localAccount,
        org ?? null,
        (challenge) => {
          if (challenge.kind === "browser") console.log("Complete organization selection in your browser.")
          else console.log("Open " + challenge.url + "\nEnter code: " + challenge.code)
        },
        openAccountBrowser,
        signal,
        verifyOrganizationSelection(org ?? null, signal),
        org
          ? loginFlow(device, process.stdin.isTTY && process.stdout.isTTY) === "device"
            ? "device"
            : "auto"
          : "browser",
      )
      console.log(org ? "Selected Kilo organization " + org : "Selected Kilo personal account")
      return 0
    }
    if (action === "status") {
      return await runAccountStatus({ run: localAccount, readVersion: localAccountVersion, binary, signal })
    }
    if (action === "login") {
      const flow = loginFlow(option === "--device", process.stdin.isTTY && process.stdout.isTTY)
      const display: Display = (challenge) => {
        if (challenge.kind === "browser") console.log("Open " + challenge.url)
        else console.log("Open " + challenge.url + "\nEnter code: " + challenge.code)
      }
      await retireInactiveAccount(localAccount, signal)
      const { policy, pendingOrganization, organizations } = await localAccount((store, oauth) =>
        enroll(
          store,
          oauth,
          flow,
          display,
          openAccountBrowser,
          signal,
          async (grant) => {
            const validated = await oauth.profile(grant, signal)
            return { result: validated.profile.email, subject: grant.sub }
          },
          true,
          { interactivePolicy: true },
        ),
      )
      if (policy) {
        console.log(`Signed in to Kilo organization ${policy.org}`)
        return 0
      }
      const selectCommand = (id: string) =>
        "`" + binary + " account select-organization " + id + (flow === "device" ? " --device" : "") + "`"
      if (pendingOrganization) {
        // The personal sign-in is committed; the default organization's SSO consent follows in the same flow.
        const { org, name } = pendingOrganization
        console.log(`Authorizing Kilo organization ${formatOrgLabel(org, name)}...`)
        try {
          await selectPolicyOrganization(
            localAccount,
            org,
            display,
            openAccountBrowser,
            signal,
            verifyOrganizationSelection(org, signal),
            flow === "device" ? "device" : "auto",
          )
          console.log(`Signed in to Kilo organization ${org}`)
        } catch (error) {
          const detail =
            error instanceof AccountError || error instanceof AccountContextError
              ? error.message
              : error instanceof Error
                ? error.message
                : String(error)
          const summary = await readLocalManagedAccountSummary()
          if (summary?.state === "active" && summary.organizationId === org) {
            console.log(`Signed in to Kilo organization ${org}`)
            if (!signal.aborted && detail) console.error(detail)
            return 0
          }
          console.log("Signed in to the Kilo personal account")
          if (!signal.aborted && detail) console.error(detail)
          console.error(
            `Kilo organization ${formatOrgLabel(org, name)} is not authorized yet; run ${selectCommand(org)} to use it.`,
          )
        }
        return 0
      }
      console.log("Signed in to the Kilo personal account")
      if (organizations.length > 0) {
        console.log(
          "Available Kilo organizations: " + organizations.map((item) => formatOrgLabel(item.id, item.name)).join(", "),
        )
        console.log(`Run ${selectCommand("<id>")} to use one.`)
      }
      return 0
    }
    return await localAccount(async (store, oauth) => {
      if (action === "logout") {
        const result = await revokeAccount(store, oauth, signal)
        if (result === "local_reset") {
          console.log(
            "Removed the local Kilo account. A missing credential prevented confirmation of all remote revocations.",
          )
        } else {
          console.log("Signed out of the Kilo personal account")
        }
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
      const payload = JSON.stringify((await oauth.profile(grant, signal)).profile)
      const written = Promise.withResolvers<void>()
      process.stdout.write(payload + "\n", (error) => (error ? written.reject(error) : written.resolve()))
      await written.promise
      return 0
    })
  } catch (error) {
    if (cancel.signal.aborted) console.error("Kilo account operation cancelled")
    else if (error instanceof AccountContextError) console.error(error.message)
    else if (error instanceof AccountError) console.error(error.message)
    else console.error("Kilo account operation failed; check the connection and account store, then retry.")
    return 1
  } finally {
    process.removeListener("SIGINT", abort)
    process.removeListener("SIGTERM", abort)
  }
}
