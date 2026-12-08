import { Rpc } from "@opencode/core/rpc"
import { RpcError, RpcInternalError } from "@opencode/protocol/errors"
import { Effect } from "effect"
import { HttpServerResponse } from "effect/http" // kilocode_change(managed-account)
import { HttpApiBuilder } from "effect/http-api"
import { Api } from "../api"
import { deniesLocalAccountPeer, requiresLocalAccountPeer } from "../kilocode/account-local-peer" // kilocode_change
import { awaitPlugins } from "../location" // kilocode_change(location-boot)

export const RpcHandler = HttpApiBuilder.group(Api, "server.rpc", (handlers) =>
  handlers.handle("rpc.call", ({ params, payload, request }) => // kilocode_change(managed-account)
    Effect.gen(function* () {
      // kilocode_change start - managed-account: local account RPCs admit only the local peer over the network
      if (requiresLocalAccountPeer(params.rpcID, params.method) && deniesLocalAccountPeer(request))
        return HttpServerResponse.jsonUnsafe(
          { error: "forbidden", message: "Managed account changes require a local request" },
          { status: 403 },
        )
      // kilocode_change end
      yield* awaitPlugins // kilocode_change(location-boot) - a cold Location has no RPCs registered yet
      const rpc = yield* Rpc.Service
      const output = yield* rpc.call(params.rpcID, params.method, payload.input)
      return output === undefined ? {} : { output }
    }).pipe(
      Effect.mapError((error) =>
        error.type === "rpc.invalid_output" || error.type === "rpc.internal"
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
