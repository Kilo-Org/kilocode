import { describe, expect, test } from "bun:test"
import { abortable } from "@/kilocode/abortable"

describe("abortable", () => {
  test("rejects with the abort reason without waiting for the source", async () => {
    const ctrl = new AbortController()
    const result = abortable(new Promise<never>(() => {}), ctrl.signal).then(
      () => undefined,
      (err: unknown) => err,
    )

    ctrl.abort(new Error("stop"))

    const failure = await result
    expect(failure instanceof Error ? failure.message : "").toBe("stop")
  })

  test("passes through the source when the signal stays open", async () => {
    const ctrl = new AbortController()

    expect(await abortable(Promise.resolve("ok"), ctrl.signal)).toBe("ok")
  })
})
