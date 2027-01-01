import type { ManagedPolicyContext } from "../context"
import { handleCloudRequest } from "./cloud"
import { gaPolicyEndpoint, gaProfileContext } from "./enrollment"
import { chatCompletion, managedPolicyModelCatalog } from "./model"
import { knownOrganizations, organizationList } from "./organizations"
import { activePolicyDoc } from "./policy"
import type { FixtureState, Grant } from "./state"
import { lookupAccessToken } from "./tokens"
import { organizationID } from "./workspace"

function bearerGrant(request: Request, state: FixtureState) {
  const bearer = (request.headers.get("Authorization") ?? "").replace(/^Bearer /, "")
  return { bearer, grant: lookupAccessToken(state, bearer) }
}

function catalogRoute(pathname: string) {
  const matched = /^(?:\/api(?:\/v1)?)?(?:\/organizations\/([^/]+))?\/models$/.exec(pathname)
  if (!matched) return undefined
  return { organization: matched[1] }
}

function modelCatalog(state: FixtureState): Response {
  return Response.json({ data: managedPolicyModelCatalog(state.options.applyPatch) })
}

function policyDocument(state: FixtureState, organization: string, context: ManagedPolicyContext) {
  const policy = state.policy
  const document =
    policy.kind === "update-required"
      ? { ...activePolicyDoc({ kind: "document" }), schema_version: 3 }
      : policy.kind === "disabled"
        ? { schema_version: 1, managed: false, policy: {} }
        : policy.kind === "document"
          ? activePolicyDoc(policy, context)
          : { ...activePolicyDoc({ kind: "document" }, context), schema_version: 2 }
  const maxAge =
    (policy.kind === "document" || policy.kind === "disabled") && policy.maxAgeSeconds ? policy.maxAgeSeconds : 300
  return { ...document, organization_id: organization, revision: state.revision, max_age_seconds: maxAge }
}

function handleGaPolicy(
  request: Request,
  url: URL,
  grant: Grant,
  state: FixtureState,
): Response {
  const matched = /^\/api\/organizations\/([^/]+)\/policy\/permission$/.exec(url.pathname)
  const org = matched?.[1]?.toLowerCase()
  if (!org || !grant.org || org !== grant.org.toLowerCase() || !knownOrganizations(state).has(org)) {
    return Response.json({ error: "forbidden" }, { status: 403 })
  }
  const keys = [...url.searchParams.keys()]
  const osValues = url.searchParams.getAll("os")
  const os = osValues[0]
  if (
    keys.some((key) => key !== "os") ||
    osValues.length > 1 ||
    (os !== undefined && !["linux", "macos", "windows", "other"].includes(os))
  ) {
    return Response.json({ error: "invalid_request" }, { status: 400 })
  }
  const result = gaPolicyEndpoint(state, org, os)
  if (!result) return Response.json({ error: "not_found" }, { status: 404 })
  if (result.status !== 200) return Response.json({ error: result.error }, { status: result.status })
  const headers = {
    etag: result.etag,
    "content-type": "application/vnd.kilo.permission-policy+json",
    "cache-control": `private, max-age=${result.maxAge}`,
  }
  if (request.headers.get("If-None-Match") === result.etag) return new Response(null, { status: 304, headers })
  state.policyFetchLog.push(state.ga?.revision ?? state.revision)
  return Response.json(result.document, { headers })
}

function handlePolicy(
  request: Request,
  url: URL,
  grant: Grant,
  state: FixtureState,
  context: ManagedPolicyContext,
): Response {
  if (state.ga) return handleGaPolicy(request, url, grant, state)
  const matched = /^\/api\/organizations\/([^/]+)\/policy\/permission$/.exec(url.pathname)
  const org = matched?.[1]?.toLowerCase()
  if (!org || !grant.org || org !== grant.org.toLowerCase() || !knownOrganizations(state).has(org)) {
    return Response.json({ error: "forbidden" }, { status: 403 })
  }
  if (state.policy.kind === "unavailable") return Response.json({ error: "fixture_unavailable" }, { status: 503 })
  const etag = `"rev-${state.revision}"`
  if (request.headers.get("If-None-Match") === etag) return new Response(null, { status: 304, headers: { etag } })
  state.policyFetchLog.push(state.revision)
  return Response.json(policyDocument(state, org, context), { headers: { etag } })
}

