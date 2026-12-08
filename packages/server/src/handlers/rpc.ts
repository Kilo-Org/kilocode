import { Rpc } from "@opencode/core/rpc"
import { ForbiddenError, RpcError, RpcInternalError } from "@opencode/protocol/errors" // kilocode_change(managed-account)
import { Effect } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { Api } from "../api"
import { requiresLocalAccountPeer, trustedAccountPeer } from "../kilocode/account-local-peer" // kilocode_change
import { awaitPlugins } from "../location" // kilocode_change(location-boot)

export const RpcHandler = HttpApiBuilder.group(Api, "server.rpc", (handlers) =>
  handlers.handle("rpc.call", ({ params, payload, request }) => // kilocode_change(managed-account)
    Effect.gen(function* () {
      // kilocode_change start - managed-account: local account RPCs admit only the trusted local peer
      if (requiresLocalAccountPeer(params.rpcID, params.method) && !(yield* trustedAccountPeer(request)))
        return yield* new ForbiddenError({ message: "Managed account changes require a local request" })
      // kilocode_change end
      yield* awaitPlugins // kilocode_change(location-boot) - a cold Location has no RPCs registered yet
      const rpc = yield* Rpc.Service
      const output = yield* rpc.call(params.rpcID, params.method, payload.input)
      return output === undefined ? {} : { output }
    }).pipe(
      Effect.mapError((error) =>
        error instanceof ForbiddenError // kilocode_change(managed-account) - the declared refusal passes through
          ? error // kilocode_change
          : error.type === "rpc.invalid_output" || error.type === "rpc.internal" // kilocode_change
          ? new RpcInternalError({ type: error.type, message: error.message })
          : new RpcError({
              type: error.type,
              message: error.message,
              ...(error.data === undefined ? {} : { data: error.data }),
            }),
      ),
      // Defects outside handler execution are still logged, never echoed to the client.
      Effect.catchDefect((defect) =>
        Effect.logError("rpc call failed", { rpc: params.rpcID, method: params.method, defect }).pipe(
          Effect.andThen(Effect.fail(new RpcInternalError({ type: "rpc.internal", message: "RPC call failed" }))),
        ),
      ),
    ),
  ),
)
