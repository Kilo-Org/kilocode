import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test"
import { build } from "esbuild"
import path from "node:path"
import { chromium, type Browser, type Page } from "playwright-core"
import { createSolidPlugin } from "../../script/solid-cache"
import { executable, launchTimeout } from "../fixtures/chromium"

describe.skipIf(!executable)("inline review drafts", () => {
  let browser: Browser
  let page: Page
  let script: string
  const click = (name: string) => page.getByRole("button", { name, exact: true }).click()
  beforeAll(async () => {
    const root = path.resolve(import.meta.dir, "../..")
    const bundle = await build({
      entryPoints: [path.join(import.meta.dir, "pr-comment-drafts.tsx")],
      outfile: "fixture.js",
      bundle: true,
      platform: "browser",
      loader: { ".svg": "text", ".css": "empty" },
      plugins: [
        createSolidPlugin({ root }),
        {
          name: "webview-workers",
          setup(ctx) {
            ctx.onResolve({ filter: /pierre\/worker$/ }, () => ({
              path: path.join(root, "webview-ui/pierre-worker.ts"),
            }))
            ctx.onResolve({ filter: /\?worker&url$/ }, () => ({ path: "worker", namespace: "url" }))
            ctx.onLoad({ filter: /.*/, namespace: "url" }, () => ({ contents: 'export default ""' }))
          },
        },
      ],
      write: false,
    })
    script = bundle.outputFiles[0].text
    browser = await chromium.launch({ executablePath: executable, timeout: launchTimeout })
  }, launchTimeout + 20_000)
  afterAll(() => browser?.close())
  beforeEach(async () => {
    page = await browser.newPage()
    await page.route("http://localhost/fixture.js", (route) =>
      route.fulfill({ contentType: "application/javascript", body: script }),
    )
    await page.route("http://localhost/", (route) =>
      route.fulfill({ contentType: "text/html", body: '<body><script src="/fixture.js"></script></body>' }),
    )
  })
  afterEach(() => page?.close())

  test("PR edits, replies and line drafts survive refresh, remount, failed and late sends", async () => {
    await page.goto("http://localhost/")
    const form = page.locator('[data-action="diff"]')
    const editor = form.locator("textarea")
    const action = (name: string) => form.locator(`[data-action="${name}"]`).click()

    await action("preview")
    await action("write")
    expect(await editor.inputValue()).toBe("restored")
    await editor.fill("keep typing")
    await action("send-kilo")
    expect(await editor.inputValue()).toBe("keep typing")
    await click("Refresh snapshot")
    await click("Refresh snapshot")
    expect(await editor.inputValue()).toBe("keep typing")
    await action("send-primary")
    await click("Switch draft")
    expect(await editor.inputValue()).toBe("")
    await editor.fill("another draft at the same line")
    await click("Reject request")
    await click("Switch draft")
    expect(await editor.inputValue()).toBe("keep typing")
    expect(await form.getByRole("alert").innerText()).toContain("expired")
    await action("send-primary")
    await click("Switch draft")
    await click("Accept request")
    expect(await editor.inputValue()).toBe("another draft at the same line")
    expect(await page.locator("output").innerText()).toBe("first")

    const reply = page.locator('.am-pr-comment-composer[data-action="reply"]')
    await reply.locator('[data-action="expand"]').click()
    await reply.locator("textarea").fill("unfinished reply")
    await click("Toggle forms")
    await click("Toggle forms")
    expect(await reply.locator("textarea").inputValue()).toBe("unfinished reply")
    expect(await editor.inputValue()).toBe("another draft at the same line")

    await page.locator('[data-action="load-files"]').click()
    await page.locator('[data-slot="review-file-diff"] [data-line]').filter({ hasText: "const source = 1" }).click()
    const line = page.locator('[data-slot="line-comment"]')
    await line.locator("textarea").fill("unfinished PR line")
    await click("Switch worktree")
    expect(await line.count()).toBe(0)
    expect(await reply.locator("textarea").count()).toBe(0)
    await click("Switch worktree")
    expect(await line.locator("textarea").inputValue()).toBe("unfinished PR line")
    const thread = page.locator('[data-thread-id="thread-1"]')
    const commentEdit = thread.locator('.am-pr-comment-composer[data-action="edit"]').first()
    const replyEdit = thread.locator('.am-pr-comment-reply .am-pr-comment-composer[data-action="edit"]')
    await commentEdit.locator("button[data-action='edit']").click()
    await commentEdit.locator("textarea").fill("")
    await replyEdit.locator("button[data-action='edit']").click()
    await replyEdit.locator("textarea").fill("edited published reply")
    await page.reload()
    expect(await line.locator("textarea").inputValue()).toBe("unfinished PR line")
    expect(await reply.locator("textarea").inputValue()).toBe("unfinished reply")
    expect(await commentEdit.locator("textarea").inputValue()).toBe("")
    expect(await replyEdit.locator("textarea").inputValue()).toBe("edited published reply")
    await commentEdit.locator('[data-action="cancel"]').click()
    await replyEdit.locator('[data-action="submit"]').click()
    await click("Reject request")
    expect(await replyEdit.locator("textarea").inputValue()).toBe("edited published reply")
    await replyEdit.locator('[data-action="submit"]').click()
    await click("Accept request")
    expect(await line.locator('[data-action="submit"]').isDisabled()).toBe(true)
    await page.locator('[data-action="load-files"]').click()
    expect(await line.locator('[data-action="submit"]').isEnabled()).toBe(true)
    await line.locator('[data-action="discard"]').click()
    await page.reload()
    expect(await line.count()).toBe(0)
    expect(await thread.locator('.am-pr-comment-composer[data-action="edit"] textarea').count()).toBe(0)
    expect(await commentEdit.innerText()).toContain("Published comment")
    expect(await replyEdit.innerText()).toContain("edited published reply")
  }, 30_000)

  test("a restored deletion draft shows the original code while its hunk is unavailable", async () => {
    await page.goto("http://localhost/")
    const load = page.locator('[data-action="load-files"]')
    const line = page.locator('[data-slot="line-comment"]')
    const original = "  const removed = '<old>'"
    await load.click()
    await page.locator('[data-slot="review-file-diff"] [data-line]').filter({ hasText: original.trim() }).click()
    await line.locator("textarea").fill("Why remove this?")
    expect(await line.locator("pre").count()).toBe(0)

    await page.goto("http://localhost/#missing-hunk")
    await page.reload()
    expect(await line.locator("textarea").inputValue()).toBe("Why remove this?")
    expect(await line.locator("pre").allTextContents()).toEqual([original])
    await load.click()
    await page.locator('[data-slot="review-file-diff"] [data-line]').filter({ hasText: "new line" }).waitFor()
    expect(await line.locator("pre").textContent()).toBe(original)
    expect(await line.locator("textarea").inputValue()).toBe("Why remove this?")
    expect(await line.locator('[data-action="submit"]').isDisabled()).toBe(true)
  }, 30_000)

  test("Send All stays pending across Local changes and PR changes", async () => {
    await page.goto("http://localhost/#changes")
    const send = page.locator('[data-action="send-all-github"]')
    await click("PR changes")
    await send.click()
    await click("Local changes")
    expect(await send.count()).toBe(0)
    await click("PR changes")
    expect(await send.isDisabled()).toBe(true)
    await send.evaluate((button: HTMLButtonElement) => button.click())
    expect(await page.locator("output").innerText()).toBe("1")
    await click("Accept request")
    await send.waitFor({ state: "detached" })
    expect(await page.locator('[data-action="send-all-chat"]').count()).toBe(0)
  }, 30_000)

  test("route eviction preserves drafts, project isolation and late results", async () => {
    await page.goto("http://localhost/")
    const project = page.getByRole("combobox", { name: "Project" })
    const line = page.locator('[data-slot="line-comment"]')
    const loadLine = async () => {
      await page.locator('[data-action="load-files"]').click()
      await page.locator('[data-slot="review-file-diff"] [data-line]').filter({ hasText: "const source = 1" }).click()
    }
    for (const id of ["0", "1", "2", "3", "4", "5"]) {
      await project.selectOption(id)
      expect(await line.count()).toBe(0)
      await loadLine()
      await line.locator("textarea").fill(`PR draft for project ${id}`)
    }
    await project.selectOption("0")
    expect(await line.locator("textarea").inputValue()).toBe("PR draft for project 0")
    expect(await line.locator('[data-action="submit"]').isDisabled()).toBe(true)
    await page.goto("http://localhost/#other-workspace")
    await page.reload()
    expect(await line.count()).toBe(0)
    await page.goto("http://localhost/")
    await page.reload()
    expect(await line.locator("textarea").inputValue()).toBe("PR draft for project 0")
    await page.locator('[data-action="load-files"]').click()
    await line.locator('[data-action="submit"]').click()
    for (const id of ["1", "2", "3", "4", "5"]) await project.selectOption(id)
    await click("Accept request")
    expect(await line.locator("textarea").inputValue()).toBe("PR draft for project 5")
    await project.selectOption("0")
    expect(await line.count()).toBe(0)

    const corruptKey = await page.evaluate(() => {
      const key =
        "kilo.pr-draft.v1:" +
        JSON.stringify(["fixture", "0", "local", "https://github.com/fixture/repo/pull/7", 7, "line", null])
      localStorage.setItem(key, '{"body":false}')
      return key
    })
    await page.reload()
    expect(await line.count()).toBe(0)
    expect(await page.evaluate((key) => localStorage.getItem(key), corruptKey)).toBeNull()
  }, 30_000)

  test("recovered comments can be edited, reattached and sent once", async () => {
    await page.goto("http://localhost/#recovery")
    const a = page.getByRole("region", { name: "a.ts:1", exact: true })
    const b = page.getByRole("region", { name: "b.ts:1", exact: true })
    const chat = page.locator('[data-action="send-all-chat"]')
    await a.getByTitle("Edit", { exact: true }).click()
    await a.getByRole("textbox").fill("changed outside the diff")
    expect(await b.getByTitle("Edit", { exact: true }).isDisabled()).toBe(true)
    expect(await chat.isDisabled()).toBe(true)
    await a.getByRole("button", { name: "Save" }).click()
    expect(await a.innerText()).toContain("changed outside the diff")
    expect(await chat.isEnabled()).toBe(true)
    await click("Restore hunk")
    expect(await a.count()).toBe(0)
    const inline = page.locator(".am-annotation-comment-text").filter({ hasText: "changed outside the diff" })
    await inline.waitFor()
    await page.locator('[data-action="send-all-github"]').click()
    expect(await b.getByTitle("Edit", { exact: true }).isDisabled()).toBe(true)
    await click("Accept request")
    await inline.waitFor({ state: "detached" })
    await b.getByTitle("Send to chat", { exact: true }).click()
    expect(await page.locator("output").innerText()).toBe("b.ts")
    expect(await chat.count()).toBe(0)
  }, 30_000)
})
