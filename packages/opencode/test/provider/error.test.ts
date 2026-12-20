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

  test("retries provider-native get_channel_failed errors without the error envelope", () => {
    const body = {
      message: "No available channel for model claude-opus-5-5 under group auto (retry) (request id: abc)",
      type: "new_api_error",
      param: "",
      code: "get_channel_failed",
    }
    expect(ProviderError.parseStreamError(body)).toEqual({
      type: "api_error",
      message: body.message,
      isRetryable: true,
      responseBody: JSON.stringify(body),
    })
    // Same shape nested under an `error` record.
    expect(ProviderError.parseStreamError({ type: "new_api_error", error: body })).toMatchObject({
      type: "api_error",
      message: body.message,
      isRetryable: true,
    })
  })

  test("surfaces other provider-native errors with their message, not retryable by default", () => {
    const body = { message: "model not found", type: "new_api_error", code: "model_not_found" }
    expect(ProviderError.parseStreamError(body)).toMatchObject({
      type: "api_error",
      message: "model not found",
      isRetryable: false,
    })
  })

  test("leaves typed frames with an empty error record alone", () => {
    expect(ProviderError.parseStreamError({ type: "response.created", error: {} })).toBeUndefined()
  })
})
