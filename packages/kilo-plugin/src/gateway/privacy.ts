import { KiloRequests } from "@kilocode/gateway-core"
import { Effect } from "effect"

export function dataCollection(hideTraining: boolean): "allow" | "deny" | undefined {
  if (hideTraining || process.env.KILO_DATA_COLLECTION === "deny") return "deny"
  if (process.env.KILO_DATA_COLLECTION === "allow") return "allow"
}

export function visible(model: { mayTrainOnYourPrompts?: boolean }, hideTraining: boolean): boolean {
  return dataCollection(hideTraining) !== "deny" || model.mayTrainOnYourPrompts !== true
}

export const rewrite = (request: Request, hideTraining: boolean) => {
  const collection = dataCollection(hideTraining)
  return Effect.promise(() => KiloRequests.rewriteRequest(request, { dataCollection: collection, strict: collection === "deny" }))
}

export const rewriteBytes = (request: Request, hideTraining: boolean) => {
  const collection = dataCollection(hideTraining)
  return Effect.promise(() => KiloRequests.rewriteRequestBytes(request, { dataCollection: collection, strict: collection === "deny" }))
}
