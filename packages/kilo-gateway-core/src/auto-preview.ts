// Live Auto Model draft preview client and classifier taxonomy adapter.
// Mirrors `POST /api/v1/auto-routing/preview` (Kilo-Org/cloud#13808) and the taxonomy projection
// in `apps/web/src/lib/auto-model-preview/gateway-client.ts` (Kilo-Org/cloud#13795).

import { Effect, Option, Schema } from "effect"
import { KiloServer } from "./server.js"

export const PREVIEW_PATH = "/auto-routing/preview"
export const MAX_PROMPT_CHARS = 8_000
export const DEFAULT_TIMEOUT_MS = 10_000

export type Profile = "efficient" | "frontier"
export type RiskLevel = "low" | "medium" | "high"
export type TaskFit = "low" | "medium" | "high" | "very_high"

export type PreviewErrorKind =
  | "unauthorized"
  | "not_available_in_this_mode"
  | "rate_limited"
  | "payment_required"
  | "forbidden"
  | "invalid"
  | "unavailable"

export class PreviewError extends Error {
  readonly kind: PreviewErrorKind

  constructor(kind: PreviewErrorKind, message: string) {
    super(message)
    this.name = "AutoPreviewError"
    this.kind = kind
  }
}

export interface CurrentModel {
  readonly providerID: string
  readonly id: string
  readonly name?: string
  readonly cost?: {
    readonly input: number
    readonly output: number
  }
}

export interface PreviewInput {
  readonly prompt: string
  readonly agent?: string
  readonly currentModel?: CurrentModel
  readonly profile?: Profile
}

export interface PreviewRisk {
  readonly level: RiskLevel
  readonly detail?: string
}

export interface PreviewAttributes {
  readonly contextComplexity: string | null
  readonly reasoningComplexity: string | null
  readonly risk: PreviewRisk | null
  readonly executionMode: string | null
  readonly toolsRequired: boolean | null
}

export interface PreviewCandidate {
  readonly modelID: string
  readonly modelName: string
  readonly estimatedCostUsd: number | null
  readonly taskFit: TaskFit
  readonly predicted: boolean
  readonly current?: boolean
}

export interface PreviewRecommendation {
  readonly suggestedProfile: Profile
  readonly reason: string
}

export interface PreviewSelection {
  readonly modelID: string
  readonly modelName: string
  readonly rationale: string | null
}

export interface PreviewResult {
  readonly profile: Profile
  readonly task: {
    readonly category: string
    readonly summary: string
  }
  readonly attributes: PreviewAttributes
  readonly selection: PreviewSelection | null
  readonly candidates: readonly PreviewCandidate[]
  readonly recommendation: PreviewRecommendation | null
  readonly illustrative: boolean
}

export const GatewayPreviewResponse = Schema.Struct({
  model: Schema.NullOr(Schema.String),
  taskType: Schema.String,
  subtaskType: Schema.String,
  classifierAttributes: Schema.Struct({
    contextComplexity: Schema.Literals(["small", "medium", "large"]),
    reasoningComplexity: Schema.Literals(["low", "medium", "high"]),
    riskLevel: Schema.Literals(["low", "medium", "high"]),
    executionMode: Schema.Literals(["answer_only", "code_change", "command_execution", "multi_step_project"]),
    requiresTools: Schema.Boolean,
  }),
})
export type GatewayPreviewResponse = typeof GatewayPreviewResponse.Type

const decodeGatewayResponse = Schema.decodeUnknownOption(GatewayPreviewResponse)

const CONTEXT_COMPLEXITY_LABELS: Record<
  GatewayPreviewResponse["classifierAttributes"]["contextComplexity"],
  string
> = {
  small: "Small",
  medium: "Medium",
  large: "Large",
}

const REASONING_COMPLEXITY_LABELS: Record<
  GatewayPreviewResponse["classifierAttributes"]["reasoningComplexity"],
  string
> = {
  low: "Low",
  medium: "Medium",
  high: "High",
}

const EXECUTION_MODE_LABELS: Record<
  GatewayPreviewResponse["classifierAttributes"]["executionMode"],
  string
> = {
  answer_only: "Answer only",
  code_change: "Code change",
  command_execution: "Command execution",
  multi_step_project: "Multi-step project",
}

interface SubtypeEntry {
  readonly label: string
  readonly description: string
}

interface TaskEntry {
  readonly label: string
  readonly description: string
  readonly subtypes: Record<string, SubtypeEntry>
}

