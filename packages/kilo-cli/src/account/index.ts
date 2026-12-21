import { generateKeyPairSync } from "node:crypto"
import { createInterface } from "node:readline/promises"
import { z } from "zod"
import { loginFlow, openAccountBrowser } from "./browser"
import { AccountError, client, type Grant, type PolicyGrant } from "./uts"
import { canonicalLegacyDatabase, cleanupLegacyDatabase, readLegacyCleanup, selectLegacyDatabase } from "./legacy"
import { accountLocation } from "./location"
import {
  createManagedAccount,
  ManagedAccountError,
  type ManagedOrganizationInteraction,
  type ManagedSetOrganizationResult,
} from "./managed"
import { runAccountStatus } from "./status"
import { loginOutcome, type LoginOutcome } from "./managed-organization"
import { withAccountStore, type LegacyCleanup } from "./store"
import type { Challenge } from "./uts-loopback"

const ACTIONS = ["login", "select-organization", "status", "profile", "balance", "models", "logout"] as const
type AccountAction = (typeof ACTIONS)[number]
type ParsedArgs =
  | { kind: "help" }
  | { kind: "invalid" }
  | {
      kind: "run"
      action: AccountAction
      option: string | undefined
      org: string | undefined
      personal: boolean
      device: boolean
    }

function usageFor(binary: string) {
  return (
    "Usage: " +
    binary +
    " account login [--device] | select-organization <id>|personal [--device] | status | profile | balance | models | logout"
  )
}

function validOption(action: string, option: string | undefined, org: string | undefined, personal: boolean) {
  if (action === "select-organization") return Boolean(org || personal)
  return option === undefined || (action === "login" && option === "--device")
}

function parseAccountArgs(args: string[]): ParsedArgs {
  const [command, rawAction, option, ...rest] = args
  if (command === "account" && (rawAction === "--help" || rawAction === "-h") && option === undefined)
    return { kind: "help" }
  const action = ACTIONS.find((item) => item === rawAction)
  const personal = action === "select-organization" && option === "personal"
  const org = action === "select-organization" ? z.uuid().safeParse(option).data?.toLowerCase() : undefined
  // `select-organization <id> --device` asks for the device flow; `login --device` carries it as its option.
  const selectDevice = action === "select-organization" && rest.length === 1 && rest[0] === "--device"
  if (command !== "account" || !action || (rest.length && !selectDevice)) return { kind: "invalid" }
  if (!validOption(action, option, org, personal)) return { kind: "invalid" }
  return { kind: "run", action, option, org, personal, device: selectDevice || option === "--device" }
}

/** Whether an interactive login and its chained organization authorization should run in device mode. */
export function loginUsesDevice(
  device: boolean,
  tty: boolean,
  platform = process.platform,
  env: Readonly<NodeJS.ProcessEnv> = process.env,
) {
  return loginFlow(device, tty, platform, env) === "device"
}

/** The device-flow prompt of an organization authorization, or the browser notice. */
function showOrganizationChallenge(challenge: Challenge) {
  console.log(
    challenge.kind === "device"
      ? "Open " + (challenge.completeUrl ?? challenge.url) + " and enter code: " + challenge.code
      : "Complete organization selection in your browser.",
  )
}

/**
 * After a fresh interactive login: an organization that needs SSO is authorized right away with the login's flow.
 * The personal grant is already saved, so a cancelled or refused authorization keeps it signed in and names the
 * command that finishes the switch. Without a default organization, the available ones are listed.
 */
export async function finishLogin(
  outcome: LoginOutcome,
  input: { binary: string; device: boolean; signal: AbortSignal; managed: () => OrganizationSelector },
) {
  const select = (id: string) =>
    input.binary + " account select-organization " + id + (input.device ? " --device" : "")
  const pending = outcome.interactionRequired
  if (outcome.policy) {
    const name = outcome.organizations.find((item) => item.id === outcome.policy?.org)?.name
    console.log("Signed in to Kilo organization " + (name ?? outcome.policy.org))
    return 0
  }
  if (!pending) {
    if (!outcome.organizations.length) {
      console.log("Signed in to Kilo")
      return 0
    }
    console.log("Signed in to the Kilo personal account")
    const listed = outcome.organizations.map((item) => (item.name ? item.name + " (" + item.id + ")" : item.id))
    console.log("Available Kilo organizations: " + listed.join(", ") + ". Run " + select("<id>") + " to switch.")
    return 0
  }
  const label = pending.name ?? pending.org
  if (!pending.required) console.log("Signed in to the Kilo personal account")
  console.log("Authorizing Kilo organization " + label + "...")
  try {
    await input.managed().setOrganization(pending.org, input.signal, undefined, {
      flow: input.device ? "device" : "auto",
      display: showOrganizationChallenge,
      open: openAccountBrowser,
    })
  } catch (error) {
    const why = error instanceof ManagedAccountError ? " (" + error.reason + ")" : ""
    const remainder = pending.required
      ? ". The account stays signed in without an active organization; run "
      : ". The personal account stays signed in; run "
    console.error(
      "Kilo organization " +
        label +
        (pending.required ? ", which this account requires," : "") +
        " was not authorized" +
        why +
        remainder +
        select(pending.org) +
        " to finish.",
    )
    return pending.required ? 1 : 0
  }
  console.log("Signed in to Kilo organization " + label)
  return 0
}

