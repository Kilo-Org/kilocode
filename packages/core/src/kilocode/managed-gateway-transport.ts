import type { Effect } from "effect"
import type { Model } from "@opencode/schema/model"

type Outbound = { request: Request; headers: Headers }
type Prepare = (model: Model.Ref, request: Request) => Effect.Effect<Outbound>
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
