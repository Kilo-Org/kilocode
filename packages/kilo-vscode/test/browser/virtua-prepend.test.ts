import { expect, test } from "bun:test"
import { build } from "esbuild"
import path from "node:path"
import { chromium } from "playwright-core"
import { createSolidPlugin } from "../../script/solid-cache"
import { executable, launchTimeout } from "../fixtures/chromium"

test.skipIf(!executable)(
  "prepending older rows while a resize jump is pending keeps the visible inline edit diff mounted",
  async () => {
    const root = path.resolve(import.meta.dir, "../..")
    const bundle = await build({
      entryPoints: [path.join(import.meta.dir, "virtua-prepend.tsx")],
      outfile: "virtua-prepend.js",
      bundle: true,
      minify: true,
      platform: "browser",
      loader: { ".woff": "dataurl", ".woff2": "dataurl", ".ttf": "dataurl", ".svg": "text" },
      plugins: [
        createSolidPlugin({ root }),
        {
          name: "webview-workers",
          setup(ctx) {
            ctx.onResolve({ filter: /pierre\/worker$/ }, () => ({
              path: path.join(root, "webview-ui/pierre-worker.ts"),
            }))
            ctx.onResolve({ filter: /markdown-shiki\.worker\.ts\?worker&url$/ }, () => ({
              path: "markdown",
              namespace: "url",
            }))
            ctx.onLoad({ filter: /.*/, namespace: "url" }, () => ({ contents: 'export default ""' }))
          },
        },
      ],
      write: false,
    })
    const browser = await chromium.launch({ executablePath: executable, timeout: launchTimeout })
    try {
      const page = await browser.newPage({ viewport: { width: 800, height: 700 } })
      await page.route("http://webview.test/", (route) =>
        route.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" }),
      )
      await page.goto("http://webview.test/")
      await page.addStyleTag({ content: bundle.outputFiles.find((f) => f.path.endsWith(".css"))!.text })
      await page.addScriptTag({ content: bundle.outputFiles.find((f) => f.path.endsWith(".js"))!.text })

      // Scroll to the bottom so row p0_16 (the expanded edit diff) is in view and rendered.
      await page.evaluate(() => {
        const list = document.querySelector(".message-list")!
        list.scrollTop = list.scrollHeight
      })
      const editLine = page.locator('[data-row-key="p0_16"] [data-line]').filter({ hasText: "export const NAME" })
      await editLine.waitFor()

      // Capture the mounted diffs-container node, then trigger a resize above it
      // immediately followed by 4 prepends (the exact sequence that hit Virtua's
      // stale _prevRange when _flushedJump was non-zero).
      const result = await page.evaluate(async () => {
        const resize = [...document.querySelectorAll("button")].find((b) => b.textContent === "Resize")!
        const prepend = [...document.querySelectorAll("button")].find((b) => b.textContent === "Prepend")!
        const initialHost = document.querySelector('[data-row-key="p0_16"] diffs-container')!
        const counts = (window as unknown as { __counts: { cleanUp: number; render: number; rerender: number } }).__counts
        const cleanUpBefore = counts.cleanUp

        const sameDuring: boolean[] = []
        for (let i = 0; i < 4; i++) {
          resize.click()
          // Wait one animation frame so ResizeObserver flushes the resize jump into Virtua.
          await new Promise(requestAnimationFrame)
          prepend.click()
          // Check immediately in the same task AND on the next frame.
          sameDuring.push(document.querySelector('[data-row-key="p0_16"] diffs-container') === initialHost)
          await new Promise(requestAnimationFrame)
          sameDuring.push(document.querySelector('[data-row-key="p0_16"] diffs-container') === initialHost)
        }

        return {
          allSameHost: sameDuring.every(Boolean),
          stillConnected: initialHost.isConnected,
          cleanUpsDuringPrepend: counts.cleanUp - cleanUpBefore,
        }
      })

      expect(result).toEqual({
        allSameHost: true,
        stillConnected: true,
        cleanUpsDuringPrepend: 0,
      })
      await editLine.waitFor()
    } finally {
      await browser.close()
    }
  },
  launchTimeout + 20_000,
)
