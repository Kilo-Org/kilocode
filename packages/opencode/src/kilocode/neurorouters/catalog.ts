import type { Model } from "@kilocode/sdk/v2"
import type { Provider } from "@opencode-ai/core/models-dev"
import {
  API_URL,
  DEFAULT_MODELS,
  ENV_VAR,
  PROVIDER_ID,
  PROVIDER_NAME,
  type NeuroRoutersModel,
} from "@opencode-ai/core/kilocode/neurorouters/catalog"

export * from "@opencode-ai/core/kilocode/neurorouters/catalog"

function interleaved(spec: NeuroRoutersModel): { field: "reasoning_content" } | false {
  return spec.reasoning ? { field: "reasoning_content" } : false
}

export function toModel(spec: NeuroRoutersModel, url: string): Model {
  return {
    id: spec.id,
    providerID: PROVIDER_ID,
    api: {
      id: spec.id,
      url,
      npm: "@ai-sdk/openai-compatible",
    },
    name: spec.name,
    family: spec.family,
    capabilities: {
      temperature: true,
      reasoning: spec.reasoning,
      attachment: spec.vision,
      toolcall: spec.tools,
      input: {
        text: true,
        audio: false,
        image: spec.vision,
        video: false,
        pdf: false,
      },
      output: {
        text: true,
        audio: false,
        image: false,
        video: false,
        pdf: false,
      },
      interleaved: interleaved(spec),
    },
    cost: {
      input: spec.inputCost,
      output: spec.outputCost,
      cache: {
        read: spec.cacheReadCost,
        write: 0,
      },
    },
    limit: {
      context: spec.context,
      output: spec.output,
    },
    status: "active",
    options: {},
    headers: {},
    release_date: "",
  }
}

function toCatalogModel(spec: NeuroRoutersModel): Provider["models"][string] {
  return {
    id: spec.id,
    name: spec.name,
    family: spec.family,
    release_date: "",
    attachment: spec.vision,
    reasoning: spec.reasoning,
    temperature: true,
    tool_call: spec.tools,
    interleaved: interleaved(spec),
    cost: {
      input: spec.inputCost,
      output: spec.outputCost,
      cache_read: spec.cacheReadCost,
    },
    limit: {
      context: spec.context,
      output: spec.output,
    },
    modalities: {
      input: spec.vision ? ["text", "image"] : ["text"],
      output: ["text"],
    },
  }
}

export const CatalogProvider = {
  id: PROVIDER_ID,
  name: PROVIDER_NAME,
  description: "Unified OpenAI-compatible API across frontier and open-weight models.",
  env: [ENV_VAR],
  api: API_URL,
  npm: "@ai-sdk/openai-compatible",
  models: Object.fromEntries(DEFAULT_MODELS.map((spec) => [spec.id, toCatalogModel(spec)])),
} satisfies Provider

export function overlay(providers: Record<string, Provider>): Record<string, Provider> {
  return { ...providers, [PROVIDER_ID]: CatalogProvider }
}
