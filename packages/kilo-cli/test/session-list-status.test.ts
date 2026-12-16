import { expect, test } from "bun:test"
import type { SessionInfo } from "@opencode/client"
import { formatList } from "../src/commands/session-list"
import { repo, run, temporary } from "./fixtures/branding-run"

const session = (id: string, title = "A session") =>
  ({ id, title, time: { created: 1, updated: 1 } }) as SessionInfo

test("a session with a future wakeup shows the scheduled status field", () => {
  const due = Date.parse("2026-11-11T09:00:00.000Z")
  const output = formatList([session("ses_a"), session("ses_b")], new Map([["ses_b", due]]))
  const rows = output.split("\n")
  expect(rows[0]).not.toContain("scheduled")
  expect(rows[1]).toContain("scheduled 2026-11-11T09:00:00.000Z")
})

test("the list stays three fields wide when nothing is scheduled", () => {
  const output = formatList([session("ses_a")], new Map())
  expect(output).toBe(`ses_a\tA session\t${new Date(1).toLocaleString()}`)
})

test("archived sessions do not consume the session list limit", async () => {
  await using root = await temporary()
  const cli = (...args: string[]) => run([process.execPath, "dev", ...args, "--standalone"], root.path, true)
  const create = async (title: string) =>
    JSON.parse(await cli("api", "session.create", "-d", JSON.stringify({ title, location: { directory: repo } }))).data.id
  const visible = await create("Visible")
  const archived = await create("QA run")
  await cli("api", "PATCH", `/api/session/${archived}`, "-d", JSON.stringify({ archived: true }))
  const prompt = ["api", "POST", `/api/session/${archived}/prompt`, "-d", JSON.stringify({ text: "hello", resume: false })]
  await cli(...prompt, "-H", "x-kilo-preserve-archive:1")

  expect((await cli("session", "list", "-n", "1")).trim().split("\t")[0]).toBe(visible)
  expect(JSON.parse(await cli("session", "list", "--format", "json"))).toEqual([expect.objectContaining({ id: visible })])
  await cli(...prompt)
  expect((await cli("session", "list", "-n", "1")).trim().split("\t")[0]).toBe(archived)
}, 60_000)
