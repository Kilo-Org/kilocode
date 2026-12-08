// kilocode_change start - Claude Agent SDK provider
// Provider metadata for sessions served by an external Claude Code harness.
import type { Info, Model } from "@/provider/provider"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"

export const PROVIDER_ID = "claude-code"
export const PROVIDER_NAME = "Claude Code"

type Spec = {
  id: string
  name: string
  family: string
  context: number
  output: number
  cost: { input: number; output: number; read: number; write: number }
}

const FALLBACK: Spec[] = [
  {
    id: "claude-sonnet-4-5",
    name: "Claude Sonnet 4.5",
    family: "claude-sonnet",
    context: 200_000,
    output: 64_000,
    cost: { input: 3, output: 15, read: 0.3, write: 3.75 },
  },
  {
    id: "claude-opus-4-1",
    name: "Claude Opus 4.1",
    family: "claude-opus",
    context: 200_000,
    output: 32_000,
    cost: { input: 15, output: 75, read: 1.5, write: 18.75 },
  },
  {
    id: "claude-haiku-4-5",
    name: "Claude Haiku 4.5",
    family: "claude-haiku",
    context: 200_000,
    output: 32_000,
    cost: { input: 1, output: 5, read: 0.1, write: 1.25 },
  },
]

/** The backend is enabled by default; KILO_CLAUDE_BACKEND=0 removes the provider. */
export function enabled(): boolean {
  return process.env.KILO_CLAUDE_BACKEND !== "0"
}

function template(id: string): Spec {
  const family = id.includes("opus") ? "claude-opus" : id.includes("haiku") ? "claude-haiku" : "claude-sonnet"
  const base = FALLBACK.find((item) => item.family === family) ?? FALLBACK[0]!
  return { ...base, id }
}

let cache: { at: number; specs: Spec[] } | null = null
let inflight: Promise<Spec[]> | null = null

async function discover(): Promise<Spec[]> {
  if (cache && Date.now() - cache.at < 10 * 60_000) return cache.specs
  if (inflight) return inflight
  inflight = (async () => {
    try {
      const { query } = await import("@anthropic-ai/claude-agent-sdk")
      const q = query({
        prompt: "",
        options: {
          cwd: process.cwd(),
          permissionMode: "default",
          canUseTool: async () => ({ behavior: "deny", message: "unused" }),
        },
      })
      const list = await q.supportedModels()
      const specs = list
        .filter((item) => item.value)
        .map((item) => ({ ...template(item.value), id: item.value, name: item.displayName || item.value }))
      cache = { at: Date.now(), specs: specs.length ? specs : FALLBACK }
      return cache.specs
    } catch {
      return FALLBACK
    } finally {
      inflight = null
    }
  })()
  return inflight
}

function model(spec: Spec): Model {
  return {
    id: ModelV2.ID.make(spec.id),
    providerID: ProviderV2.ID.make(PROVIDER_ID),
    api: { id: spec.id, url: "claude-agent-sdk://local", npm: "@anthropic-ai/claude-agent-sdk" },
    name: spec.name,
    family: spec.family,
    capabilities: {
      temperature: false,
      reasoning: true,
      attachment: true,
      toolcall: true,
      input: { text: true, audio: false, image: true, video: false, pdf: true },
      output: { text: true, audio: false, image: false, video: false, pdf: false },
      interleaved: true,
    },
    cost: {
      input: spec.cost.input,
      output: spec.cost.output,
      cache: { read: spec.cost.read, write: spec.cost.write },
    },
    limit: { context: spec.context, output: spec.output },
    status: "active",
    options: {},
    headers: {},
    release_date: "2025-09-29",
    variants: {},
  }
}

export async function info(): Promise<Info> {
  const specs = await discover()
  const extra = (process.env.KILO_CLAUDE_MODELS || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)
  for (const id of extra) {
    if (specs.some((item) => item.id === id)) continue
    specs.push({ ...template(id), id, name: id })
  }
  return {
    id: ProviderV2.ID.make(PROVIDER_ID),
    name: PROVIDER_NAME,
    source: "custom",
    env: [],
    options: { engine: "claude-agent-sdk" },
    models: Object.fromEntries(specs.map((spec) => [spec.id, model(spec)])),
  }
}
// kilocode_change end
