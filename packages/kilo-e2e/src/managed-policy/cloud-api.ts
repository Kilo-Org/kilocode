import type { GaMutation } from "./ga/types"

const GUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/
const SHA40 = /^[0-9a-f]{40}$/
const STRONG_ETAG = /^"[\x21\x23-\x7e]+"$/
const VENDOR_MEDIA_TYPE = "application/vnd.kilo.permission-policy+json"
const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"])
const EXECUTION_OS = ["linux", "macos", "windows"] as const
const MAX_POLICY_BYTES = 256 * 1024

export type CloudApiExecutionEnv = Record<string, string | undefined>
export type CloudApiExecutionOs = (typeof EXECUTION_OS)[number]

export type CloudApiExecutionConfig = {
  origin: string
  organizationId: string
  accessToken: string
  os: CloudApiExecutionOs
  approvedSyntheticScope: true
  deployedRevision: string
}

export type CloudApiExecutionSummary = {
  mode: "cloud-api"
  origin: string
  organizationId: string
  os: CloudApiExecutionOs
  deployedRevision: string
  token: "redacted"
}

export type CloudApiOrganizationEnrollment = { id: string; managed: boolean }

export type CloudApiProfileContext = {
  status: "available" | "locked_elsewhere" | "unavailable"
  organizations: CloudApiOrganizationEnrollment[]
  lockedOrganizationId: string | null
  lockedOrganizationStatus?: "available" | "access_blocked"
}

export type CloudApiPolicyDocument = {
  schema_version: number
  organization_id: string
  managed: boolean
  revision: number
  max_age_seconds: number
  policy: Record<string, unknown>
}

export type CloudApiPolicyRead =
  | { status: 200; etag: string; document: CloudApiPolicyDocument }
  | { status: 304; etag: string }
  | { status: 500 | 503 }

export class CloudApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = "CloudApiError"
  }
}

export type CloudApiTransitionDriver = {
  apply(mutation: GaMutation): void | Promise<void>
}

export type CloudApiExecution = {
  summary: () => CloudApiExecutionSummary
  readProfileContext: () => Promise<CloudApiProfileContext>
  readPolicy: (input?: { etag?: string }) => Promise<CloudApiPolicyRead>
  applyMutation: (mutation: GaMutation, driver: CloudApiTransitionDriver | undefined) => Promise<void>
  observe: () => Promise<{ profile: CloudApiProfileContext; policy: CloudApiPolicyRead }>
}

function readEnv(env: CloudApiExecutionEnv, key: string) {
  const value = env[key]?.trim()
  if (!value) throw new CloudApiError("config", `Missing ${key}`)
  return value
}

function parseOrigin(raw: string) {
  const parsed = URL.parse(raw)
  if (!parsed) throw new CloudApiError("config", "KILO_E2E_CLOUD_API_URL is not a valid URL")
  if (parsed.username || parsed.password) throw new CloudApiError("config", "Cloud API URL must not contain credentials")
  if (parsed.search || parsed.hash) throw new CloudApiError("config", "Cloud API URL must not contain a query or fragment")
  if (parsed.pathname !== "/") throw new CloudApiError("config", "Cloud API URL must be an origin without a path")
  const loopback = LOOPBACK.has(parsed.hostname)
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && loopback)) {
    throw new CloudApiError("config", "Cloud API URL must use HTTPS except on loopback")
  }
  return parsed.origin
}

