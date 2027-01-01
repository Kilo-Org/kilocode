import type { GaControlId, GaCompatExpectation, GaWireResponseId } from "./ga/types"
import { GA_UPDATE_REQUIRED_MESSAGE } from "./ga/types"
import { wireResponse } from "./ga/wire"

export const GA_COMPAT_CONTROL_IDS: GaControlId[] = ["v1-7.9.0", "v2-prefix"]

function isEmptyPolicy(policy: unknown) {
  return typeof policy === "object" && policy !== null && Object.keys(policy).length === 0
}

/**
 * Pinned schema-1-only reader behavior shared by shipped v1 7.9.0 and the pre-fix v2 contract.
 * The reader checks for a future schema_version before validating the managed envelope, accepts
 * neutral and managed schema v1, and stops managed work with the update-required prompt for v2.
 */
export function classifySchemaOneReader(input: {
  status: number
  body?: Record<string, unknown>
}): GaCompatExpectation {
  if (input.status >= 500) return { outcome: "unavailable", reason: "transport" }
  if (input.status !== 200) return { outcome: "unavailable", reason: "invalid-response" }
  const body = input.body
  const version = body?.schema_version
  if (typeof version === "number" && version > 1) {
    return { outcome: "update-required", message: GA_UPDATE_REQUIRED_MESSAGE }
  }
  if (version !== 1) return { outcome: "unavailable", reason: "invalid-response" }
  if (body?.managed === false) {
    return isEmptyPolicy(body.policy)
      ? { outcome: "neutral" }
      : { outcome: "unavailable", reason: "invalid-response" }
  }
  if (body?.managed !== true) return { outcome: "unavailable", reason: "invalid-response" }
  return { outcome: "managed", empty: isEmptyPolicy(body.policy) }
}

export function classifyCompatControl(control: GaControlId, response: GaWireResponseId): GaCompatExpectation {
  if (control !== "v1-7.9.0" && control !== "v2-prefix") {
    return { outcome: "unavailable", reason: "invalid-response" }
  }
  return classifySchemaOneReader(wireResponse(response))
}
