export * as GatewayRefusal from "./refusal"

import type { RpcHandlers } from "@opencode/plugin/effect/rpc"
import { KiloGatewayRpc } from "@opencode/schema/kilocode/gateway"
import { Effect } from "effect"

type Methods = RpcHandlers<typeof KiloGatewayRpc.Definition>

/**
 * The legacy Gateway's account methods it does not serve. Sign-out removes a stored credential (the host or the client
 * does that), so the plugin-owned logout RPC of the managed account mode is refused here with the typed error.
 */
export const legacyAccountHandlers: Pick<Methods, "auth.logout" | "auth.retryLegacyCleanup" | "sessionSyncPolicy"> = {
  "auth.retryLegacyCleanup": (_input, context) =>
    Effect.fail(context.error("not_available_in_this_mode", "Kilo account cleanup needs a managed account")),
  sessionSyncPolicy: () => Effect.succeed(null),
  "auth.logout": (_input, context) =>
    Effect.fail(context.error("not_available_in_this_mode", "Not available in the legacy Gateway account mode")),
}
