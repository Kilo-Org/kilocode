// KILO_API_KEY behind the managed account surface. When the key is set, the controller the host injects answers as
// one signed-in account authenticated by the key, so the managed Gateway plugin serves its catalog and inference
// without ever reading the managed grant. Decided once per process: a set key hides the managed login entirely and
// never falls back to it. Same behaviour as the v1 CLI (`kilocode/provider/static-key.ts` on `main`).
import { KiloHeaders, KiloStaticKey } from "@kilocode/gateway-core"
import { createHash } from "node:crypto"
import { environment, managedGatewayBase } from "./uts"
import { ManagedAccountError, type ManagedAccount, type ManagedStatusSnapshot } from "./managed-shared"

/** What the plugin may know about the key: its kind and the messages naming it, never its value. */
export type StaticKeyInfo = {
  readonly kind: "key" | "proxy" | "legacy" | "invalid"
  /** The local refusal of a legacy or invalid key. */
  readonly refused?: string
  /** The message for a gateway refusal of the key, with the server's reason sanitized and the key redacted. */
  readonly rejected: (reason?: string) => string
}

export type StaticKeyAccount = ManagedAccount & { readonly staticKey?: StaticKeyInfo }

/** The key as this process resolves it, against the gateway the managed login would use. */
export function resolveStaticKey(env: Readonly<Record<string, string | undefined>> = process.env) {
  const stage = environment(env.KILO_CLI_UTS_ENVIRONMENT)
  return KiloStaticKey.resolve(env, { managed: managedGatewayBase(stage, env), development: stage === "development" })
}

// Gateway, key (by hash, never by value) and organization: any change makes a selected model stale.
function stamp(key: KiloStaticKey.Active, organization: string) {
  return "static:" + createHash("sha256").update(JSON.stringify([key.base, key.value, organization])).digest("base64url")
}

function unavailable(): never {
  throw new ManagedAccountError("not_available_in_this_mode")
}

export function withStaticKey(account: ManagedAccount): StaticKeyAccount {
  const resolved = resolveStaticKey()
  if (resolved.kind === "none") return account
  const info: StaticKeyInfo = {
    kind: resolved.kind,
    ...(resolved.kind === "legacy" || resolved.kind === "invalid" ? { refused: KiloStaticKey.messages[resolved.kind] } : {}),
    rejected: (reason) => KiloStaticKey.messages.rejected(resolved.value, reason),
  }
  const refusal = async (): Promise<never> => unavailable()
  const base = resolved.kind === "key" || resolved.kind === "proxy" ? resolved.base : undefined
  const organization = process.env.KILO_ORG_ID?.trim() ?? ""
  const version = resolved.kind === "key" || resolved.kind === "proxy" ? stamp(resolved, organization) : undefined
  const snapshot = (): ManagedStatusSnapshot =>
    version === undefined
      ? { state: "failed", reason: "denied", organizationID: null }
      : {
          state: "signed_in",
          displayName: `KILO_API_KEY (${KiloStaticKey.mask(resolved.value)})`,
          version,
          identity: version,
          organizationID: null,
        }

  // Proves the request is for this key's catalog and gateway, then makes the key its only credential.
  const authorize = (accountVersion: string, request: Request) => {
    if (info.refused) throw new Error(info.refused)
    if (accountVersion !== version || base === undefined) throw new ManagedAccountError("inactive")
    // The key and organization that built the catalog must still be the ones in the environment.
    const live = resolveStaticKey()
    if (
      (live.kind !== "key" && live.kind !== "proxy") ||
      stamp(live, process.env.KILO_ORG_ID?.trim() ?? "") !== version
    )
      throw new Error("KILO_API_KEY or KILO_ORG_ID changed since this model was selected. Select the model again.")
    const target = new URL(request.url)
    const pinned = new URL(`${base}/`)
    if (target.origin !== pinned.origin || !target.pathname.startsWith(pinned.pathname))
      throw new Error("Kilo Gateway request targeted an unexpected endpoint.")
    // SDK placeholders (`x-api-key: anonymous`) and every other credential header leave the request.
    for (const name of ["x-api-key", "proxy-authorization", "cookie", KiloHeaders.HEADER_ORGANIZATION])
      request.headers.delete(name)
    request.headers.set("authorization", `Bearer ${resolved.value}`)
    if (organization) request.headers.set(KiloHeaders.HEADER_ORGANIZATION, organization)
  }

  return {
    ...account,
    staticKey: info,
    authorize: refusal,
    reconnect: refusal,
    status: async () => {
      const current = snapshot()
      if (current.state === "signed_in") return { state: "signed_in", displayName: current.displayName, version: current.version }
      return { state: "failed", reason: "denied" }
    },
    statusSnapshot: async () => snapshot(),
    profile: refusal,
    balance: refusal,
    sessionSyncPolicy: refusal,
    gatewayBase: () => base ?? account.gatewayBase(),
    managedGatewayBase: () => base ?? account.managedGatewayBase(),
    organizationRequired: () => false,
    authorizeGateway: async (accountVersion, request) => {
      authorize(accountVersion, request)
      return { refuse: async () => {} }
    },
    gatewayFetch: async (accountVersion, url, init) => {
      const request = new Request(url, init)
      authorize(accountVersion, request)
      return fetch(request, { redirect: "error" })
    },
    organization: async () => null,
    verifiedOrganization: async () => null,
    organizations: refusal,
    setOrganization: refusal,
    startOrganization: refusal,
    completeOrganization: refusal,
    cancelOrganization: () => {},
    policyToken: refusal,
    autoRoutingToken: refusal,
    autoRoutingFetch: refusal,
    autoRouting: refusal,
    retryLegacyCleanup: refusal,
    logout: refusal,
  }
}
