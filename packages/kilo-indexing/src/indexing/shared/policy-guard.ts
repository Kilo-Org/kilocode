import type { EmbedderFetch } from "../embedders/openai-compatible"

/** A live organization-policy check that must pass before an embedding request leaves the process. */
export type PolicyGuard = () => Promise<void>

/**
 * A `fetch` that runs the live policy check before every outbound attempt. Handing it to an embedder puts the
 * check at the network-send boundary, so a second batch, a 429 retry or an SDK-internal retry never sends source
 * text under a policy that stopped permitting the embedder.
 */
export function guardedFetch(guard: PolicyGuard): EmbedderFetch {
  return async (input, init) => {
    await guard()
    return globalThis.fetch(input, init)
  }
}
