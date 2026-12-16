import { expect, test } from "bun:test"
import { Schema } from "effect"
import { Automation } from "../../src/automation.js"
import { SessionID } from "../../src/session-id.js"
import { KiloFlowRpc } from "../../src/kilocode/flow.js"

test("encodes and decodes Flow health errors with and without an optional reason", () => {
  const decode = Schema.decodeUnknownSync(KiloFlowRpc.Health)
  const encode = Schema.encodeSync(KiloFlowRpc.Health)

  expect(decode({ status: "healthy" })).toEqual({ status: "healthy" })
  expect(
    decode({
      status: "error",
      message: "Flow directory /workspace no longer exists",
      reason: "directory-missing",
    }),
  ).toEqual({
    status: "error",
    message: "Flow directory /workspace no longer exists",
    reason: "directory-missing",
  })
  expect(encode({ status: "error", message: "Backing schedule missing", reason: undefined })).toEqual({
    status: "error",
    message: "Backing schedule missing",
  })
})

test("treats Flow run sessions as quiet run children", () => {
  expect(Automation.isRunSession(SessionID.make("ses_flow_run_1"))).toBe(true)
  expect(Automation.isRunSession(SessionID.make("ses_aut_run_1"))).toBe(true)
  expect(Automation.isRunSession(SessionID.make("ses_chat"))).toBe(false)
})
