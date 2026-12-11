import { describe, it, expect } from "bun:test"
import { buildFeedbackPayload } from "../../webview-ui/src/context/feedback-payload"

describe("buildFeedbackPayload", () => {
  const target = { sessionID: "ses_xyz", messageID: "msg_abc" }

  it("sends only a separate route locator and low-cardinality rating", () => {
    const input = {
      ...target,
      providerID: "kilo",
      modelID: "example",
      parentMessageID: "msg_parent",
      next: "up" as const,
    }
    expect(buildFeedbackPayload(input)).toEqual({ target, properties: { rating: "up" } })
  })

  it("keeps the previous rating when clearing feedback", () => {
    expect(buildFeedbackPayload({ ...target, next: null }, "down")).toEqual({
      target,
      properties: { rating: "cleared", previousRating: "down" },
    })
  })
})
