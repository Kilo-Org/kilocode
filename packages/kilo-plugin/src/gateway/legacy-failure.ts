// The legacy Gateway handlers answer one message for two closed failures. The failure name cannot be a union value
// at the call site: the `failed` variant carries a `committed` payload, so each literal name must be produced on its
// own branch.
import { KiloGatewayRpc } from "@opencode/schema/kilocode/gateway"
import type { RpcHandlers } from "@opencode/plugin/effect/rpc"
import type { ErrorFactory, HandlerError } from "@opencode/schema/rpc"
import { Effect } from "effect"

type Profile = (typeof KiloGatewayRpc.Definition)["methods"]["profile"]
type Selection = (typeof KiloGatewayRpc.Definition)["methods"]["organization.set"]
type Handlers = RpcHandlers<typeof KiloGatewayRpc.Definition>

/**
 * The legacy account never needs an approval step: `organization.start` is `organization.set` completing at once,
 * no attempt is ever pending to complete, and cancelling is a no-op.
 */
export function legacyOrganizationSteps(set: Handlers["organization.set"]) {
  return {
    "organization.set": set,
    "organization.start": (input, context) =>
      set({ organizationID: input.organizationID, accountVersion: input.accountVersion }, context).pipe(
        Effect.as({ status: "completed" as const }),
      ),
    "organization.complete": (_input, context) =>
      Effect.fail(context.error("not_available_in_this_mode", "No organization switch is pending")),
    "organization.cancel": () => Effect.succeed({}),
  } satisfies Pick<Handlers, "organization.set" | "organization.start" | "organization.complete" | "organization.cancel">
}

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
