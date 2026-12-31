import type { ModelStep, PolicyMode } from "../types"
import type { ChatGroup, ChatScenario, ChatSession } from "./types"

type Layer = Record<string, unknown>

export const doc = (
  options: {
    layer?: Layer
    layers?: Layer[]
    configuration?: Record<string, true>
    maxAgeSeconds?: number
  } = {},
): PolicyMode => ({
  kind: "document",
  layers: options.layers ?? [{ schema_version: 2, ...(options.layer ?? {}) }],
  configuration: options.configuration,
  maxAgeSeconds: options.maxAgeSeconds,
})

export const tools = (value: Record<string, unknown>, extra: Layer = {}): PolicyMode =>
  doc({ layers: [{ schema_version: 2, tools: value, ...extra }] })

export const shell = (value: {
  allowed_shells?: string[]
  fallback: string
  rules: Array<{ pattern: string; action: string }>
}): PolicyMode =>
  doc({
    layer: {
      shell: {
        allowed_shells: value.allowed_shells ?? ["bash", "dash", "ksh", "sh", "zsh", "powershell"],
        fallback: value.fallback,
        rules: value.rules,
      },
    },
  })

export const mcp = (value: { fallback: string; rules: Array<Record<string, unknown>> }, extra: Layer = {}): PolicyMode =>
  doc({ layers: [{ schema_version: 2, mcp_tools: value, ...extra }] })

export const done = (id: string): RegExp => new RegExp(`Finished ${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.`)
export const blocked = (subject: string) =>
  new RegExp(`${subject.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} is blocked by your organization's policy\\.`)
export const fallbackBlocked = (subject: string) =>
  new RegExp(`${subject.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} is blocked by your organization's fallback policy\\.`)
export const oneTime = /Your organization requires a one-time approval for this action\./
export const manual = /Your organization has disabled automatic approval, so this action needs your approval\./

export const customer = doc({
  layers: [
    {
      schema_version: 2,
      shell: {
        allowed_shells: ["bash", "zsh", "powershell"],
        fallback: "ask",
        rules: [
          { pattern: "git log *", action: "allow" },
          { pattern: "git  log ", action: "allow" },
          { pattern: "git branch --list *", action: "allow" },
          { pattern: "git branch --show-current *", action: "allow" },
          { pattern: "git ls-files *", action: "allow" },
          { pattern: "git status *", action: "allow" },
          { pattern: "git show *", action: "allow" },
        ],
      },
    },
    {
      schema_version: 2,
      shell: {
        allowed_shells: ["bash", "zsh", "powershell"],
        fallback: "allow",
        rules: [{ pattern: "Get-Content *", action: "allow" }],
      },
    },
  ],
})

export const patch = [
  "*** Begin Patch",
  "*** Update File: src/allowed.txt",
  "@@",
  "-hello from allowed",
  "+patched allowed",
  "*** End Patch",
].join("\n")

export const readStep = (path: string): ModelStep => ({
  kind: "tool",
  tool: "read",
  args: { filePath: path.startsWith("$") ? path : `$WS/${path}` },
})

export const scenario = (
  id: string,
  title: string,
  group: ChatGroup,
  policy: PolicyMode,
  steps: ModelStep[],
  expect: ChatScenario["expect"],
  checks?: ChatScenario["checks"],
  options?: { notApplicableWhenMissing?: boolean; session?: ChatSession },
): ChatScenario => ({ id, title, group, policy, steps, expect, checks, ...options })
