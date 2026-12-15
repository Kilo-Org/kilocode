import { expect, test } from "bun:test"
import type { SessionMessageIdle } from "@opencode/client"
import { createRoot } from "solid-js"
import { events } from "../webview-ui/src/v2/events"
import {
  createModelReadiness,
  retryInput,
  retryLabel,
  retryTarget,
  unavailableModel,
} from "../webview-ui/src/v2/model-retry"

const error = { type: "provider.no-route", message: "Model unavailable: example/demo-1.2" }

test("retry labels recognize provider envelopes and leave unrelated errors alone", () => {
  const t = (key: string) => key
  const message = JSON.stringify({ error: { code: "temporarily_unavailable" } })
  expect(retryLabel({ type: "provider.error", message }, t)).toBe("session.provider.unavailable")
  expect(retryLabel({ type: "provider.error", message: "503", response: { body: message } }, t)).toBe(
    "session.provider.unavailable",
  )
  expect(retryLabel(error, t)).toBe("session.model.connecting")
  expect(retryLabel({ type: "provider.error", message: "Out of credits" }, t)).toBe("Out of credits")
})

test("model readiness before the first step is scoped to its session and ends at step start or failure", () => {
  createRoot((dispose) => {
    const stream = events()
    const next = createModelReadiness(stream)
    const event = { id: "evt_1", created: 1, durable: { aggregateID: "ses_a", seq: 1, version: 1 } } as const
    const status = { type: "retry", attempt: 1, next: 20, message: "provider.no-route" } as const
    const data = { sessionID: "ses_a", status }
    stream.emit({ ...event, type: "session.status", data })
    stream.emit({ ...event, type: "session.status", data: { ...data, sessionID: "ses_b" } })
    expect(next("ses_a")).toBe(20)
    stream.emit({ ...event, type: "session.status", data: { sessionID: "ses_a", status: { type: "busy" } } })
    expect(next("ses_a")).toBeUndefined()
    stream.emit({ ...event, type: "session.status", data })
    stream.emit({
      ...event,
      type: "session.step.started",
      data: {
        sessionID: "ses_a",
        assistantMessageID: "msg_1",
        agent: "code",
        model: { providerID: "example", id: "demo" },
        started: 20,
      },
    })
    expect(next("ses_a")).toBeUndefined()
    expect(next("ses_b")).toBe(20)
    stream.emit({ ...event, type: "session.execution.failed", data: { sessionID: "ses_b", error } })
    expect(next("ses_b")).toBeUndefined()
    stream.emit({ ...event, type: "session.status", data })
    stream.emit({
      ...event,
      type: "session.moved",
      data: { sessionID: "ses_a", location: { directory: "/new" }, projectID: "project" },
    })
    expect(next("ses_a")).toBeUndefined()
    stream.emit({ ...event, type: "session.status", data })
    stream.emit({
      ...event,
      type: "session.deleted",
      durable: { ...event.durable, version: 2 },
      data: { sessionID: "ses_a" },
    })
    expect(next("ses_a")).toBeUndefined()
    dispose()
  })
})

test("only the current failure can resume and each failure has one stable continuation ID", () => {
  const failed: SessionMessageIdle = { id: "msg_1", type: "idle", outcome: "failed", error, time: { created: 1 } }
  expect(unavailableModel(error)).toBe("example/demo-1.2")
  expect(
    unavailableModel({
      ...error,
      message:
        "Model unavailable: azure-cognitive-services/demo. This provider has been deprecated; use azure/demo instead.",
    }),
  ).toBe("azure-cognitive-services/demo")
  expect(unavailableModel({ ...error, type: "provider.auth" })).toBeUndefined()
  expect(retryTarget([failed])).toBe(failed.id)
  expect(
    retryTarget([
      {
        type: "assistant",
        id: "msg_step",
        agent: "code",
        model: { providerID: "example", id: "demo" },
        time: { created: 0 },
        content: [],
        error,
      },
      failed,
    ]),
  ).toBe("msg_step")
  expect(retryTarget([failed, { ...failed, id: "msg_2", outcome: "succeeded", error: undefined }])).toBeUndefined()
  const first = retryInput("ses_a", failed.id)
  expect(retryInput("ses_a", failed.id).id).toBe(first.id)
  expect(retryInput("ses_a", "msg_2").id).not.toBe(first.id)
})
