import { serveAccount } from "@/kilocode/account/serve"
import { environment, managedApiBase, managedAutoRoutingBase } from "@/kilocode/account/uts"
import type { AccountFailureReason } from "@/kilocode/account/wire"
import type { FetchLike } from "@kilocode/kilo-gateway"

export type AutoRoutingOperation = {
  /** The verified account projection this operation is bound to. */
  version: string
  fetch: FetchLike
  organizationId?: string
}

/**
 * Capture one managed account generation for an auto-routing operation. Every receiver call is
 * dispatched with that generation, so a mid-flow account change is refused by the UTS client
 * instead of mixing two accounts' routers.
 */
export async function operation(): Promise<AutoRoutingOperation> {
  const { state } = await serveAccount.read()
  if (state.state !== "signed_in" || state.version === undefined) {
    const reason: AccountFailureReason | undefined = state.state === "failed" ? state.reason : undefined
    throw new Error(
      reason === "rate_limited"
        ? "Kilo rate-limited the account read. Retry shortly."
        : state.state === "pending"
          ? "Kilo sign-in is still pending. Finish signing in and try again."
          : "Sign in to Kilo to use custom auto routers. Run `kilo2 account login`.",
    )
  }
  const version = state.version
  const env = environment(process.env.KILO_CLI_UTS_ENVIRONMENT)
  const api = managedApiBase(env)
  const worker = managedAutoRoutingBase(env)
  const fetch: FetchLike = (input, init) => {
    const url = new URL(String(input))
    const target = url.pathname.startsWith("/api/auto-routing/")
      ? new URL(url.pathname + url.search, api)
      : worker && (url.pathname === "/v1/decide" || url.pathname.startsWith("/v1/eval/"))
        ? new URL(url.pathname + url.search, worker)
        : url
    return serveAccount.autoRouting(version, target.href, init ?? {})
  }
  return { version, fetch, organizationId: (await serveAccount.selectedOrganization()) ?? undefined }
}
