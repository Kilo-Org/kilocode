// Kilo: `auth list` as upstream, plus the signed-in managed (UTS) Kilo account. That account lives in the local
// account store, not in the server's credential list, so upstream alone reported "No authenticated integrations"
// while Kilo was signed in. The store read is local only: no network, and no grant or token leaves it.
import type { IntegrationInfo } from "@opencode/client"
import { Commands } from "@opencode/cli/commands/commands"
import { createClient, loadIntegrations } from "@opencode/cli/commands/handlers/auth/shared"
import { Runtime } from "@opencode/cli/framework/runtime"
import { errorMessage } from "@opencode/cli/util/error"
import { Effect } from "effect"
import { EOL } from "node:os"
import { accountLocation } from "../account/location"
import { accountMetadata, withAccountStore } from "../account/store"
import type { Environment } from "../account/uts"
import { KiloStaticKey } from "@kilocode/gateway-core"
import { resolveStaticKey } from "../account/static-key"

/** The signed-in managed account: its selected organization, or `null` for the personal account. */
export type ManagedAccountEntry = { organizationID: string | null }

/** The active managed account in the local store, or `undefined` when signed out, pending, or unreadable. */
export async function readManagedAccount(
  dir: string,
  env: Environment,
  signal: AbortSignal,
): Promise<ManagedAccountEntry | undefined> {
  // The metadata read never creates the store or opens a keyring: a machine that never signed in stays untouched.
  if ((await accountMetadata(dir, env)).handle === null) return undefined
  const record = await withAccountStore(dir, env, (store) => store.read(signal))
  return record?.phase === "active" ? { organizationID: record.policy?.org ?? null } : undefined
}

function managedLabel(account: ManagedAccountEntry, key?: KiloStaticKey.Active) {
  const label =
    account.organizationID === null
      ? "managed account (personal)"
      : "managed account (organization " + account.organizationID + ")"
  // KILO_API_KEY takes precedence over the saved login for the whole process.
  return key ? "Not in use: " + label : label
}

/** The active KILO_API_KEY as a listing entry: masked, never the value. */
function keyConnection(key: KiloStaticKey.Active) {
  const value = KiloStaticKey.mask(key.value)
  return key.kind === "key"
    ? { type: "key" as const, label: "Using: " + value, value, keyType: key.type }
    : { type: "key" as const, label: `Using: ${value} (${URL.parse(key.base)?.host ?? "custom endpoint"})`, value }
}

/** The `--format json` listing: upstream's entries, with the managed account under the `kilo` integration. */
export function listJson(
  integrations: readonly IntegrationInfo[],
  account: ManagedAccountEntry | undefined,
  key?: KiloStaticKey.Active,
) {
  const kilo = [
    ...(key ? [keyConnection(key)] : []),
    ...(account
      ? [{ type: "managed" as const, label: managedLabel(account, key), organizationID: account.organizationID }]
      : []),
  ]
  const entries = integrations.map((integration) => ({
    id: integration.id,
    name: integration.name,
    connections: integration.id === "kilo" ? [...integration.connections, ...kilo] : integration.connections,
  }))
  if (kilo.length === 0 || entries.some((entry) => entry.id === "kilo")) return entries
  return [...entries, { id: "kilo", name: "Kilo", connections: kilo }]
}

/** The text listing exactly as upstream, plus one `Kilo  managed account (...)  managed` row when signed in. */
export function listText(
  integrations: readonly IntegrationInfo[],
  account: ManagedAccountEntry | undefined,
  key?: KiloStaticKey.Active,
) {
  const rows = integrations.flatMap((integration) =>
    integration.connections.map((connection) => ({
      integration: integration.name,
      source: connection.type === "credential" ? connection.label : connection.name,
      type: connection.type === "credential" ? "stored" : "environment",
    })),
  )
  if (key) rows.push({ integration: "Kilo", source: keyConnection(key).label, type: "key" })
  if (account) rows.push({ integration: "Kilo", source: managedLabel(account, key), type: "managed" })
  if (rows.length === 0) return "No authenticated integrations"
  const width = Math.max(...rows.map((row) => row.integration.length)) + 2
  const sourceWidth = account || key ? Math.max(28, ...rows.map((row) => row.source.length + 2)) : 28
  return rows.map((row) => row.integration.padEnd(width) + row.source.padEnd(sourceWidth) + row.type).join(EOL)
}

/** Reads the active managed account for the handler; an invalid environment or unreadable store degrades to undefined. */
export const readActiveManagedAccount = () =>
  Effect.tryPromise((signal) => {
    const { dir, env } = accountLocation()
    return readManagedAccount(dir, env, signal)
  }).pipe(Effect.orElseSucceed(() => undefined))

const list = Effect.fn("cli.auth.list")(function* (input: Runtime.Input<typeof Commands.commands.auth.commands.list>) {
  const client = yield* createClient()
  const integrations = (yield* loadIntegrations(client)).filter((integration) => integration.connections.length > 0)
  const account = yield* readActiveManagedAccount()
  const resolved = resolveStaticKey()
  // A refused key is the answer on its own, as in `account status`.
  if (resolved.kind === "legacy" || resolved.kind === "invalid") {
    process.stderr.write(KiloStaticKey.messages[resolved.kind] + EOL)
    process.exitCode = 1
    return
  }
  const key = resolved.kind === "none" ? undefined : resolved
  if (input.format === "json") {
    process.stdout.write(JSON.stringify(listJson(integrations, account, key), null, 2) + EOL)
    return
  }
  process.stdout.write(listText(integrations, account, key) + EOL)
})

export default Runtime.handler(Commands.commands.auth.commands.list, (input) =>
  list(input).pipe(
    Effect.catch((error) =>
      Effect.sync(() => {
        process.stderr.write(errorMessage(error) + EOL)
        process.exitCode = 1
      }),
    ),
  ),
)