function reportAccountError(error: unknown, binary: string, cancelled: boolean) {
  if (cancelled) {
    console.error("Kilo account operation cancelled")
    return
  }
  if (error instanceof ManagedAccountError) {
    console.error(managedErrorMessage(error, binary))
    return
  }
  if (error instanceof AccountError) {
    console.error(error.message)
    return
  }
  console.error("Kilo account operation failed; check the connection and account store, then retry.")
}

function managedErrorMessage(error: ManagedAccountError, binary: string) {
  if (error.reason === "inactive") return "Sign in to your Kilo account before selecting an organization"
  if (error.reason === "revocation_pending")
    return "Kilo organization revocation is pending; run " + binary + " account logout"
  return "Kilo organization selection failed (" + error.reason + ")"
}

/** The one managed-account operation the standalone command runs, injectable so a test owns the store. */
export interface OrganizationSelector {
  readonly setOrganization: (
    organization: string | null,
    signal?: AbortSignal,
    expectedVersion?: string,
    interaction?: ManagedOrganizationInteraction,
  ) => Promise<ManagedSetOrganizationResult>
}

export interface AccountServices {
  readonly createManagedAccount?: () => OrganizationSelector
}

export async function runAccount(args: string[], binary: string, services: AccountServices = {}): Promise<number> {
  const usage = usageFor(binary)
  const parsed = parseAccountArgs(args)
  if (parsed.kind === "help") {
    console.log(usage)
    return 0
  }
  if (parsed.kind === "invalid") {
    console.error(usage)
    return 1
  }
  const { action, org, device } = parsed
  const cancel = new AbortController()
  const abort = () => cancel.abort()
  process.once("SIGINT", abort)
  process.once("SIGTERM", abort)
  try {
    const { signal } = cancel
    if (action === "select-organization") {
      const managed = (services.createManagedAccount ?? createManagedAccount)()
      const result = await managed.setOrganization(org ?? null, signal, undefined, {
        // Without a browser the selection falls back to the device flow: print where to enter its code.
        flow: device ? "device" : "auto",
        display: showOrganizationChallenge,
        open: openAccountBrowser,
      })
      console.log(org ? "Selected Kilo organization " + org : "Selected Kilo personal account")
      // The selection committed durably even when retiring the previous grant is still pending: say so instead
      // of hiding it, and name the command that retries the revocation.
      if (result.revocationPending)
        console.error(
          "The organization switched, but the previous organization grant could not be revoked; run " +
            binary +
            " account logout to retry the revocation",
        )
      return 0
    }
    const { dir, env } = accountLocation()
    const oauth = client(env)
    if (action === "status") return await runAccountStatus({ dir, env, oauth, binary, signal })
    const database = action === "login" ? await selectLegacyDatabase() : undefined
    let login: LoginOutcome | undefined
    const deviceLogin = loginUsesDevice(device, Boolean(process.stdin.isTTY && process.stdout.isTTY))
    const flow = deviceLogin ? "device" : "browser"
    const code = await withAccountStore(dir, env, async (store) => {
      const record = await store.read(signal)
      if (action === "logout") return signOut()
      if (record?.phase === "verifying")
        throw new AccountError("A Kilo sign-in is pending revocation; run " + binary + " account logout")
      if (record?.phase === "revoking" || (!record && (await store.metadata()).revoking))
        throw new AccountError("Kilo sign-out is pending; run " + binary + " account logout again")
      if (action === "login") return record?.phase === "active" ? alreadySignedIn(record.grant) : signIn()
      const active = record?.phase === "active" ? record : undefined
      if (!active) throw new AccountError("Not signed in to the Kilo personal account")
      const payload = JSON.stringify(await readPayload(active))
      const written = Promise.withResolvers<void>()
      process.stdout.write(payload + "\n", (error) => (error ? written.reject(error) : written.resolve()))
      await written.promise
      return 0

      async function readPayload(current: { grant: Grant; policy?: PolicyGrant }) {
        const selectedOrg = current.policy?.org
        if (action === "balance") return oauth.balance(current.grant, signal)
        if (action === "models") return oauth.models(current.grant, signal, selectedOrg)
        return oauth.profile(current.grant, signal)
      }

      async function signOut() {
        if (!record) {
          await drainPolicies(undefined)
          await store.clear(signal)
        } else if (record.phase === "enrolling") {
          await drainPolicies(undefined)
          await store.clear(signal, "enrollment_abandoned")
        } else {
          if (record.phase === "active" && record.policy && !store.rememberedOrganization(record.grant.sub))
            store.rememberAccountOrganization(record.grant.sub, record.policy.org)
          const refresh = record.phase === "revoking" ? record.refresh : record.grant.refresh
          // A silent live policy shares the primary refresh revoked below; never revoke it twice.
          const livePolicy = record.phase === "active" || record.phase === "revoking" ? record.policy : undefined
          const policy = livePolicy?.refresh !== refresh ? livePolicy : undefined
          if (record.phase !== "revoking")
            await store.write({ phase: "revoking", refresh, ...(policy ? { policy } : {}) }, signal)
          await oauth.revoke(refresh, signal)
          await drainPolicies(policy)
          await store.clear(signal, "issuer_revoked")
        }
        console.log("Signed out of the Kilo personal account")
        return 0
      }

      async function drainPolicies(fallback: PolicyGrant | undefined) {
        const pending = await store.policyRevocations(signal, { fallback })
        let failed = pending.failed
        for (const { refresh, sid } of pending.grants) {
          try {
            await oauth.revoke(refresh, signal)
            oauth.forget(refresh)
            await store.acknowledgePolicy(sid)
          } catch {
            failed = true
          }
        }
        if (failed || pending.recovery !== "complete")
          throw new AccountError("Kilo organization revocation is pending; run " + binary + " account logout again")
      }

      function requireConfirmationTerminal() {
        if (!process.stdin.isTTY || !process.stdout.isTTY)
          throw new AccountError("Reconnect to Kilo in an interactive terminal to confirm the verified account.")
      }

      async function confirmLegacy(email: string) {
        requireConfirmationTerminal()
        const input = createInterface({ input: process.stdin, output: process.stdout })
        try {
          const answer = await input.question(
            "Reconnect to the verified Kilo account " + JSON.stringify(email) + "? [y/N] ",
            { signal },
          )
          if (answer.trim().toLowerCase() !== "y") throw new AccountError("Kilo reconnect cancelled")
        } finally {
          input.close()
        }
      }

      async function alreadySignedIn(grant: Parameters<typeof oauth.profile>[0]) {
        const pending = (await store.metadata()).legacyCleanup
        if (pending) {
          if (!database || (await canonicalLegacyDatabase(database)) !== pending.database)
            throw new AccountError(
              "Kilo is signed in. Retry account login in the profile where you started reconnecting to finish cleanup.",
            )
          if (!(await finishCleanup(pending))) return 1
        } else {
          const cleanup = await readLegacyCleanup(database)
          if (cleanup) {
            requireConfirmationTerminal()
            await confirmLegacy((await oauth.profile(grant, signal)).email)
            if (!(await finishCleanup(cleanup))) return 1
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
          console.error(
            "Kilo is signed in, but the legacy credentials could not be removed; retry account login interactively.",
          )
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
        if (expected === null && (await readLegacyCleanup(database))) requireConfirmationTerminal()
        const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
          .privateKey.export({ type: "pkcs8", format: "der" })
          .toString("base64url")
        await store.write({ phase: "enrolling", key }, signal)
        const grant = await oauth
          .acquire(
            flow,
            key,
            (challenge) => {
              if (challenge.kind === "browser") console.log("Open " + challenge.url)
              else console.log("Open " + challenge.url + "\nEnter code: " + challenge.code)
            },
            openAccountBrowser,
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
          const preferred = store.rememberedOrganization(grant.sub)?.org
          login = await loginOutcome(oauth, grant, signal, preferred)
          await store.write({ phase: "active", grant, policy: login.policy }, signal, cleanup)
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
        if (cleanup && !(await finishCleanup(cleanup))) return 1
        return 0
      }
    })
    // The store is released: an SSO organization's authorization runs through the managed account, never nested.
    if (code !== 0 || !login) return code
    const managed = services.createManagedAccount ?? createManagedAccount
    return await finishLogin(login, { binary, device: deviceLogin, signal, managed })
  } catch (error) {
    reportAccountError(error, binary, cancel.signal.aborted)
    return 1
  } finally {
    process.removeListener("SIGINT", abort)
    process.removeListener("SIGTERM", abort)
  }
}
