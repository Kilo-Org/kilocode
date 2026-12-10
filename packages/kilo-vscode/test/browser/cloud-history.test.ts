import { expect, test } from "bun:test"
import { build } from "esbuild"
import path from "node:path"
import { chromium } from "playwright-core"
import { createSolidPlugin } from "../../script/solid-cache"
import { executable, launchTimeout } from "../fixtures/chromium"

test.skipIf(!executable)(
  "cloud history discards stale previews and only continues on explicit selection",
  async () => {
    const bundle = await build({
      entryPoints: [path.join(import.meta.dir, "cloud-history.tsx")],
      bundle: true,
      platform: "browser",
      loader: { ".css": "empty", ".svg": "text" },
      plugins: [createSolidPlugin({ root: path.resolve(import.meta.dir, "../..") })],
      write: false,
    })
    const browser = await chromium.launch({ executablePath: executable, timeout: launchTimeout })
    try {
      const page = await browser.newPage()
      page.setDefaultTimeout(5000)
      let account = "first"
      const requested = Promise.withResolvers<void>()
      const delayed = Promise.withResolvers<void>()
      const pulls: unknown[] = []
      const pages: unknown[] = []
      await page.route("http://history.test/**", async (route) => {
        const url = new URL(route.request().url())
        if (url.pathname === "/")
          return route.fulfill({ contentType: "text/html", body: '<body><main id="app"></main></body>' })
        if (!url.pathname.includes("kilocode.session-history")) return route.fulfill({ status: 204 })
        const { input } = route.request().postDataJSON()
        if (url.pathname.endsWith("/list")) {
          pages.push(input)
          const row = { sessionID: account, updatedAt: 123, title: account }
          const nextCursor = account === "first" && !input.cursor ? "next" : undefined
          const sessions = input.cursor ? [row, { ...row, sessionID: "older", title: "Older chat" }] : [row]
          return route.fulfill({ json: { output: { sessions, scope: account, nextCursor } } })
        }
        if (url.pathname.endsWith("/preview")) {
          if (input.scope === "first") {
            requested.resolve()
            await delayed.promise
          }
          return route.fulfill({ json: { output: { messages: [{ role: "user", text: `${input.scope} preview` }] } } })
        }
        pulls.push(input)
        return route.fulfill({ json: { output: { sessionID: input.sessionID } } })
      })
      await page.goto("http://history.test/")
      await page.addScriptTag({ content: bundle.outputFiles[0].text })
      await page.getByRole("button", { name: "Load more" }).click()
      await page.getByText("Older chat").waitFor()
      expect(pages).toEqual([{ directory: "/workspace" }, { directory: "/workspace", scope: "first", cursor: "next" }])
      await page.getByText("first", { exact: true }).click()
      await requested.promise
      account = "second"
      await page.evaluate(() => {
        const switched = Object.assign(new Event("credential.switched"), { data: { integrationID: "kilo" } })
        window.dispatchEvent(switched)
      })
      await page.getByText("second", { exact: true }).click()
      expect(await page.getByText("Older chat").count()).toBe(0)
      await page.getByText("second preview").waitFor()
      const finished = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname.endsWith("/preview") &&
          response.request().postDataJSON().input.scope === "first",
      )
      delayed.resolve()
      await finished
      await page.evaluate(() => new Promise(requestAnimationFrame))
      expect(await page.locator(".cloud-session-list").count()).toBe(1)
      expect(await page.getByText("first preview").count()).toBe(0)
      expect(pulls).toEqual([])
      await page.getByRole("button", { name: "Continue locally" }).click()
      await page.locator("body[data-open=second]").waitFor({ state: "attached" })
      expect(pulls).toEqual([{ directory: "/workspace", scope: "second", sessionID: "second" }])
    } finally {
      await browser.close()
    }
  },
  launchTimeout + 15_000,
)
