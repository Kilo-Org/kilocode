import type { KiloClient } from "@kilocode/sdk/v2/client"
import type { SessionDollarTarget } from "../../webview-ui/src/types/messages/sessions"

export async function readDollars(client: KiloClient, target: SessionDollarTarget, directory: string) {
  const { sessionID } = target
  const options = { signal: AbortSignal.timeout(10_000) }
  try {
    const response =
      target.source === "cloud"
        ? await client.session.cloudVisibility({ sessionID, directory }, options)
        : await client.session.visibility({ sessionID, directory }, options)
    return response.data
  } catch {
    // Missing/older CLI routes and transport errors have no visible decision.
    return undefined
  }
}
