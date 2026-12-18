export const AUTO_ROUTING_READ_SCOPE = "kilo-api:auto-routing.read"
export const AUTO_ROUTING_WRITE_SCOPE = "kilo-api:auto-routing.write"
export const AUTO_ROUTING_WORKER_SCOPES = {
  decide: "auto-routing:custom-router.decide",
  evalPlan: "auto-routing:custom-router.eval-plan",
  evalCase: "auto-routing:custom-router.eval-case",
  evalResult: "auto-routing:custom-router.eval-result",
} as const
export type AutoRoutingPurpose = "read" | "write" | keyof typeof AUTO_ROUTING_WORKER_SCOPES
export type AutoRoutingWorkerPurpose = keyof typeof AUTO_ROUTING_WORKER_SCOPES

export function isWorkerPurpose(purpose: AutoRoutingPurpose): purpose is AutoRoutingWorkerPurpose {
  return purpose in AUTO_ROUTING_WORKER_SCOPES
}

function onlyQuery(url: URL, keys: readonly string[]) {
  if (![...url.searchParams.keys()].every((item) => keys.includes(item))) return false
  return keys.every((item) => url.searchParams.getAll(item).length <= 1)
}

function apiDestination(url: URL, method: string): AutoRoutingPurpose | undefined {
  if (url.pathname === "/api/auto-routing/custom-routers" && !url.search) {
    if (method === "GET") return "read"
    return method === "POST" || method === "DELETE" ? "write" : undefined
  }
  if (url.pathname === "/api/auto-routing/platform-measurements" && method === "GET" && onlyQuery(url, ["router"]))
    return "read"
  if (!/^\/api\/auto-routing\/custom-routers\/[^/]+\/[^/]+\/client-entries$/.test(url.pathname)) return undefined
  if (method === "POST") return url.search ? undefined : "write"
  return method === "DELETE" && onlyQuery(url, ["provider", "model"]) ? "write" : undefined
}

function workerDestination(pathname: string): AutoRoutingPurpose | undefined {
  switch (pathname) {
    case "/v1/decide":
      return "decide"
    case "/v1/eval/plan":
      return "evalPlan"
    case "/v1/eval/case":
      return "evalCase"
    case "/v1/eval/result":
      return "evalResult"
    default:
      return undefined
  }
}

export function autoRoutingDestination(
  url: URL,
  method: string,
  apiOrigin: string,
  workerBase: string | undefined,
): AutoRoutingPurpose | undefined {
  if (url.username || url.password || url.hash) return undefined
  if (url.origin === apiOrigin) return apiDestination(url, method)
  if (!workerBase || url.origin !== workerBase || method !== "POST" || url.search) return undefined
  return workerDestination(url.pathname)
}
