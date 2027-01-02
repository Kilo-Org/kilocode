import type { FixtureOptions, ModelStep, PolicyMode, ProfileOptions } from "../types"

export type ChatGroup = "BIN" | "TOOL" | "SHELL" | "KEYS" | "MCP" | "CUSTOM" | "CUSTOMER"
export type ChatSession = "default" | "apply-patch" | "local-permissions" | "code-mode" | "custom-tools"

export type ChatContext = { base: string; catalogUrl: string; otherUrl: string }

export type ChatScenario = {
  id: string
  title: string
  group: ChatGroup
  session?: ChatSession
  policy: PolicyMode
  steps: ModelStep[]
  expect: { kind: "error" | "prompt" | "success"; match: RegExp; attribution: string; avoid?: RegExp }
  prompt?: string
  checks?: {
    mcpCalls?: number
    sideEffectAbsent?: boolean
    absent?: RegExp
    present?: RegExp
    toolResultPresent?: RegExp
    fileExists?: string[]
  }
  notApplicableWhenMissing?: boolean
}

export type UiScenario = {
  id: string
  title: string
  action: "providers" | "autoApproveSettings" | "about" | "shield" | "profile" | "turn" | "org-switch"
  policy: PolicyMode
  profile?: ProfileOptions
  fixture?: FixtureOptions
  loginOnly?: boolean
  orgSwitch?: "approve" | "deny" | "cancel"
  prompt?: string
  resolvePolicy?: PolicyMode
  expect: {
    text?: RegExp
    errorCard?: RegExp
    absent?: RegExp
    textAfter?: RegExp
    absentAfter?: RegExp
    tooltip?: RegExp
    cost?: "visible" | "hidden"
    switchState?: boolean
  }
  attribution: string
}

export type ManagedPolicyCatalogEntry = {
  id: string
  title: string
  group: string
  session?: ChatSession
}

export type CloudHistoryScenario = {
  id: string
  title: string
  group: "HIST"
  expected: string
  attribution: string
}
