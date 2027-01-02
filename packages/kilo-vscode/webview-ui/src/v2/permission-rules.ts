import type { OpenCodeClient, PermissionRequest } from "@opencode/client"

const NAVIGATE = "navigate:"

/** browser_open rules carry a "navigate:" prefix so they match an origin. Hide it in the UI; the saved rule keeps it. */
export function displayResource(action: string, resource: string) {
  if (action !== "browser_open" || !resource.startsWith(NAVIGATE)) return resource
  return resource.slice(NAVIGATE.length)
}

/**
 * Whether "Allow always" can save anything. The server saves exactly the request's `save` rules (`core/src/permission.ts`),
 * so a request with none (a sensitive browser step, a sandbox escalation) is approved for one call whatever the answer.
 */
export function savable(request: PermissionRequest) {
  return request.approval?.capabilities.always !== false && (request.save?.length ?? 0) > 0
}

/** Why the request asks, when it says: a sensitive browser step names the field or page it touches. */
export function reasonOf(request: PermissionRequest) {
  const value = request.metadata?.reason
  return typeof value === "string" && value.trim() !== "" ? value : undefined
}

/**
 * The broader rule a request offers next to the one "Allow always" saves. browser_open lists its origin and
 * "navigate:*" in `metadata.rules`; only the origin travels in `save`, so a plain approval never allows every site.
 */
export function widerRule(request: PermissionRequest) {
  const rules = request.metadata?.rules
  if (request.action !== "browser_open" || request.save?.length !== 1 || !Array.isArray(rules)) return undefined
  const save = request.save
  return rules.find((rule): rule is string => typeof rule === "string" && !save.includes(rule))
}

/**
 * Answers a request with its broader rule: reply "always" so the server saves the origin rule for the session's
 * project, then rewrite that saved row. The project comes from the loaded session, else from the server.
 */
export async function allowBroader(
  client: {
    reply: (input: { sessionID: string; requestID: string; decision: "always"; interactive?: boolean }) => Promise<void>
    project: (sessionID: string) => string | undefined
    session: Pick<OpenCodeClient["session"], "get">
    saved: Pick<OpenCodeClient["permission"]["saved"], "list" | "update">
  },
  request: PermissionRequest,
  rule: string,
) {
  const origin = request.save?.[0]
  await client.reply({
    sessionID: request.sessionID,
    requestID: request.id,
    decision: "always",
    ...(request.approval?.capabilities.human === true ? { interactive: true } : {}),
  })
  if (!origin) return
  const projectID =
    client.project(request.sessionID) ?? (await client.session.get({ sessionID: request.sessionID })).projectID
  await widenSaved(client.saved, { projectID, action: request.action, from: origin, to: rule })
}

/**
 * A reply saves exactly the request's `save` rules, so a broader choice replies "always" and then rewrites the saved
 * origin rule to the broader one. When the project already saved the broader rule, the origin rule stays as it is.
 */
export async function widenSaved(
  saved: Pick<OpenCodeClient["permission"]["saved"], "list" | "update">,
  input: { projectID: string; action: string; from: string; to: string },
) {
  const rows = await saved.list({ projectID: input.projectID })
  const same = (resource: string) => (row: (typeof rows)[number]) =>
    row.action === input.action && row.resource === resource
  const origin = rows.find(same(input.from))
  if (!origin || rows.some(same(input.to))) return
  await saved.update({ id: origin.id, resource: input.to })
}
