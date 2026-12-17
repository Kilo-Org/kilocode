import type { Model } from "@kilocode/sdk/v2"
import type { Provider } from "@opencode-ai/core/models-dev"
import {
  DEFAULT_BASES,
  PROVIDER_ID,
  SERVING_URL,
  variants,
  type BaseSpec,
} from "@opencode-ai/core/kilocode/tinker/catalog"
import type { TinkerEntry } from "@opencode-ai/core/kilocode/tinker/discovery"

export * from "@opencode-ai/core/kilocode/tinker/catalog"

function buildModel(input: {
  id: string
  name: string
  base: BaseSpec
  url: string
  releaseDate?: string
  description?: string
  extra?: Record<string, unknown>
}): Model {
  const base = input.base
  return {
    id: input.id,
    providerID: PROVIDER_ID,
    api: {
      id: input.id,
      url: input.url,
      npm: "@ai-sdk/openai-compatible",
    },
    name: input.name,
    family: base.family,
    capabilities: {
      temperature: true,
      reasoning: true,
      attachment: base.vision,
      toolcall: true,
      input: {
        text: true,
        audio: false,
        image: base.vision,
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
      interleaved: {
        field: "reasoning_content",
      },
    },
    cost: {
      input: base.inputCost,
      output: base.outputCost,
      cache: {
        read: base.cacheCost,
        write: 0,
      },
    },
    limit: {
      context: base.context,
      output: base.output,
    },
    status: "active",
    options: {
      ...(input.description ? { description: input.description } : {}),
      ...input.extra,
    },
    headers: {},
    release_date: input.releaseDate ?? "",
    variants: variants(base.efforts),
  }
}

function catalogEntry(base: BaseSpec): Provider["models"][string] {
  return {
    id: base.id,
    name: base.name,
    family: base.family,
    release_date: "",
    attachment: base.vision,
    reasoning: true,
    ...(base.efforts.length > 0 ? { reasoning_options: [{ type: "effort", values: [...base.efforts] }] } : {}),
    temperature: true,
    tool_call: true,
    interleaved: {
      field: "reasoning_content",
    },
    cost: {
      input: base.inputCost,
      output: base.outputCost,
      cache_read: base.cacheCost,
    },
    limit: {
      context: base.context,
      output: base.output,
    },
    modalities: {
      input: base.vision ? ["text", "image"] : ["text"],
      output: ["text"],
    },
  }
}

export const CatalogProvider = {
  id: PROVIDER_ID,
  name: "Tinker",
  description: "Serve your Tinker fine-tuned checkpoints and serverless base models.",
  env: ["TINKER_API_KEY"],
  api: SERVING_URL,
  npm: "@ai-sdk/openai-compatible",
  models: Object.fromEntries(DEFAULT_BASES.map((base) => [base.id, catalogEntry(base)])),
} satisfies Provider

export function overlay(providers: Record<string, Provider>): Record<string, Provider> {
  return { ...providers, [PROVIDER_ID]: CatalogProvider }
}

export function toModel(entry: TinkerEntry, url: string): Model {
  return buildModel({
    id: entry.id,
    name: entry.name,
    base: entry.base,
    url,
    releaseDate: entry.releaseDate,
    description: entry.description,
    extra: {
      subtitle: entry.subtitle,
      facts: entry.facts,
      tinkerKind: entry.kind,
      tinkerBaseModel: entry.base.name,
      ...(entry.checkpoint ? { tinkerCheckpoint: entry.checkpoint } : {}),
    },
  })
}
