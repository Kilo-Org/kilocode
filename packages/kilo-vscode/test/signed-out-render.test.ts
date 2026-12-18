import { afterAll, beforeAll, describe, test } from "bun:test"
import { solidDomFixture } from "./fixtures/solid-dom"

describe("signed-out UI", () => {
  const fixture = solidDomFixture("signed-out-render", { svg: "dataurl", worker: /\?worker&url$/ })

  // Keep cold Solid compilation on Windows out of the render test's timeout.
  beforeAll(fixture.build, 60_000)
  afterAll(fixture.cleanup)

  test("renders ErrorCard signed-out prompt, DeviceAuthCard 10:00 fallback, and ProfilePanel auto-login", fixture.run)
})
