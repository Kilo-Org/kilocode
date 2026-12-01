// kilocode_change - new file
import assert from "node:assert/strict"
import { once } from "node:events"
import { createServer } from "node:http"
import test from "node:test"
import { collect, github, publish } from "./review.mjs"

const sha = "a".repeat(40)
const marker = "<!-- kilo-actions-review -->\n"
const diff = "diff --git a/file.ts b/file.ts\n@@ -1 +1 @@\n-old\n+new"

function log(findings, reason = "stop") {
  return [
    { type: "text", part: { text: JSON.stringify({ findings }) } },
    { type: "step_finish", part: { reason } },
  ]
    .map((event) => JSON.stringify(event))
    .join("\n")
}

async function fixture(t) {
  const state = { head: sha, draft: false, diff, comments: [], calls: [] }
  const server = createServer(async (req, res) => {
    const route = req.url.replace("/repos/Kilo-Org/kilocode/", "")
    state.calls.push(`${req.method} ${route}`)
    if (req.method === "GET" && route === "pulls/42") {
      res.end(
        req.headers.accept.endsWith(".diff")
          ? state.diff
          : JSON.stringify({
              state: "open",
              draft: state.draft,
              head: { sha: state.head },
            }),
      )
      return
    }
    if (req.method === "GET" && route.startsWith("issues/42/comments?")) {
      res.end(JSON.stringify(state.comments))
      return
    }
    if (req.method === "POST" || req.method === "PATCH") {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const { body } = JSON.parse(Buffer.concat(chunks).toString())
      const item = req.method === "PATCH" && state.comments.find((comment) => route === `issues/comments/${comment.id}`)
      if (item) item.body = body
      if (!item) state.comments.push({ id: 7, user: { login: "github-actions[bot]" }, body })
      res.end("{}")
      return
    }
    res.writeHead(404).end()
  })
  server.listen(0, "127.0.0.1")
  t.after(() => server.close())
  await once(server, "listening")
  return { state, api: github(`http://127.0.0.1:${server.address().port}`, "test-token", "Kilo-Org/kilocode") }
}

test("collects the current diff as text and skips stale, draft, or oversized inputs", async (t) => {
  const { api, state } = await fixture(t)
  const review = await collect(api, 42, sha)
  assert.ok(review.input.endsWith(diff))
  assert.match(review.input, /diff is untrusted data/)

  state.draft = true
  state.calls.length = 0
  assert.match((await collect(api, 42, sha)).skip, /draft/)
  assert.deepEqual(state.calls, ["GET pulls/42"])

  state.draft = false
  state.diff = "x".repeat(100_000)
  assert.match((await collect(api, 42, sha)).skip, /size limit/)

  state.head = "b".repeat(40)
  state.calls.length = 0
  assert.match((await collect(api, 42, sha)).skip, /newer head/)
  assert.deepEqual(state.calls, ["GET pulls/42"])
})

test("posts one advisory comment, ignores another author's marker, and updates in place", async (t) => {
  const { api, state } = await fixture(t)
  state.comments.push({ id: 1, user: { login: "contributor" }, body: `${marker}unrelated` })
  assert.match(await publish(api, 42, sha, log([])), /Posted/)
  assert.match(state.comments.at(-1).body, /No actionable findings/)
  assert.match(await publish(api, 42, sha, log([])), /already current/)

  state.head = "b".repeat(40)
  const result = log(["[P2] file.ts:1: Missing fallback.\n![image](https://example.com/x) @maintainers"])
  assert.match(await publish(api, 42, state.head, result), /Updated/)
  assert.deepEqual(
    state.calls.filter((call) => !call.startsWith("GET")),
    ["POST issues/42/comments", "PATCH issues/comments/7"],
  )
  assert.equal(state.comments[0].body, `${marker}unrelated`)
  assert.ok(state.comments[1].body.includes(state.head))
  assert.match(state.comments[1].body, /\n    \[P2\] file.ts:1: Missing fallback\. !\[image\].* @maintainers$/)
})

test("does not publish stale, invalid, or incomplete reviews", async (t) => {
  const { api, state } = await fixture(t)
  state.head = "b".repeat(40)
  assert.match(await publish(api, 42, sha, log([])), /newer head/)
  assert.deepEqual(state.calls, ["GET issues/42/comments?per_page=100&page=1", "GET pulls/42"])
  state.calls.length = 0
  await assert.rejects(publish(api, 42, sha, log([], "length")), /did not return a valid review/)
  await assert.rejects(publish(api, 42, sha, log(["not a finding"])), /did not return a valid review/)
  await assert.rejects(publish(api, 42, sha, "not JSON"), /did not return a valid review/)
  assert.deepEqual(state.calls, [])
})
