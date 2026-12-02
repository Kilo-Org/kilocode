import { QueryBooleanOpenApi } from "@/server/routes/instance/httpapi/groups/query"

type Schema = {
  $ref?: string
  additionalProperties?: Schema | boolean
  anyOf?: Schema[]
  const?: string
  default?: unknown
  enum?: string[]
  items?: Schema
  minimum?: number
  maximum?: number
  properties?: Record<string, Schema>
  type?: string
}

type Parameter = {
  in?: string
  name?: string
  schema?: Schema
}

type Response = {
  content?: Record<string, { schema?: Schema }>
  description?: string
}

type Operation = {
  parameters?: Parameter[]
  requestBody?: {
    content?: Record<string, { schema?: Schema }>
  }
  responses?: Record<string, Response>
}

type Spec = {
  components?: {
    schemas?: Record<string, Schema>
  }
  paths?: Record<string, Partial<Record<"get" | "post" | "put" | "patch", Operation>>>
}

export function matchLegacyKiloOpenApi(input: Record<string, unknown>) {
  rebrand(input)
  const spec = input as Spec
  const rules = spec.paths?.["/config/rules"]?.get?.parameters?.find(
    (param) => param.in === "query" && param.name === "scope",
  )
  if (rules) rules.schema = { const: "project", default: "project", type: "string" }

  const limit = spec.paths?.["/kilocode/session/{sessionID}/board"]?.get?.parameters?.find(
    (param) => param.in === "query" && param.name === "limit",
  )
  if (limit) limit.schema = { type: "integer", minimum: 1, maximum: 50 }

  const profileSummary = spec.components?.schemas?.SessionHostWorkspaceProfileSummary?.properties
  if (profileSummary?.description) profileSummary.description = nullable(profileSummary.description)

  const profilePage = spec.components?.schemas?.SessionHostWorkspaceProfilePage?.properties
  for (const field of [
    "personalDefaultProfileID",
    "organizationDefaultProfileID",
    "effectiveDefaultProfileID",
  ] as const) {
    const value = profilePage?.[field]
    if (profilePage && value) profilePage[field] = nullable(value)
  }

  const workspaceStatus = spec.components?.schemas?.SessionHostWorkspaceStatus?.properties
  const compute = workspaceStatus?.compute?.properties
  if (compute?.estimatedSleepAt) compute.estimatedSleepAt = nullable(compute.estimatedSleepAt)
  const wake = workspaceStatus?.wakeOnInput?.properties
  if (wake?.blockedReason) wake.blockedReason = nullable(wake.blockedReason)
  const billing = workspaceStatus?.billing?.properties
  for (const field of ["payer", "sku", "blocked", "intervalStartedAt", "rate"] as const) {
    const value = billing?.[field]
    if (billing && value) billing[field] = nullable(value)
  }
  const deletion = workspaceStatus?.deletion?.properties
  if (deletion?.startedAt) deletion.startedAt = nullable(deletion.startedAt)

  const pr = spec.components?.schemas?.SessionHostWorkspacePullRequestSummary?.properties
  for (const field of ["title", "headSha"] as const) {
    if (pr?.[field]) pr[field] = nullable(pr[field])
  }
  const review = pr?.review?.properties
  if (review?.decision) review.decision = nullable(review.decision)
  const conversations = pr?.conversations?.properties
  if (conversations?.unresolved) conversations.unresolved = nullable(conversations.unresolved)
  const mergeability = pr?.mergeability?.properties
  for (const field of ["mergeable", "state"] as const) {
    if (mergeability?.[field]) mergeability[field] = nullable(mergeability[field])
  }
  const refresh = spec.components?.schemas?.SessionHostWorkspacePullRequestRefresh?.properties
  if (refresh?.retryAt) refresh.retryAt = nullable(refresh.retryAt)
  const result = spec.components?.schemas?.SessionHostWorkspacePullRequestResult?.properties
  if (result?.pullRequest) result.pullRequest = nullable(result.pullRequest)

  const workspaceChanges = spec.components?.schemas?.SessionHostWorkspaceChanges?.properties
  for (const field of ["revision", "capturedAt", "comparisons"] as const) {
    const value = workspaceChanges?.[field]
    if (workspaceChanges && value) workspaceChanges[field] = nullable(value)
  }

  const changeFileResult = spec.components?.schemas?.SessionHostWorkspaceChangeFileResult?.properties
  for (const field of ["file", "capturedAt", "comparison", "currentRevision"] as const) {
    const value = changeFileResult?.[field]
    if (changeFileResult && value) changeFileResult[field] = nullable(value)
  }

  const changeFile = spec.components?.schemas?.SessionHostWorkspaceChangeFile?.properties
  if (changeFile?.repository) changeFile.repository = nullable(changeFile.repository)

  const changeComparison = spec.components?.schemas?.SessionHostWorkspaceChangeComparison?.properties
  if (changeComparison?.repository) changeComparison.repository = nullable(changeComparison.repository)

  const pullRequestDiff = spec.components?.schemas?.SessionHostWorkspacePullRequestDiff?.properties
  for (const field of ["reason", "pullRequest"] as const) {
    const value = pullRequestDiff?.[field]
    if (pullRequestDiff && value) pullRequestDiff[field] = nullable(value)
  }

  const pullRequestFile = spec.components?.schemas?.SessionHostWorkspacePullRequestDiffFile?.properties
  if (pullRequestFile?.previousPath) pullRequestFile.previousPath = nullable(pullRequestFile.previousPath)

  const pullRequestFileResult = spec.components?.schemas?.SessionHostWorkspacePullRequestDiffFileResult?.properties
  for (const field of ["reason", "omissionReason", "headSha", "patch"] as const) {
    const value = pullRequestFileResult?.[field]
    if (pullRequestFileResult && value) pullRequestFileResult[field] = nullable(value)
  }

  const body = spec.paths?.["/kilo/organization"]?.post?.requestBody?.content?.["application/json"]?.schema
  const ref = body?.$ref?.replace("#/components/schemas/", "")
  const props = ref ? spec.components?.schemas?.[ref]?.properties : body?.properties
  if (props?.organizationId) props.organizationId = nullable(props.organizationId)

  const json = (path: string) => spec.paths?.[path]?.get?.responses?.["200"]?.content?.["application/json"]
  const profile = json("/kilo/profile")?.schema?.properties
  const pass = profile?.kiloPass?.properties
  if (pass?.nextBillingAt) pass.nextBillingAt = nullable(pass.nextBillingAt)
  if (profile?.balance) profile.balance = nullable(profile.balance)
  if (profile?.kiloPass) profile.kiloPass = nullable(profile.kiloPass)
  if (profile?.currentOrgId) profile.currentOrgId = nullable(profile.currentOrgId)
  if (profile?.accountVersion) profile.accountVersion = nullable(profile.accountVersion)

  for (const path of ["/kilo/profile", "/kilo/auth-status"]) {
    const refresh = spec.paths?.[path]?.get?.parameters?.find(
      (param) => param.in === "query" && param.name === "refresh",
    )
    if (refresh) refresh.schema = QueryBooleanOpenApi
  }

  const sessions = json("/kilo/cloud-sessions")?.schema?.properties
  const session = sessions?.cliSessions?.items?.properties
  if (session?.title) session.title = nullable(session.title)
  if (sessions?.nextCursor) sessions.nextCursor = nullable(sessions.nextCursor)

  const provider = spec.components?.schemas?.Config?.properties?.provider
  if (provider?.additionalProperties && typeof provider.additionalProperties === "object")
    provider.additionalProperties = nullable(provider.additionalProperties)

  const pty = spec.components?.schemas?.Pty?.properties
  if (pty?.sessionID) pty.sessionID = nullable(pty.sessionID)

  const out =
    spec.paths?.["/session/{sessionID}/branch-name"]?.post?.responses?.["200"]?.content?.["application/json"]?.schema
      ?.properties
  if (out?.branch) out.branch = nullable(out.branch)

  const update = spec.paths?.["/pty/{ptyID}"]?.put?.requestBody?.content?.["application/json"]?.schema
  const name = update?.$ref?.replace("#/components/schemas/", "")
  const fields = name ? spec.components?.schemas?.[name]?.properties : update?.properties
  if (fields?.sessionID) fields.sessionID = nullable(fields.sessionID)

  const fim = spec.paths?.["/kilo/fim"]?.post?.responses
  if (!fim) return
  fim["200"] = {
    description: "Streaming FIM completion response",
    content: {
      "text/event-stream": {
        schema: {
          type: "object",
          properties: {
            choices: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  delta: {
                    type: "object",
                    properties: {
                      content: { type: "string" },
                    },
                  },
                  text: { type: "string" },
                },
              },
            },
            usage: {
              type: "object",
              properties: {
                prompt_tokens: { type: "number" },
                completion_tokens: { type: "number" },
              },
            },
            cost: { type: "number" },
          },
        },
      },
    },
  }
}

function rebrand(value: unknown): void {
  if (Array.isArray(value)) {
    for (const item of value) rebrand(item)
    return
  }
  if (!value || typeof value !== "object") return
  for (const [key, item] of Object.entries(value)) {
    if (typeof item !== "string") {
      rebrand(item)
      continue
    }
    ;(value as Record<string, unknown>)[key] = item
      .replaceAll("OpenCode", "Kilo")
      .replaceAll("opencode.local", "kilo.local")
      .replaceAll("opencode serve", "kilo serve")
      .replaceAll("https://opencode.ai/", "https://kilo.ai/")
  }
}

function nullable(schema: Schema): Schema {
  if (schema.anyOf?.some((item) => item.type === "null")) return schema
  return { anyOf: [schema, { type: "null" }] }
}