// Mirror of `packages/auto-routing-contracts/src/classifier/taxonomy.json` (version 1) in Kilo-Org/cloud.
const TASK_TAXONOMY: Record<string, TaskEntry> = {
  implementation: {
    label: "Implementation",
    description:
      "The user wants new or changed functionality, code, tests, or generated artifacts that add behavior or capability.",
    subtypes: {
      feature_development: {
        label: "Feature Development",
        description: "Adding user-facing or system-facing behavior with product or runtime impact.",
      },
      code_generation: {
        label: "Code Generation",
        description:
          "Creating code, schemas, config, or structured artifacts from a clear specification where integration complexity is limited.",
      },
      test_creation: {
        label: "Test Creation",
        description: "Adding new tests, fixtures, or validation coverage for behavior that is not primarily broken.",
      },
    },
  },
  debugging: {
    label: "Debugging",
    description: "The user wants to understand, reproduce, or fix broken, failing, flaky, or unexpected behavior.",
    subtypes: {
      bug_fixing: {
        label: "Bug Fixing",
        description: "Changing code or configuration to correct confirmed broken behavior.",
      },
      test_repair: {
        label: "Test Repair",
        description: "Fixing failing, flaky, outdated, or incorrectly specified tests.",
      },
      root_cause_analysis: {
        label: "Root Cause Analysis",
        description: "Tracing where and why a failure occurs before deciding whether or how to fix it.",
      },
    },
  },
  refactoring: {
    label: "Refactoring",
    description:
      "The user wants behavior-preserving improvement to structure, maintainability, boundaries, naming, or architecture.",
    subtypes: {
      code_cleanup: {
        label: "Code Cleanup",
        description: "Small to medium behavior-preserving simplification, naming, deduplication, formatting, or organization.",
      },
      architecture_improvement: {
        label: "Architectural Improvement",
        description:
          "Changing internal boundaries, dependencies, or module structure to improve maintainability or scalability while preserving behavior.",
      },
      migration: {
        label: "Migration",
        description: "Moving code, configuration, data, APIs, or dependencies from one pattern or platform to another.",
      },
    },
  },
  planning_design: {
    label: "Planning and Design",
    description:
      "The user wants a plan, architecture, technical design, taxonomy, tradeoff analysis, or system shape before implementation.",
    subtypes: {
      architecture_design: {
        label: "Architecture Design",
        description: "Designing components, boundaries, dependencies, data flow, and system responsibilities.",
      },
      technical_planning: {
        label: "Technical Planning",
        description: "Creating an implementation plan, rollout plan, sequence of steps, or engineering approach.",
      },
      system_design: {
        label: "System Design",
        description: "Reasoning about scale, reliability, data contracts, failure modes, interfaces, and operational behavior.",
      },
    },
  },
  investigation: {
    label: "Investigation",
    description:
      "The user wants exploration, understanding, evidence, or research before deciding whether to change anything.",
    subtypes: {
      repo_exploration: {
        label: "Repository Exploration",
        description:
          "Searching files, package metadata, configs, tests, commits, or local runtime state to locate relevant code or patterns.",
      },
      codebase_understanding: {
        label: "Codebase Understanding",
        description: "Explaining how existing code works, including contracts, data flow, dependencies, or behavior.",
      },
      external_research: {
        label: "External Research",
        description:
          "Using external docs, package pages, APIs, or web sources to understand current third-party behavior.",
      },
    },
  },
  agentic_execution: {
    label: "Agentic Execution",
    description:
      "The user primarily wants the agent to operate tools, run commands, inspect state, or complete an operational workflow.",
    subtypes: {
      tool_usage: {
        label: "Tool Usage",
        description: "Using browser, API, filesystem, search, or specialized tools as the primary requested action.",
      },
      terminal_operations: {
        label: "Terminal Operations",
        description: "Running shell commands, package scripts, local services, tmux sessions, or process inspection as the primary work.",
      },
      multi_step_execution: {
        label: "Multi-step Execution",
        description:
          "Coordinating several tool or environment operations to reach a concrete operational outcome.",
      },
    },
  },
}

function humanize(value: string): string {
  const words = value.replace(/_/g, " ").trim()
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : value
}

function lookupTask(taskType: string, subtaskType: string): { readonly category: string; readonly summary: string } {
  const task = Object.hasOwn(TASK_TAXONOMY, taskType) ? TASK_TAXONOMY[taskType] : undefined
  const subtask = task && Object.hasOwn(task.subtypes, subtaskType) ? task.subtypes[subtaskType] : undefined
  const taskLabel = task?.label ?? humanize(taskType)
  const subtaskLabel = subtask?.label ?? humanize(subtaskType)
  return {
    category: `${taskLabel} · ${subtaskLabel}`,
    summary: subtask?.description ?? task?.description ?? "",
  }
}

