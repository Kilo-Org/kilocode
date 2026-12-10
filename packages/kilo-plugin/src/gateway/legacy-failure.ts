// The legacy Gateway handlers answer one message for two closed failures. The failure name cannot be a union value
// at the call site: the `failed` variant carries a `committed` payload, so each literal name must be produced on its
// own branch.
import { KiloGatewayRpc } from "@opencode/schema/kilocode/gateway"
import type { ErrorFactory, HandlerError } from "@opencode/schema/rpc"

type Profile = (typeof KiloGatewayRpc.Definition)["methods"]["profile"]
type Selection = (typeof KiloGatewayRpc.Definition)["methods"]["organization.set"]

export function profileFailure(
  context: { readonly error: ErrorFactory<Profile> },
  error: { readonly message: string; readonly reason: { readonly kind: string } },
): HandlerError<Profile> {
  return error.reason.kind === "unauthorized"
    ? context.error("unauthorized", error.message)
    : context.error("failed", error.message)
}

export function selectionFailure(
  context: { readonly error: ErrorFactory<Selection> },
  error: { readonly message: string; readonly reason: { readonly kind: string } },
): HandlerError<Selection> {
  return error.reason.kind === "unauthorized"
    ? context.error("unauthorized", error.message)
    : context.error("failed", error.message)
}