export function parseCloudApiExecution(env: CloudApiExecutionEnv): CloudApiExecutionConfig {
  if (env.KILO_E2E_MANAGED_POLICY_MODE !== "cloud-api") {
    throw new CloudApiError("config", "KILO_E2E_MANAGED_POLICY_MODE must be set to cloud-api")
  }
  const origin = parseOrigin(readEnv(env, "KILO_E2E_CLOUD_API_URL"))
  const organizationId = readEnv(env, "KILO_E2E_CLOUD_API_ORG_ID")
  if (!GUID.test(organizationId)) {
    throw new CloudApiError("config", "KILO_E2E_CLOUD_API_ORG_ID must be a UUID")
  }
  const rawToken = env.KILO_E2E_CLOUD_API_TOKEN ?? ""
  if (!rawToken || rawToken !== rawToken.trim()) {
    throw new CloudApiError("config", "KILO_E2E_CLOUD_API_TOKEN must be a non-empty bearer token")
  }
  const os = readEnv(env, "KILO_E2E_CLOUD_API_OS")
  if (!EXECUTION_OS.includes(os as CloudApiExecutionOs)) {
    throw new CloudApiError("config", "KILO_E2E_CLOUD_API_OS must be linux, macos or windows")
  }
  if (env.KILO_E2E_CLOUD_API_APPROVED_SCOPE !== "1") {
    throw new CloudApiError("config", "KILO_E2E_CLOUD_API_APPROVED_SCOPE=1 confirms an approved synthetic scope")
  }
  const deployedRevision = readEnv(env, "KILO_E2E_CLOUD_API_DEPLOYED_REVISION")
  if (!SHA40.test(deployedRevision)) {
    throw new CloudApiError("config", "KILO_E2E_CLOUD_API_DEPLOYED_REVISION must be a 40-character commit SHA")
  }
  return {
    origin,
    organizationId: organizationId.toLowerCase(),
    accessToken: rawToken,
    os: os as CloudApiExecutionOs,
    approvedSyntheticScope: true,
    deployedRevision,
  }
}

export function describeCloudApiExecution(config: CloudApiExecutionConfig): CloudApiExecutionSummary {
  return {
    mode: "cloud-api",
    origin: config.origin,
    organizationId: config.organizationId,
    os: config.os,
    deployedRevision: config.deployedRevision,
    token: "redacted",
  }
}

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new CloudApiError("invalid-response", "Cloud API response is not an object")
  }
  return value as Record<string, unknown>
}

function redact(message: string, config: CloudApiExecutionConfig) {
  return message.split(config.accessToken).join("[redacted]")
}

function headerValue(response: Response, name: string) {
  return response.headers.get(name)?.toLowerCase() ?? ""
}

function parseProfileContext(value: unknown): CloudApiProfileContext {
  const context = record(record(value).clientContext)
  const status = context.status
  if (status !== "available" && status !== "locked_elsewhere" && status !== "unavailable") {
    throw new CloudApiError("invalid-response", "Cloud API profile returned an unknown client context status")
  }
  const rawOrganizations = context.organizations
  if (!Array.isArray(rawOrganizations)) {
    throw new CloudApiError("invalid-response", "Cloud API profile organizations must be an array")
  }
  const organizations = rawOrganizations.map((entry: unknown) => {
    const item = record(entry)
    if (typeof item.id !== "string" || !GUID.test(item.id) || typeof item.managed !== "boolean") {
      throw new CloudApiError("invalid-response", "Cloud API profile returned an invalid organization enrollment")
    }
    return { id: item.id.toLowerCase(), managed: item.managed }
  })
  const lockedId = context.lockedOrganizationId
  if (lockedId !== null && lockedId !== undefined && (typeof lockedId !== "string" || !GUID.test(lockedId))) {
    throw new CloudApiError("invalid-response", "Cloud API profile returned an invalid locked organization")
  }
  const locked = context.lockedOrganization
  const lockedStatus = locked === undefined || locked === null ? undefined : record(locked).status
  if (lockedStatus !== undefined && lockedStatus !== "available" && lockedStatus !== "access_blocked") {
    throw new CloudApiError("invalid-response", "Cloud API profile returned an invalid locked organization status")
  }
  return {
    status,
    organizations,
    lockedOrganizationId: typeof lockedId === "string" ? lockedId.toLowerCase() : null,
    ...(lockedStatus ? { lockedOrganizationStatus: lockedStatus } : {}),
  }
}

function parsePolicyDocument(value: unknown, organizationId: string): CloudApiPolicyDocument {
  const body = record(value)
  if (typeof body.organization_id !== "string" || body.organization_id.toLowerCase() !== organizationId) {
    throw new CloudApiError("invalid-response", "Cloud API policy organization does not match the request")
  }
  if (typeof body.schema_version !== "number" || typeof body.managed !== "boolean") {
    throw new CloudApiError("invalid-response", "Cloud API policy envelope is invalid")
  }
  if (typeof body.revision !== "number" || typeof body.max_age_seconds !== "number") {
    throw new CloudApiError("invalid-response", "Cloud API policy revision metadata is invalid")
  }
  const policy = record(body.policy)
  return {
    schema_version: body.schema_version,
    organization_id: body.organization_id,
    managed: body.managed,
    revision: body.revision,
    max_age_seconds: body.max_age_seconds,
    policy,
  }
}

