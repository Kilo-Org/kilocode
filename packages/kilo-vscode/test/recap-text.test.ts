import { describe, expect, test } from "bun:test"
import { KiloRecapRpc } from "@opencode/schema/kilocode/recap"
import { SessionID } from "@opencode/schema/session-id"
import { visibleRecap } from "../webview-ui/src/v2/recap-text"

const sessionID = SessionID.make("ses_recap")

function recap(status: KiloRecapRpc.Status, text?: string) {
  return KiloRecapRpc.State.make({
    sessionID,
    status,
    updatedAt: Date.now(),
    ...(text === undefined ? {} : { text }),
  })
}

describe("visibleRecap", () => {
  test("shows only a finished recap with a complete sentence", () => {
    expect(visibleRecap(undefined)).toBeUndefined()
    expect(visibleRecap(null)).toBeUndefined()
    expect(visibleRecap(recap("generating", "Login refresh works."))).toBeUndefined()
    expect(visibleRecap(recap("dismissed", "Login refresh works."))).toBeUndefined()
    expect(visibleRecap(recap("ready"))).toBeUndefined()
    expect(visibleRecap(recap("ready", "   "))).toBeUndefined()
    expect(visibleRecap(recap("ready", "Login refresh works."))?.text).toBe("Login refresh works.")
  })

  test("hides a recap an earlier generator clipped, but keeps an ellipsis inside a sentence", () => {
    for (const text of ["Next, verify the examples…", "Next, verify the examples...", "Next, verify the examples…  "]) {
      expect(visibleRecap(recap("ready", text))).toBeUndefined()
    }
    expect(visibleRecap(recap("ready", "We tried A…, then B."))?.text).toBe("We tried A…, then B.")
  })
})
