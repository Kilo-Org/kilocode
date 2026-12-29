import { appendFileSync } from "node:fs"
import { assertNoSecrets, redactSecrets, SecretFieldError } from "@kilocode/kilo-e2e/redact"
import { UsageError } from "./errors"

export const SESSION_EVENTS_FILE = "session-events.jsonl"

export type SessionInteraction = {
  id: string
  title: string
  prompt: string
  expected: string
}

export const SESSION_INTERACTIONS: Record<string, SessionInteraction> = {
  "workbench-input": {
    id: "workbench-input",
    title: "Real workbench click, keyboard input and visible result",
    prompt: "E2E workbench-input: verify real webview input",
    expected: "Finished workbench-input.",
  },
}

export function listSessionInteractions(): SessionInteraction[] {
  return Object.values(SESSION_INTERACTIONS)
}

export function resolveSessionInteraction(id: string): SessionInteraction {
  const session = Object.hasOwn(SESSION_INTERACTIONS, id) ? SESSION_INTERACTIONS[id] : undefined
  if (!session) {
    throw new UsageError(
      `Unknown session interaction "${id}"; available: ${listSessionInteractions()
        .map((entry) => entry.id)
        .join(", ")}`,
    )
  }
  return session
}

export type SessionEvent = {
  schemaVersion: 1
  session: string
  sequence: number
  offsetMs: number
  kind: "session.start" | "step" | "session.end"
  step: string
  action: "session" | "launch" | "install" | "ready" | "click" | "keyboard" | "assert" | "screenshot"
  status: "started" | "passed" | "failed"
  detail?: string
}

export type SessionEventInput = Pick<SessionEvent, "kind" | "step" | "action" | "status"> & { detail?: string }

export type SessionRecorder = {
  file: string
  events: SessionEvent[]
  emit(input: SessionEventInput): SessionEvent
}

function sanitize(value: string): string {
  const clean = redactSecrets(value)
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300)
  try {
    assertNoSecrets(clean)
    return clean
  } catch (error) {
    if (error instanceof SecretFieldError) return "[redacted secret-like detail]"
    throw error
  }
}

export function createSessionRecorder(session: SessionInteraction, file: string): SessionRecorder {
  const started = Date.now()
  const state = { offset: 0 }
  const events: SessionEvent[] = []
  const emit = (input: SessionEventInput): SessionEvent => {
    const offset = Math.max(state.offset, Date.now() - started)
    state.offset = offset
    const detail = input.detail === undefined ? undefined : sanitize(input.detail)
    const event: SessionEvent = {
      schemaVersion: 1,
      session: session.id,
      sequence: events.length + 1,
      offsetMs: offset,
      kind: input.kind,
      step: input.step,
      action: input.action,
      status: input.status,
      ...(detail ? { detail } : {}),
    }
    events.push(event)
    appendFileSync(file, `${JSON.stringify(event)}\n`, { mode: 0o600 })
    return event
  }
  return { file, events, emit }
}
