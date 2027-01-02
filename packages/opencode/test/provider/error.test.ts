import { describe, expect, test } from "bun:test"
import { ProviderError } from "@/provider/error"

describe("provider stream errors", () => {
  test("retries provider stream errors without a code", () => {
    const messages = [
      "The model is currently at capacity due to high demand. Please try again in a few minutes, or use a higher service tier for priority processing: https://docs.x.ai/developers/advanced-api-usage/priority-processing",
      "The model is temporarily unavailable.",
    ]

    for (const message of messages)
      expect(
        ProviderError.parseStreamError({
          type: "error",
          error: { message },
        }),
      ).toEqual({
        type: "api_error",
        message,
        isRetryable: true,
        responseBody: JSON.stringify({ type: "error", error: { message } }),
      })
  })

  test("retries bare provider-native channel errors", () => {
    const frame = {
      message: "No available channel for model claude-opus-5-5 under group auto (retry) (request id: test)",
      type: "new_api_error",
      param: "",
      code: "get_channel_failed",
    }

    expect(ProviderError.parseStreamError(frame)).toEqual({
      type: "api_error",
      message: frame.message,
      isRetryable: true,
      responseBody: JSON.stringify(frame),
    })
  })

  test("does not treat unrelated typed frames as errors", () => {
    expect(
      ProviderError.parseStreamError({
        type: "response.created",
        code: "get_channel_failed",
        message: "No available channel",
      }),
    ).toBeUndefined()
  })
})