export function isAutoModelID(id: string): boolean {
  const lower = id.toLowerCase()
  return lower.startsWith("kilo-auto/") || lower.startsWith("auto-")
}

export function resolveProfile(input: {
  readonly profile?: Profile
  readonly currentModel?: { readonly id: string }
}): Profile {
  if (input.profile) return input.profile
  if (!input.currentModel || !isAutoModelID(input.currentModel.id)) return "efficient"
  return input.currentModel.id.toLowerCase().includes("frontier") ? "frontier" : "efficient"
}

export function normalizePrompt(prompt: string): string {
  return prompt.trim().slice(0, MAX_PROMPT_CHARS)
}

export function previewUrl(base?: string, env: Record<string, string | undefined> = process.env): string {
  return `${KiloServer.gateway(base, env)}${PREVIEW_PATH}`
}

/**
 * Projects the live `POST /api/v1/auto-routing/preview` payload onto `PreviewResult`.
 * Candidate comparisons and profile recommendations stay empty/`null` until T26 lands.
 */
export function mapGatewayResponse(input: {
  readonly profile: Profile
  readonly gateway: GatewayPreviewResponse
  readonly resolveModelName?: (modelID: string) => string | undefined
}): PreviewResult {
  const { model, taskType, subtaskType, classifierAttributes } = input.gateway
  const resolved = model ? input.resolveModelName?.(model)?.trim() || model : null
  return {
    profile: input.profile,
    task: lookupTask(taskType, subtaskType),
    attributes: {
      contextComplexity: CONTEXT_COMPLEXITY_LABELS[classifierAttributes.contextComplexity],
      reasoningComplexity: REASONING_COMPLEXITY_LABELS[classifierAttributes.reasoningComplexity],
      risk: { level: classifierAttributes.riskLevel },
      executionMode: EXECUTION_MODE_LABELS[classifierAttributes.executionMode],
      toolsRequired: classifierAttributes.requiresTools,
    },
    selection: model
      ? {
          modelID: model,
          modelName: resolved ?? model,
          rationale: null,
        }
      : null,
    candidates: [],
    recommendation: null,
    illustrative: false,
  }
}

export function mapGatewayStatus(status: number): PreviewError {
  if (status === 429) return new PreviewError("rate_limited", "Preview rate limit reached. Try again in a moment.")
  if (status === 401) return new PreviewError("unauthorized", "Sign in again to preview Auto Model selection.")
  if (status === 402) return new PreviewError("payment_required", "Add credits to preview Auto Model selection.")
  if (status === 403)
    return new PreviewError("forbidden", "Auto Model preview is not allowed by your current organization settings.")
  if (status === 400 || status === 413) return new PreviewError("invalid", "Prompt could not be previewed.")
  return new PreviewError("unavailable", "Auto Model preview is temporarily unavailable.")
}

export interface RequestInput {
  readonly url: string
  readonly headers?: Record<string, string>
  readonly prompt: string
  readonly profile: Profile
  readonly resolveModelName?: (modelID: string) => string | undefined
  readonly timeoutMs?: number
  readonly fetch?: (url: string, init: RequestInit) => Promise<Response>
}

export function request(input: RequestInput): Effect.Effect<PreviewResult, PreviewError> {
  return Effect.gen(function* () {
    const prompt = normalizePrompt(input.prompt)
    if (!prompt) return yield* Effect.fail(new PreviewError("invalid", "Prompt is required to preview Auto Model selection"))
    const send = input.fetch ?? fetch
    const timeout = Math.max(1, input.timeoutMs ?? DEFAULT_TIMEOUT_MS)
    const headers = new Headers(input.headers)
    headers.set("content-type", "application/json")

    const response = yield* Effect.tryPromise({
      try: (signal) =>
        send(input.url, {
          method: "POST",
          headers,
          body: JSON.stringify({ prompt, profile: input.profile }),
          redirect: "error",
          cache: "no-store",
          signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
        }),
      catch: (cause) =>
        cause instanceof PreviewError
          ? cause
          : new PreviewError("unavailable", "Auto Model preview is temporarily unavailable."),
    })

    if (!response.ok) return yield* Effect.fail(mapGatewayStatus(response.status))

    const body = yield* Effect.tryPromise({
      try: () => response.json(),
      catch: () => new PreviewError("unavailable", "Auto Model preview returned an invalid response."),
    })

    const parsed = decodeGatewayResponse(body)
    if (Option.isNone(parsed)) {
      return yield* Effect.fail(new PreviewError("unavailable", "Auto Model preview returned an unexpected response."))
    }

    return mapGatewayResponse({
      profile: input.profile,
      gateway: parsed.value,
      resolveModelName: input.resolveModelName,
    })
  })
}
