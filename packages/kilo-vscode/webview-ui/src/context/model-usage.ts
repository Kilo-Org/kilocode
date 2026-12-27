import type { Message, Provider, SessionModelUsage } from "../types/messages"

const DATE_SUFFIX = /(?:-(?:20\d{6}|20\d{2}-\d{2}-\d{2}))(?:-v\d+(?::\d+)?)?$/i

export type TokenSummary = { input: number; output: number; cached: number }

export function isSameSessionTree(
  current: string,
  sessionID: string,
  get: (id: string) => { parentID?: string | null } | undefined,
  parentID?: string | null,
) {
  const top = (start: string, first?: string | null): string => {
    const seen = new Set<string>()
    const visit = (id: string, parent?: string | null): string => {
      if (seen.has(id)) return start
      seen.add(id)
      const next = parent ?? get(id)?.parentID
      return next ? visit(next) : id
    }
    return visit(start, first)
  }
  return top(current) === top(sessionID, parentID)
}

export function hasModelUsage(usage: SessionModelUsage | undefined, showCosts = true): usage is SessionModelUsage {
  if (!usage) return false
  const tokens = usage.totals.tokens
  return (
    usage.models.length > 0 ||
    usage.totals.steps > 0 ||
    (showCosts && usage.totals.cost > 0) ||
    tokens.input > 0 ||
    tokens.output > 0 ||
    tokens.reasoning > 0 ||
    tokens.cache.read > 0 ||
    tokens.cache.write > 0
  )
}

export function tokenSummary(usage: SessionModelUsage): TokenSummary {
  return {
    input: usage.totals.tokens.input,
    output: usage.totals.tokens.output,
    cached: usage.totals.tokens.cache.read,
  }
}

/** Model and variant of the latest message that names a model. */
export function sessionModel(messages: Message[]) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]
    if (msg.role === "assistant" && msg.providerID && msg.modelID) {
      return { providerID: msg.providerID, modelID: msg.modelID, variant: msg.variant ?? msg.model?.variant }
    }
    if (msg.model?.providerID && msg.model.modelID) return msg.model
  }
  return undefined
}

export function cacheRate(model: SessionModelUsage["models"][number]) {
  const total = model.tokens.input + model.tokens.cache.read + model.tokens.cache.write
  if (total === 0) return "-"
  return `${((model.tokens.cache.read / total) * 100).toFixed(1)}%`
}

export function groupModelUsage(models: SessionModelUsage["models"], providers: Record<string, Provider>) {
  const groups = new Map<string, { providerID: string; providerName: string; models: SessionModelUsage["models"] }>()
  for (const model of models) {
    const group = groups.get(model.providerID) ?? {
      providerID: model.providerID,
      providerName: providers[model.providerID]?.name ?? model.providerID,
      models: [],
    }
    group.models.push(model)
    groups.set(model.providerID, group)
  }
  return [...groups.values()]
}

export function modelUsageName(
  model: Pick<SessionModelUsage["models"][number], "providerID" | "modelID">,
  providers: Record<string, Provider>,
) {
  const provider = providers[model.providerID]
  const id = model.modelID.replace(DATE_SUFFIX, "")
  const name = provider?.models[model.modelID]?.name ?? provider?.models[id]?.name ?? id
  return name
    .replace(/^[^:]+:\s+/, "")
    .replace(/^[^/]+\//, "")
    .replace(/\s*\([^)]*%\s*off[^)]*\)\s*$/i, "")
    .replace(/^qwen(?=\d)/i, "Qwen ")
}

/**
 * Display label for the model a delegated sub-agent stage ran. The observed
 * model of the child's own transcript wins; when nothing streamed yet, the
 * session's effective selection stands in. Returns undefined when neither is
 * resolvable, and the header omits the suffix.
 */
export function taskModelLabel(
  observed: Pick<SessionModelUsage["models"][number], "providerID" | "modelID"> | undefined,
  selected: Pick<SessionModelUsage["models"][number], "providerID" | "modelID"> | null | undefined,
  providers: Record<string, Provider>,
): string | undefined {
  const model = observed ?? selected ?? undefined
  if (!model) return undefined
  return modelUsageName(model, providers)
}
