import type { Effect } from "effect"
import type { Model } from "@opencode/schema/model"

/**
 * The settings key that binds a managed Gateway model to the account version it was published for. It travels with
 * the selected model so a turn prepared under one account can never be sent with another account's bearer.
 */
export const ACCOUNT_VERSION_SETTING = "kiloManagedAccountVersion"

export function accountVersion(settings: Readonly<Record<string, unknown>> | undefined) {
  const value = settings?.[ACCOUNT_VERSION_SETTING]
  return typeof value === "string" && value.length > 0 ? value : undefined
}

export type Outbound = {
  request: Request
  headers: Headers
  /** Body changes already materialized before the final account fence; send these bytes as-is. */
  body?: Uint8Array
  /** A 401/403 from the Gateway; evicts the exact refused bearer for the next request. */
  refused?: (status: number) => Effect.Effect<void>
}
export type Prepare = (model: Model.Ref, request: Request, accountVersion?: string) => Effect.Effect<Outbound>
const senders = new Map<string, Prepare>()

export function register(directory: string, prepare: Prepare): () => void {
  senders.set(directory, prepare)
  return () => {
    if (senders.get(directory) === prepare) senders.delete(directory)
  }
}

export function lookup(directory: string, providerID: string): Prepare | undefined {
  return providerID === "kilo" ? senders.get(directory) : undefined
}