export function createCloudApiExecution(
  config: CloudApiExecutionConfig,
  options: { fetch?: typeof fetch } = {},
): CloudApiExecution {
  const fetcher = options.fetch ?? globalThis.fetch
  const authorization = `Bearer ${config.accessToken}`

  function failure(code: string, message: string) {
    return new CloudApiError(code, redact(message, config))
  }

  async function checked(response: Response, path: string) {
    const redirected = response.status >= 300 && response.status < 400 && response.status !== 304
    if (response.redirected || redirected) throw failure("invalid-response", `Cloud API ${path} redirected`)
    return response
  }

  async function readProfileContext() {
    const response = await checked(
      await fetcher(`${config.origin}/api/profile?client_context=v1`, {
        method: "GET",
        headers: { authorization, accept: "application/json" },
        redirect: "manual",
        cache: "no-store",
      }),
      "profile",
    )
    if (response.status !== 200) {
      throw failure("profile-status", `Cloud API profile returned HTTP ${response.status}`)
    }
    const cacheControl = headerValue(response, "cache-control")
    if (!cacheControl.includes("no-store") || !cacheControl.includes("private")) {
      throw failure("profile-cache", "Cloud API profile must be private and no-store")
    }
    const payload = await response.json().catch(() => undefined)
    try {
      return parseProfileContext(payload)
    } catch (error) {
      if (error instanceof CloudApiError) throw failure(error.code, error.message)
      throw failure("invalid-response", "Cloud API profile could not be parsed")
    }
  }

  async function readPolicy(input: { etag?: string } = {}): Promise<CloudApiPolicyRead> {
    const url = `${config.origin}/api/organizations/${config.organizationId}/policy/permission?os=${config.os}`
    const headers: Record<string, string> = {
      authorization,
      accept: `${VENDOR_MEDIA_TYPE}, application/json`,
    }
    if (input.etag !== undefined) headers["if-none-match"] = input.etag
    const response = await checked(
      await fetcher(url, { method: "GET", headers, redirect: "manual", cache: "no-store" }),
      "policy",
    )
    if (response.status === 500 || response.status === 503) return { status: response.status }
    if (response.status === 304) {
      const etag = response.headers.get("etag") ?? ""
      if (!STRONG_ETAG.test(etag)) throw failure("invalid-response", "Cloud API policy returned an invalid validator")
      return { status: 304, etag }
    }
    if (response.status !== 200) {
      throw failure("policy-status", `Cloud API policy returned HTTP ${response.status}`)
    }
    if (!headerValue(response, "content-type").startsWith(VENDOR_MEDIA_TYPE)) {
      throw failure("invalid-response", "Cloud API policy returned an unexpected media type")
    }
    const etag = response.headers.get("etag") ?? ""
    if (!STRONG_ETAG.test(etag)) throw failure("invalid-response", "Cloud API policy returned an invalid validator")
    const text = await response.text()
    if (new TextEncoder().encode(text).byteLength > MAX_POLICY_BYTES) {
      throw failure("invalid-response", "Cloud API policy response exceeded the size limit")
    }
    let payload: unknown
    try {
      payload = JSON.parse(text)
    } catch {
      throw failure("invalid-response", "Cloud API policy response was not JSON")
    }
    try {
      return { status: 200, etag, document: parsePolicyDocument(payload, config.organizationId) }
    } catch (error) {
      if (error instanceof CloudApiError) throw failure(error.code, error.message)
      throw failure("invalid-response", "Cloud API policy response was invalid")
    }
  }

  async function applyMutation(mutation: GaMutation, driver: CloudApiTransitionDriver | undefined) {
    if (!driver) {
      throw new CloudApiError(
        "transition-required",
        "Real Cloud API transitions require an operator-supplied CloudApiTransitionDriver",
      )
    }
    await driver.apply(mutation)
  }

  return {
    summary: () => describeCloudApiExecution(config),
    readProfileContext,
    readPolicy,
    applyMutation,
    async observe() {
      const [profile, policy] = await Promise.all([readProfileContext(), readPolicy()])
      return { profile, policy }
    },
  }
}
