import { describe, expect, test } from "bun:test"
import { SessionID } from "@/session/schema"
import { Wakeup } from "@/kilocode/wakeup"

const info: Wakeup.Info = {
  id: Wakeup.ID.ascending(),
  sessionID: SessionID.descending(),
  directory: "/tmp/example",
  prompt: "inspect the release",
  dueAt: Date.now() + 60_000,
  created: Date.now(),
}

describe("Wakeup.text", () => {
  test("does not call a one-shot cron task recurring", () => {
    const text = Wakeup.text(info, "cron")

    expect(text).toContain("[scheduled cron task]")
    expect(text).toContain("inspect the release")
    expect(text).toContain(info.id)
    expect(text).toContain('A one-shot "when"/"delay" task fires only once; only a 5-field cron expression recurs.')
    expect(text).not.toContain("recurring task")
  })

  test("keeps the wakeup wording for a wakeup", () => {
    const text = Wakeup.text(info)

    expect(text).toContain("[scheduled wakeup]")
    expect(text).toContain("You scheduled this wakeup yourself")
  })
})
