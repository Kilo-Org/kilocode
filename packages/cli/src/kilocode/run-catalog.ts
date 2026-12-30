import { isServiceUnavailableError, type ModelRef, type OpenCodeClient } from "@opencode/client/promise"
import { scheduler } from "node:timers/promises"
import { UI } from "../run/ui"

/** A model list is a location snapshot, not a promise that all providers have published. */
export async function waitForRunCatalog(
  client: Pick<OpenCodeClient, "model" | "rpc">,
  directory: string,
  model: ModelRef | undefined,
  cancel: AbortSignal,
  timeoutMs = 30_000,
  format: "default" | "json" = "default",
) {
  const deadline = AbortSignal.timeout(timeoutMs)
  const signal = AbortSignal.any([cancel, deadline])
  const query = { location: { directory } }
  const target = model ? `${model.providerID}/${model.id}` : "a default model"
  const progress =
    format === "default"
      ? setTimeout(() => UI.println(`${UI.Style.TEXT_DIM}⏳ kilo2 models: ${target}${UI.Style.TEXT_NORMAL}`), 1000)
      : undefined
  const gateway = !model || model.providerID === "kilo"
  // Sample the local Gateway diagnostic shortly before expiry. Never extend the deadline to get it.
  let detail: string | undefined
  const diagnostic =
    gateway
      ? setTimeout(
          () => {
            void gatewayDetail(client, directory, signal).then(
              (message) => {
                detail = message
              },
              () => {},
            )
          },
          Math.max(0, timeoutMs - 1000),
        )
      : undefined
  try {
    for (let delay = 100; ; delay = Math.min(1000, delay * 2)) {
      signal.throwIfAborted()
      const ready = model
        ? client.model
            .list(query, { signal })
            .then(({ data }) => data.some((entry) => entry.providerID === model.providerID && entry.id === model.id))
        : client.model.default(query, { signal }).then(({ data }) => data != null)
      if (
        await ready.catch((error) => {
          if (isServiceUnavailableError(error)) return false
          throw error
        })
      ) {
        signal.throwIfAborted()
        return
      }
      // A KILO_API_KEY the Gateway refused cannot clear by waiting: stop now with the message about the key.
      const refused = gateway ? await keyRefusal(client, directory, signal) : undefined
      if (refused) throw new KeyRefused(refused)
      await scheduler.wait(delay, { signal })
    }
  } catch (error) {
    if (error instanceof KeyRefused) throw new Error(`No prompt was sent. ${error.message}`)
    cancel.throwIfAborted()
    if (!deadline.aborted) throw error
    throw new Error(
      `Timed out waiting for ${target} in the local model catalog. No prompt was sent. ${detail ?? "Check the available models with kilo2 models."}`,
    )
  } finally {
    clearTimeout(progress)
    clearTimeout(diagnostic)
  }
}

async function gatewayDetail(client: Pick<OpenCodeClient, "rpc">, directory: string, signal: AbortSignal) {
  const { KiloGatewayRpc } = await import("@opencode/schema/kilocode/gateway")
  const { Schema } = await import("effect")
  const { failure } = await client
    .rpc(KiloGatewayRpc.Definition)
    ["catalog.status"]({}, { location: { directory }, signal })
  if (Schema.is(KiloGatewayRpc.CatalogFailure)(failure)) return KiloGatewayRpc.catalogFailureMessage(failure)
}

class KeyRefused extends Error {}

// The message when KILO_API_KEY caused the catalog failure: the host's own text about the key (masked, with the
// Gateway's reason sanitized), else the short label.
async function keyRefusal(client: Pick<OpenCodeClient, "rpc">, directory: string, signal: AbortSignal) {
  const { KiloGatewayRpc } = await import("@opencode/schema/kilocode/gateway")
  const { Schema } = await import("effect")
  const options = { location: { directory }, signal }
  const rpc = client.rpc(KiloGatewayRpc.Definition)
  // Best effort: an unreadable status only means the run keeps waiting until its deadline.
  const status: unknown = await rpc["catalog.status"]({}, options).catch(() => undefined)
  const failure = Schema.is(Schema.Struct({ failure: KiloGatewayRpc.CatalogFailure }))(status)
    ? status.failure
    : undefined
  if (failure?.credential !== "key") return undefined
  // The `models` RPC fails with the host's message about the key; RPC errors are plain `{ type, message, data }`.
  const Refusal = Schema.Struct({ message: Schema.String, data: KiloGatewayRpc.CatalogFailure })
  const message = await rpc.models({}, options).then(
    () => undefined,
    (error: unknown) => (Schema.is(Refusal)(error) && error.data.credential === "key" ? error.message : undefined),
  )
  return message ?? KiloGatewayRpc.catalogFailureMessage(failure)
}
