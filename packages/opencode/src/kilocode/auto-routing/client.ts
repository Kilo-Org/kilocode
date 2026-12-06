import { serveAccount } from "@/kilocode/account/serve"

/**
 * Dispatch one auto-routing request as the signed-in managed account. The UTS client derives the
 * receiver scope from the destination: the web REST routes take the Kilo API scopes, the Worker
 * routes take the per-operation auto-routing scopes.
 */
export async function fetchAsAccount(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const { state } = await serveAccount.read()
  if (state.state !== "signed_in" || state.version === undefined)
    throw new Error("Sign in to Kilo to use custom auto routers. Run `kilo account login`.")
  return serveAccount.autoRouting(state.version, String(input), init ?? {})
}

/** The organization a custom router request may scope to, when the account selected one. */
export function organizationId() {
  return serveAccount.organization()
}
