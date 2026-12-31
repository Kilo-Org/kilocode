import { sessionReadScope } from "./scopes"
import type { FixtureState, Grant } from "./state"
import type { CloudSessionFixture, CloudSessionMessageFixture } from "../types"
import { knownOrganizations } from "./organizations"

const defaultCloudCreatedAt = "2026-12-01T00:00:00.000Z"
const defaultCloudUpdatedAt = "2026-12-01T00:05:00.000Z"

function cloudRootID(session: CloudSessionFixture, entries: readonly CloudSessionMessageFixture[]) {
  const used = new Set(entries.map((entry) => entry.id))
  let rootID = `msg_root_${session.id.replaceAll(/[^A-Za-z0-9_]/g, "_")}`
  while (used.has(rootID)) rootID += "_"
  return rootID
}

function cloudParentID(entries: readonly CloudSessionMessageFixture[], message: CloudSessionMessageFixture, index: number, rootID: string) {
  const earlierUser = entries
    .slice(0, index)
    .findLast((entry) => entry.role === "user")
  return message.parentID ?? earlierUser?.id ?? entries.find((entry) => entry.role === "user")?.id ?? rootID
}

function cloudTokens(message: CloudSessionMessageFixture) {
  return {
    input: message.tokens?.input ?? 0,
    output: message.tokens?.output ?? 0,
    reasoning: message.tokens?.reasoning ?? 0,
    cache: {
      read: message.tokens?.cache?.read ?? 0,
      write: message.tokens?.cache?.write ?? 0,
    },
  }
}

function cloudMessageInfo(input: {
  session: CloudSessionFixture
  entries: readonly CloudSessionMessageFixture[]
  message: CloudSessionMessageFixture
  index: number
  created: number
  rootID: string
  model: { providerID: string; modelID: string }
  path: { cwd: string; root: string }
}) {
  const time = input.message.time ?? input.created + input.index * 1000
  if (input.message.role === "user") {
    return {
      id: input.message.id,
      sessionID: input.session.id,
      role: "user",
      time: { created: time },
      agent: "build",
      model: input.model,
    }
  }
  return {
    id: input.message.id,
    sessionID: input.session.id,
    parentID: cloudParentID(input.entries, input.message, input.index, input.rootID),
    role: "assistant",
    time: { created: time, completed: time + 500 },
    modelID: input.model.modelID,
    providerID: input.model.providerID,
    mode: "build",
    agent: "build",
    path: input.path,
    cost: input.message.cost ?? 0,
    tokens: cloudTokens(input.message),
  }
}

function cloudMessageTime(message: CloudSessionMessageFixture, index: number, created: number) {
  return message.time ?? created + index * 1000
}

function cloudMessagePart(session: CloudSessionFixture, message: CloudSessionMessageFixture, time: number) {
  return {
    id: `prt_${message.id}`,
    sessionID: session.id,
    messageID: message.id,
    type: "text",
    text: message.text ?? "",
    time: { start: time, end: time + 100 },
  }
}

export function cloudExport(session: CloudSessionFixture) {
  const created = Date.parse(session.createdAt ?? defaultCloudCreatedAt)
  const updated = Date.parse(session.updatedAt ?? defaultCloudUpdatedAt)
  const model = { providerID: "kilo", modelID: "kilo-auto/free" }
  const path = { cwd: "/workspace", root: "/workspace" }
  const rootID = cloudRootID(session, session.messages)
  const root: CloudSessionMessageFixture = { id: rootID, role: "user", text: "", time: created }
  const entries: CloudSessionMessageFixture[] = session.messages.some((entry) => entry.role === "user")
    ? session.messages
    : [root, ...session.messages]
  const messages = entries.map((message, index) => {
    const time = cloudMessageTime(message, index, created)
    return {
      info: cloudMessageInfo({ session, entries, message, index, created, rootID, model, path }),
      parts: [cloudMessagePart(session, message, time)],
    }
  })
  return {
    info: { id: session.id, slug: session.id, title: session.title, version: "1", time: { created, updated } },
    messages,
  }
}

function cloudTenant(session: CloudSessionFixture) {
  return session.organization?.toLowerCase() ?? null
}

function canReadCloud(session: CloudSessionFixture, organization: string | null) {
  const owner = cloudTenant(session)
  return owner === null || (organization !== null && owner === organization)
}

function hasScope(scope: string | undefined, required: string) {
  return (scope ?? "").split(/\s+/).includes(required)
}

function trpcInput(raw: string | null): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw ?? "{}") as unknown
    if (!parsed || typeof parsed !== "object") return {}
    if ("json" in parsed && parsed.json && typeof parsed.json === "object") return parsed.json as Record<string, unknown>
    return parsed as Record<string, unknown>
  } catch {
    return {}
  }
}

function cloudSessionRows(organization: string | null, input: Record<string, unknown>, state: FixtureState) {
  const limit = typeof input.limit === "number" && Number.isFinite(input.limit) ? input.limit : 50
  return state.cloudSessions
    .filter((session) => canReadCloud(session, organization))
    .sort((a, b) => (b.updatedAt ?? defaultCloudUpdatedAt).localeCompare(a.updatedAt ?? defaultCloudUpdatedAt))
    .slice(0, Math.max(0, limit))
    .map((session) => ({
      session_id: session.id,
      title: session.title,
      created_at: session.createdAt ?? defaultCloudCreatedAt,
      updated_at: session.updatedAt ?? defaultCloudUpdatedAt,
      version: session.version ?? 1,
    }))
}

export function handleCloudRequest(url: URL, grant: Grant, scope: string | undefined, state: FixtureState): Response {
  const trpc = /^\/api\/trpc\/(cliSessionsV2\.[A-Za-z]+)$/.exec(url.pathname)
  const procedure = trpc?.at(1) ?? ""
  const input = trpcInput(url.searchParams.get("input"))
  const sessionID = typeof input.session_id === "string" ? input.session_id : undefined
  const organization = grant.org?.toLowerCase() ?? null
  const call = {
    procedure,
    ...(sessionID ? { sessionID } : {}),
    organization,
    scope,
    status: 500,
  }
  state.cloudCalls.push(call)
  const reply = (status: number, body: unknown) => {
    call.status = status
    return Response.json(body, { status })
  }
  if (!hasScope(scope, sessionReadScope)) return reply(403, { error: "forbidden" })
  if (organization !== null && !knownOrganizations(state).has(organization)) return reply(403, { error: "forbidden" })
  if (procedure === "cliSessionsV2.list") {
    return reply(200, {
      result: { data: { json: { cliSessions: cloudSessionRows(organization, input, state), nextCursor: null } } },
    })
  }
  const session = sessionID ? state.cloudSessions.find((entry) => entry.id === sessionID) : undefined
  if (!session) return reply(404, { error: "not_found" })
  if (!canReadCloud(session, organization)) return reply(403, { error: "forbidden" })
  if (procedure === "cliSessionsV2.get") {
    return reply(200, {
      result: { data: { json: { session_id: session.id, organization_id: cloudTenant(session) } } },
    })
  }
  if (procedure === "cliSessionsV2.getSessionMessages") {
    const payload = cloudExport(session)
    state.cloudExports.push({ sessionID: session.id, organization: session.organization ?? null, payload })
    return reply(200, { result: { data: { json: payload } } })
  }
  if (procedure === "cliSessionsV2.getSessionDiff") {
    return reply(200, { result: { data: { json: { kind: "files", files: [] } } } })
  }
  return reply(404, { error: "unknown_procedure" })
}
