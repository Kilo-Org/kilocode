import {
  environment,
  managedAutoRoutingBase,
  type AutoRoutingPurpose,
} from "./uts"
import type { AccountMetadata } from "./store"
import {
  ManagedAccountError,
  type AccountClient,
  type ActiveAccount,
  type Attempt,
  type CachedAccount,
  type ManagedPolicyToken,
} from "./managed-shared"

export interface GatewayDeps {
  active(signal: AbortSignal, owner: Attempt, version: number): Promise<ActiveAccount>
  activeOwner(signal: AbortSignal): Attempt
  assertOwner(owner: Attempt, version: number): void
  durableFence(handle: string, owner: Attempt, version: number): Promise<void>
  evictInactive(error: unknown, oauth: AccountClient, refresh: string, handle: string): Promise<void>
  normalize(error: unknown, signal: AbortSignal): ManagedAccountError
  generation(): number
  getCached(): CachedAccount | undefined
  setCached(value: CachedAccount | undefined): void
  cachedFor(live: AccountMetadata): CachedAccount | undefined
  handle(): Promise<AccountMetadata>
}

const WORKER_PURPOSES: readonly AutoRoutingPurpose[] = ["decide", "evalPlan", "evalCase", "evalResult"]

export function createGatewayActions(deps: GatewayDeps) {
  async function versionedAccount(accountVersion: string, signal: AbortSignal) {
    const owner = deps.activeOwner(signal)
    const version = deps.generation()
    const live = await deps.handle()
    deps.assertOwner(owner, version)
    if (live.revoking || live.handle === null) throw new ManagedAccountError("inactive")
    const account = deps.cachedFor(live) ?? (await deps.active(signal, owner, version))
    if (account.accountVersion !== accountVersion) throw new ManagedAccountError("inactive")
    return { account, owner, version }
  }

  function remember(account: ActiveAccount) {
    if (deps.getCached()?.handle !== account.handle) deps.setCached(account)
  }

  async function policyToken(signal?: AbortSignal, options?: { fresh?: boolean }): Promise<ManagedPolicyToken> {
    const sig = signal ?? AbortSignal.timeout(30_000)
    try {
      const owner = deps.activeOwner(sig)
      const version = deps.generation()
      const observed = deps.getCached()
      const live = await deps.handle()
      deps.assertOwner(owner, version)
      if (live.revoking || live.handle === null) throw new ManagedAccountError("inactive")
      const warm =
        observed !== undefined && observed === deps.getCached() && observed.handle === live.handle
          ? observed
          : undefined
      const account = warm ?? (await deps.active(sig, owner, version))
      const policy = account.policy
      if (!policy) throw new ManagedAccountError("not_available_in_this_mode")
      const mint = account.oauth.policyToken ?? account.oauth.policy
      if (!mint) throw new ManagedAccountError("not_available_in_this_mode")
      // A silent grant shares the primary refresh: prime its org-scoped access token (a no-op when already
      // minted in this process) so a restart never refreshes it into a personal token.
      if (policy.refresh === account.grant.refresh && account.oauth.silentPolicy)
        await account.oauth.silentPolicy(policy.org, account.grant, sig)
      const token = await mint(policy, sig, options).catch(async (error: unknown) => {
        await deps.evictInactive(error, account.oauth, policy.refresh, account.handle)
        throw error
      })
      await deps.durableFence(account.handle, owner, version)
      deps.assertOwner(owner, version)
      remember(account)
      return { ...token, organization: policy.org, accountVersion: account.accountVersion }
    } catch (error) {
      throw deps.normalize(error, sig)
    }
  }

  async function autoRoutingToken(accountVersion: string, purpose: AutoRoutingPurpose, signal?: AbortSignal) {
    const sig = signal ?? AbortSignal.timeout(30_000)
    try {
      const { account, owner, version } = await versionedAccount(accountVersion, sig)
      if (account.policy) throw new ManagedAccountError("not_available_in_this_mode")
      if (
        WORKER_PURPOSES.includes(purpose) &&
        managedAutoRoutingBase(environment(process.env.KILO_CLI_UTS_ENVIRONMENT)) === undefined
      )
        throw new ManagedAccountError("not_available_in_this_mode")
      if (!account.oauth.autoRoutingToken) throw new ManagedAccountError("not_available_in_this_mode")
      const token = await account.oauth.autoRoutingToken(account.grant, purpose, sig).catch(async (error: unknown) => {
        await deps.evictInactive(error, account.oauth, account.grant.refresh, account.handle)
        throw error
      })
      await deps.durableFence(account.handle, owner, version)
      deps.assertOwner(owner, version)
      remember(account)
      return { ...token, accountVersion }
    } catch (error) {
      throw deps.normalize(error, sig)
    }
  }

  async function autoRoutingFetch(accountVersion: string, url: string, init: RequestInit): Promise<Response> {
    const signal = init.signal ?? AbortSignal.timeout(30_000)
    try {
      const { account, owner, version } = await versionedAccount(accountVersion, signal)
      // Organization-scoped custom auto routing is not available in this account mode (v1 serve.ts).
      if (account.policy) throw new ManagedAccountError("not_available_in_this_mode")
      if (!account.oauth.autoRouting) throw new ManagedAccountError("not_available_in_this_mode")
      const response = await account.oauth
        .autoRouting(account.grant, url, init, signal, () => deps.durableFence(account.handle, owner, version))
        .catch(async (error: unknown) => {
          await deps.evictInactive(error, account.oauth, account.grant.refresh, account.handle)
          throw error
        })
      remember(account)
      return response
    } catch (error) {
      throw deps.normalize(error, signal)
    }
  }

  async function gatewayFetch(accountVersion: string, url: string, init: RequestInit): Promise<Response> {
    const signal = init.signal ?? AbortSignal.timeout(300_000)
    try {
      const { account, owner, version } = await versionedAccount(accountVersion, signal)
      if (!account.oauth.gateway) throw new ManagedAccountError("not_available_in_this_mode")
      // Only the version-checked account selection can route the authenticated Gateway request.
      const headers = new Headers(init.headers)
      if (account.policy) headers.set("X-KILOCODE-ORGANIZATIONID", account.policy.org)
      else headers.delete("X-KILOCODE-ORGANIZATIONID")
      const response = await account.oauth
        .gateway(account.grant, url, { ...init, headers }, signal, () =>
          deps.durableFence(account.handle, owner, version),
        )
        .catch(async (error: unknown) => {
          await deps.evictInactive(error, account.oauth, account.grant.refresh, account.handle)
          throw error
        })
      remember(account)
      return response
    } catch (error) {
      throw deps.normalize(error, signal)
    }
  }

  async function authorizeGateway(accountVersion: string, request: Request, signal: AbortSignal) {
    const owner = deps.activeOwner(signal)
    const version = deps.generation()
    const live = await deps.handle()
    deps.assertOwner(owner, version)
    if (live.revoking || live.handle === null) throw new ManagedAccountError("inactive")
    const account = deps.cachedFor(live) ?? (await deps.active(signal, owner, version))
    if (account.accountVersion !== accountVersion) throw new ManagedAccountError("inactive")
    const { oauth, grant, handle, policy } = account
    const mint = await oauth
      .authorizeGateway(grant, request, signal, () => deps.durableFence(handle, owner, version), policy?.org)
      .catch(async (error: unknown) => {
        await deps.evictInactive(error, oauth, grant.refresh, handle)
        throw error
      })
    if (version === deps.generation() && deps.getCached()?.handle !== handle) deps.setCached(account)
    return {
      refuse: async () => {
        const cached = deps.getCached()
        if (!cached || cached.handle !== handle || cached.accountVersion !== accountVersion) return
        oauth.invalidate?.(grant, mint)
      },
    }
  }

  return { policyToken, autoRoutingToken, autoRoutingFetch, gatewayFetch, authorizeGateway, versionedAccount }
}