function profilePayload(state: FixtureState, url: URL, grant: Grant) {
  const organizations = organizationList(state)
  const base = {
    user: { id: state.subject, email: "managed-policy@example.invalid", name: "Managed Policy Member" },
    organizations,
    selectedOrganizationId: grant.org ?? organizationID,
    hasPersonalAccount: state.profile.hasPersonalAccount !== false,
  }
  if (url.searchParams.get("client_context") !== "v1") return base
  if (state.ga) {
    return {
      ...base,
      clientContext: gaProfileContext(state.ga, {
        organizations: organizations.map((item) => ({ id: item.id, name: item.name })),
        selected: grant.org ?? organizationID,
        accessBlocked: state.profile.accessBlocked,
      }),
    }
  }
  if (state.profile.locked) {
    return {
      ...base,
      clientContext: {
        status: "available",
        organizations: [{ id: organizationID, managed: true }],
        lockedOrganizationId: organizationID,
        lockedOrganization: {
          name: "Managed Policy E2E",
          status: state.profile.accessBlocked ? "access_blocked" : "available",
        },
      },
    }
  }
  return {
    ...base,
    clientContext: {
      status: "available",
      organizations: organizations.map((item) => ({ id: item.id, managed: true })),
      lockedOrganizationId: null,
    },
  }
}

function handleAccount(url: URL, grant: Grant, state: FixtureState): Response {
  if (url.pathname === "/api/profile/balance") return Response.json({ balance: 100, isDepleted: false })
  if (url.pathname === "/api/organizations") return Response.json({ organizations: organizationList(state) })
  if (url.pathname !== "/api/profile") return Response.json({ error: "not_found" }, { status: 404 })
  const response = Response.json(profilePayload(state, url, grant))
  if (url.searchParams.get("client_context") === "v1" && state.ga) {
    response.headers.set("cache-control", "private, no-store")
  }
  return response
}

function organizationPayload(state: FixtureState, id: string) {
  const known = organizationList(state).find((entry) => entry.id.toLowerCase() === id.toLowerCase())
  if (!known) return undefined
  return {
    id: known.id,
    name: known.name,
    settings: { localSessionSync: "allow" as const },
  }
}

function handleOrganizationMember(url: URL, grant: Grant, state: FixtureState): Response {
  const input = url.searchParams.get("input")
  let organizationId = ""
  try {
    const parsed = JSON.parse(input ?? "{}") as { json?: { organizationId?: unknown }; organizationId?: unknown }
    const body = parsed.json ?? parsed
    organizationId = typeof body.organizationId === "string" ? body.organizationId : ""
  } catch {
    organizationId = ""
  }
  const organization = organizationPayload(state, organizationId)
  if (!organization) return Response.json({ error: "not_found" }, { status: 404 })
  return Response.json({ result: { data: organization } })
}

function handleBoundOrganization(url: URL, grant: Grant, state: FixtureState): Response {
  const matched = /^\/api\/organizations\/([^/]+)$/.exec(url.pathname)
  const id = matched?.[1] ?? ""
  if (!grant.org || grant.org.toLowerCase() !== id.toLowerCase()) {
    return Response.json({ error: "forbidden" }, { status: 403 })
  }
  const organization = organizationPayload(state, id)
  if (!organization) return Response.json({ error: "not_found" }, { status: 404 })
  return Response.json(organization)
}

async function profileRequest(request: Request, state: FixtureState, context: () => ManagedPolicyContext) {
  const url = new URL(request.url)
  if (url.pathname === "/api.json") return Response.json({})
  if (url.pathname.startsWith("/webfetch/")) return new Response("webfetch fixture", { status: 200 })
  if (url.pathname.startsWith("/browser/")) {
    return new Response("<h1>browser fixture</h1>", { headers: { "content-type": "text/html" } })
  }
  if (url.pathname === "/api/v1/chat/completions") state.modelRequests += 1
  const catalog = catalogRoute(url.pathname)
  if (catalog) {
    if (catalog.organization && !knownOrganizations(state).has(catalog.organization.toLowerCase())) {
      return Response.json({ error: "unknown_organization" }, { status: 404 })
    }
    return modelCatalog(state)
  }
  const { bearer, grant } = bearerGrant(request, state)
  if (!grant) return Response.json({ error: "unauthorized" }, { status: 401 })
  if (url.pathname === "/api/trpc/organizations.withMembers") return handleOrganizationMember(url, grant, state)
  if (/^\/api\/organizations\/[^/]+$/.test(url.pathname)) return handleBoundOrganization(url, grant, state)
  if (/^\/api\/trpc\/cliSessionsV2\.[A-Za-z]+$/.test(url.pathname)) {
    return handleCloudRequest(url, grant, state.tokenScopes.get(bearer), state)
  }
  if (url.pathname === "/api/v1/chat/completions") {
    const body = await request.json().catch(() => undefined)
    return chatCompletion(body, state, context())
  }
  if (/^\/api\/organizations\/[^/]+\/policy\/permission$/.test(url.pathname)) {
    return handlePolicy(request, url, grant, state, context())
  }
  return handleAccount(url, grant, state)
}

export function startProfileServer(input: { state: FixtureState; context: () => ManagedPolicyContext }) {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      return profileRequest(request, input.state, input.context)
    },
  })
  return { server, base: () => `http://127.0.0.1:${server.port}` }
}
