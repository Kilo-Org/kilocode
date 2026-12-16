import { expect, test } from "bun:test"
import type { SessionInfo } from "@opencode/client"
import { formatList } from "../src/commands/session-list"
import { run, temporary } from "./fixtures/branding-run"

const session = (id: string, title = "A session") => ({ id, title, time: { created: 1, updated: 1 } }) as SessionInfo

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

test("run --archived stays out of session lists until resumed", async () => {
  await using root = await temporary()
  using model = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      const chunk = (delta: object, finish_reason: string | null) =>
        `data: ${JSON.stringify({ id: "chatcmpl-test", model: "echo", choices: [{ index: 0, delta, finish_reason }] })}\n\n`
      return new Response(
        chunk({ role: "assistant", content: "ready" }, null) + chunk({}, "stop") + "data: [DONE]\n\n",
        {
          headers: { "content-type": "text/event-stream" },
        },
      )
    },
  })
  await Bun.write(
    `${root.path}/profile/config/kilo2/kilo2.json`,
    JSON.stringify({
      providers: {
        local: {
          package: "@opencode/ai/providers/openai-compatible",
          settings: { apiKey: "fixture", baseURL: `${model.url.origin}/v1` },
          models: { echo: { limit: { context: 100_000, output: 4_000 } } },
        },
      },
    }),
  )
  const cli = (...args: string[]) => run([process.execPath, "dev", ...args, "--standalone"], root.path, true)
  const prompt = async (...args: string[]) => {
    const output = await cli("run", "--model", "local/echo", "--format", "json", ...args, "Reply with ready.")
    expect(output).toContain("ready")
    return JSON.parse(output.split("\n")[0]).sessionID
  }
  const visible = await prompt("--title", "Visible")
  const archived = await prompt("--title", "QA run", "--archived")

  expect((await cli("session", "list", "-n", "1")).trim().split("\t")[0]).toBe(visible)
  expect(JSON.parse(await cli("session", "list", "--format", "json"))).toEqual([
    expect.objectContaining({ id: visible }),
  ])
  expect(await prompt("--session", archived, "--archived")).toBe(archived)
  expect((await cli("session", "list", "-n", "1")).trim().split("\t")[0]).toBe(archived)
}, 60_000)
