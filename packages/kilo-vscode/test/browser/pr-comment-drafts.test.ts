import { expect, test } from "bun:test"
import { build } from "esbuild"
import path from "node:path"
import { chromium } from "playwright-core"
import { createSolidPlugin } from "../../script/solid-cache"
import { executable, launchTimeout } from "../fixtures/chromium"

test.skipIf(!executable)(
  "inline PR drafts survive refresh, remount, failed and late sends",
  async () => {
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
    const browser = await chromium.launch({ executablePath: executable, timeout: launchTimeout })
    try {
      const page = await browser.newPage()
      await page.route("http://localhost/fixture.js", (route) =>
        route.fulfill({ contentType: "application/javascript", body: bundle.outputFiles[0].text }),
      )
      await page.route("http://localhost/", (route) =>
        route.fulfill({ contentType: "text/html", body: '<body><script src="/fixture.js"></script></body>' }),
      )
      await page.goto("http://localhost/")
      const form = page.locator('[data-action="diff"]')
      const editor = form.locator("textarea")
      const click = (name: string) => page.getByRole("button", { name, exact: true }).click()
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
    } finally {
      await browser.close()
    }
  },
  launchTimeout + 20_000,
)
