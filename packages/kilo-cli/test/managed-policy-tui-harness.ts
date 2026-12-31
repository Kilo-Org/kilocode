import type { ModelStep, PolicyMode } from "@kilocode/kilo-e2e/managed-policy/fixture"
import type { Tui } from "../script/managed-policy/tmux"

type ReadAction = "allow" | "ask" | "deny"

export class FakeFixture {
  stopCalls = 0
  env: Record<string, string> = { HOME: "/tmp/fake-home" }
  workspace = "/tmp/fake-workspace"
  serverBase = "http://fixture.test"
  browserLog = "/tmp/fake-workspace/browser.log"
  policies: PolicyMode[] = []
  scripts: ModelStep[][] = []
  fetches: number[] = []
  revision = 0
  readMode: ReadAction = "allow"
  flags = { hideDollars: false, unrestrictedDeny: false, byokDeny: false }
  missing: string[] = []
  mcp: unknown[] = []
  countersReset = 0

  mcpUrl(name: string) {
    return `http://fixture.test/mcp/${name}`
  }

  stop() {
    this.stopCalls++
  }

  setPolicy(policy: PolicyMode) {
    this.policies.push(policy)
    this.revision++
    const layer = policy.kind === "document" ? policy.layers?.[0] : undefined
    const tools = layer?.tools
    if (tools && typeof tools === "object" && "read" in tools && !Array.isArray(tools)) {
      const value = (tools as Record<string, unknown>).read
      if (value === "allow" || value === "ask" || value === "deny") this.readMode = value
    }
    this.flags.unrestrictedDeny = layer?.unrestricted_mode === "deny"
    const configuration = policy.kind === "document" ? policy.configuration : undefined
    this.flags.hideDollars = configuration?.hide_session_dollar_values === true
    this.flags.byokDeny = configuration?.disable_client_byok === true
    return this.revision
  }

  setScript(script: ModelStep[]) {
    this.scripts.push(script)
  }

  resetCounters() {
    this.countersReset++
    this.fetches = []
  }

  toolResults() {
    if (this.readMode === "deny") {
      return [
        "Blocked by your organization's policy",
        "Tool \"read\" is blocked by your organization's policy.",
      ]
    }
    return ["hello from allowed"]
  }

  mcpCalls() {
    return this.mcp
  }

  missingTools() {
    return this.missing
  }

  policyFetches() {
    return [...this.fetches]
  }

  authorizeBrowser(url: string, outcome: "approve" | "deny") {
    return `${url}/callback?outcome=${outcome}`
  }
}

export type FakeTuiHandlers = {
  onSend?: (tui: FakeTui, text: string) => void
  onEnter?: (tui: FakeTui) => void
  onEscape?: (tui: FakeTui) => void
  onRaw?: (tui: FakeTui) => string
  onStop?: (tui: FakeTui) => void | Promise<void>
  onClick?: (name: string) => string | undefined
}

export class FakeTui implements Tui {
  socket = "fake"
  env: Record<string, string> = { HOME: "/tmp/fake-home" }
  screenText = "Fix a TODO in the codebase"
  rawText = "Fix a TODO in the codebase"
  sent: string[] = []
  events: string[] = []
  enters = 0
  escapes = 0
  clicks: string[] = []
  logs: { name: string; text: string }[] = []
  stopped = false
  handlers: FakeTuiHandlers

  constructor(handlers: FakeTuiHandlers = {}) {
    this.handlers = handlers
  }

  raw() {
    return this.handlers.onRaw ? this.handlers.onRaw(this) : this.rawText
  }

  screen() {
    return this.screenText
  }

  dialog() {
    return this.screenText
  }

  toast() {
    return this.screenText
  }

  send(text: string) {
    this.sent.push(text)
    this.events.push(`send:${text}`)
    this.handlers.onSend?.(this, text)
  }

  key(name: string) {
    this.events.push(`key:${name}`)
    if (name === "Enter") this.enter()
    if (name === "Escape") this.escape()
  }

  enter() {
    this.enters++
    this.events.push("enter")
    this.handlers.onEnter?.(this)
  }

  escape() {
    this.escapes++
    this.events.push("escape")
    this.handlers.onEscape?.(this)
  }

  async click(name: string) {
    this.clicks.push(name)
    this.events.push(`click:${name}`)
    const value = this.handlers.onClick?.(name) ?? `screenshots/${name}.png`
    if (!value) throw new Error(`Screenshot missing for ${name}`)
    return value
  }

  shot(name: string) {
    this.clicks.push(name)
    this.events.push(`shot:${name}`)
    return this.handlers.onClick?.(name) ?? `screenshots/${name}.png`
  }

  log(name: string, text: string) {
    this.logs.push({ name, text })
  }

  async stop() {
    this.stopped = true
    await this.handlers.onStop?.(this)
  }
}

export function promptId(prompt: string) {
  return /^E2E ([A-Za-z0-9-]+):/.exec(prompt)?.[1]
}

export function autoFetches(fixture: FakeFixture) {
  return async (_tui: Tui, _fx: unknown, revision: number) => {
    fixture.fetches.push(revision)
  }
}
