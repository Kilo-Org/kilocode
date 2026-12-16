import { fetchBalance, fetchProfile } from "../api/profile.js"
import { fetchKiloPassState } from "../api/kilo-pass.js"
import { fetchKilocodeNotifications } from "../api/notifications.js"
import { clearModesCache } from "../api/modes.js"
import { KILO_API_BASE } from "../api/constants.js"
import type { KilocodeBalance, KilocodeProfile, KiloPassState } from "../types.js"
import { buildKiloHeaders } from "../headers.js"
import { z } from "zod"
import { CloudSessionReadError, decodeCloudSessionResult } from "../cloud-sessions.js"

export type KiloAuth =
  | { type: "api"; key: string }
  | { type: "oauth"; access: string; refresh: string; expires: number; accountId?: string }
  | { type: "wellknown"; key: string; token: string }

export interface KiloProfileResult {
  profile: KilocodeProfile
  balance: KilocodeBalance | null
  kiloPass: KiloPassState | null
  currentOrgId: string | null
}

export interface AuthStore {
  get(provider: string): Promise<KiloAuth | undefined>
  set(provider: string, auth: Extract<KiloAuth, { type: "oauth" }>): Promise<void>
}

export interface OrganizationDeps {
  auth: AuthStore
  clear(): void | Promise<void>
  dispose(): Promise<void>
}

export interface CloudSessionsInput {
  cursor?: string
  limit?: number
  gitUrl?: string
}

export class UnauthorizedError extends Error {}

export class GatewayError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

export function getToken(auth: KiloAuth | undefined) {
  if (auth?.type === "api") return auth.key
  if (auth?.type === "oauth") return auth.access
  return undefined
}

export function getOrganizationId(auth: KiloAuth | undefined) {
  if (auth?.type === "oauth") return auth.accountId
  return undefined
}

export async function getProfile(auth: AuthStore): Promise<KiloProfileResult> {
  const info = await auth.get("kilo")
  if (!info || info.type !== "oauth") throw new UnauthorizedError("Not authenticated with Kilo Gateway")

  const currentOrgId = info.accountId ?? null
  const [profile, balance, kiloPass] = await Promise.all([
    fetchProfile(info.access),
    fetchBalance(info.access, currentOrgId ?? undefined),
    fetchKiloPassState(info.access),
  ])
  return { profile, balance, kiloPass, currentOrgId }
}

export async function getNotifications(auth: AuthStore) {
  const info = await auth.get("kilo")
  const token = getToken(info)
  if (!token) return []

  return fetchKilocodeNotifications({
    kilocodeToken: token,
    kilocodeOrganizationId: getOrganizationId(info),
  })
}

export async function setOrganization(deps: OrganizationDeps, organizationId: string | null) {
  const info = await deps.auth.get("kilo")
  if (!info || info.type !== "oauth") throw new UnauthorizedError("Not authenticated with Kilo Gateway")

  await deps.auth.set("kilo", {
    type: "oauth",
    refresh: info.refresh,
    access: info.access,
    expires: info.expires,
    ...(organizationId && { accountId: organizationId }),
  })

  await deps.clear()
  clearModesCache()
  await deps.dispose()
  return true
}

const postgresTimestamp = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}(?:\.\d+)?)([+-]\d{2})(?::?(\d{2}))?$/
const date = z.union([z.string(), z.number().finite()])
  .transform((value) => {
    if (typeof value === "number") return new Date(value).toJSON()
    return value.replace(postgresTimestamp, (_match, day: string, time: string, hours: string, minutes = "00") =>
      `${day}T${time}${hours === "+00" && minutes === "00" ? "Z" : `${hours}:${minutes}`}`,
    )
  })
  .pipe(z.iso.datetime({ offset: true }))
const cloudSessionsPage = z.object({
  cliSessions: z.array(z.object({
    session_id: z.string().min(1),
    title: z.string().nullish().transform((value) => value ?? null),
    created_at: date,
    updated_at: date,
    version: z.number().int().nullish().transform((value) => value ?? 0),
  })),
  // The cursor is opaque: it is sent back to the receiver exactly as received.
  nextCursor: z
    .string()
    .min(1)
    .nullish()
    .transform((value) => value ?? null),
})

export function normalizeCloudSessions(input: unknown) {
  const page = cloudSessionsPage.safeParse(input)
  if (!page.success) throw new CloudSessionReadError(422)
  return page.data
}

export async function getCloudSessions(token: string, input: CloudSessionsInput) {
  const query: Record<string, unknown> = {}
  if (input.cursor) query.cursor = input.cursor
  if (input.limit) query.limit = input.limit
  if (input.gitUrl) query.gitUrl = input.gitUrl

  const params = new URLSearchParams({
    batch: "1",
    input: JSON.stringify({ "0": query }),
  })

  const response = await fetch(`${KILO_API_BASE}/api/trpc/cliSessionsV2.list?${params.toString()}`, {
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...buildKiloHeaders(),
    },
  })

  const data: unknown = await response.json().catch(() => undefined)
  try {
    return normalizeCloudSessions(decodeCloudSessionResult({ status: response.status, data }))
  } catch (error) {
    if (error instanceof CloudSessionReadError) throw new GatewayError(error.message, error.status)
    throw error
  }
}
