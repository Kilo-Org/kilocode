import { expect, test } from "bun:test"
import { parseSessionRequestEvent, type SessionRequestEvent } from "../src/agent-manager/session-activity-events"

const request = (kind: SessionRequestEvent["kind"], add: boolean, id: string): SessionRequestEvent => ({
  sessionID: "s1",
  id,
  kind,
  add,
})

test("parses permission and question lifecycle events", () => {
  expect(parseSessionRequestEvent("permission.asked", { id: "p1", sessionID: "s1" })).toEqual(request("permission", true, "p1"))
  expect(parseSessionRequestEvent("permission.replied", { requestID: "p1", sessionID: "s1" })).toEqual(request("permission", false, "p1"))
  expect(parseSessionRequestEvent("permission.replied", { id: "p2", sessionID: "s1" })).toEqual(request("permission", false, "p2"))
  expect(parseSessionRequestEvent("form.created", { form: { id: "f1", sessionID: "s1" } })).toEqual(request("question", true, "f1"))
  for (const type of ["form.replied", "form.cancelled"]) {
    expect(parseSessionRequestEvent(type, { id: "f1", sessionID: "s1" })).toEqual(request("question", false, "f1"))
    expect(parseSessionRequestEvent(type, { requestID: "f2", sessionID: "s1" })).toEqual(request("question", false, "f2"))
  }
})

test("ignores malformed permission and question payloads", () => {
  const malformed: Array<[unknown, unknown]> = [
    ["permission.asked", { sessionID: "s1" }],
    ["permission.asked", { id: "p1", sessionID: 5 }],
    ["permission.replied", { requestID: "", sessionID: "s1" }],
    ["form.created", { form: null }],
    ["form.created", { form: { id: "f1" } }],
    ["form.replied", null],
    ["form.cancelled", { id: "f1", sessionID: 5 }],
    ["session.idle", { id: "p1", sessionID: "s1" }],
  ]
  for (const [type, data] of malformed) expect(parseSessionRequestEvent(type, data)).toBeUndefined()
})
