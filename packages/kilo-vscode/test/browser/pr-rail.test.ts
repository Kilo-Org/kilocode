import { expect, test } from "bun:test"
import { build } from "esbuild"
import path from "node:path"
import { chromium, type Page } from "playwright-core"
import { createSolidPlugin } from "../../script/solid-cache"
import { executable, launchTimeout } from "../fixtures/chromium"

const card = (page: Page, id: string) =>
  page.locator(`[data-scenario="${id}"]`).evaluate((item) => {
    const row = item.querySelector(".am-wt-row2")!
    const rail = item.querySelector(".am-coord-prs")!.getBoundingClientRect()
    const badge = item.querySelector(".am-pr-badge")?.getBoundingClientRect()
    const cells = [...item.querySelectorAll<HTMLElement>(".am-coord-rail [data-status]")]
    return {
      overflow: row.scrollWidth > row.clientWidth,
      clear: !badge || rail.right <= badge.left,
      cells: cells.map((cell) => cell.dataset.status),
      full: cells.every((cell) => Math.round(cell.getBoundingClientRect().width) === 12),
      merged: item.querySelector(".am-coord-merged-count")?.textContent ?? null,
      faces: item.querySelectorAll(".am-coord-faces [data-component='agent-avatar']").length,
      more: item.querySelector(".am-coord-more")?.textContent ?? null,
    }
  })

// Folding reacts to ResizeObserver, so let a few frames pass before reading the layout.
const settle = (page: Page) =>
  page.evaluate(
    () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => done())))),
  )

test.skipIf(!executable)("the card's PR rail shows merged PRs while they fit and folds them when space runs out", async () => {
  const bundle = await build({
    entryPoints: [path.join(import.meta.dir, "pr-rail.tsx")],
    outfile: "pr-rail.js",
    bundle: true,
    platform: "browser",
    loader: { ".woff": "dataurl", ".woff2": "dataurl", ".ttf": "dataurl", ".svg": "text" },
    plugins: [createSolidPlugin({ root: path.resolve(import.meta.dir, "../..") })],
    write: false,
  })
  const browser = await chromium.launch({ executablePath: executable, timeout: launchTimeout })
  try {
    const page = await browser.newPage({ viewport: { width: 700, height: 900 }, colorScheme: "dark" })
    page.setDefaultTimeout(10_000)
    await page.route("http://webview.test/", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: '<!doctype html><link rel="stylesheet" href="pr-rail.css"><script defer src="pr-rail.js"></script><body></body>',
      }),
    )
    for (const file of bundle.outputFiles) {
      const contentType = file.path.endsWith(".css") ? "text/css" : "text/javascript"
      await page.route(`http://webview.test/${path.basename(file.path)}`, (route) =>
        route.fulfill({ contentType, body: file.text }),
      )
    }
    await page.goto("http://webview.test/")
    await page.locator(".am-coord-prs").first().waitFor()
    await settle(page)

    // With room, every agent keeps its own cell in creation order, merged ones included.
    const mixed = ["merged", "approved", "merged", "running", "failing", "changes", "draft", "none"]
    expect(await card(page, "mixed")).toEqual({ overflow: false, clear: true, cells: mixed, full: true, merged: null, faces: 2, more: null })
    // The working agents' faces stay while they fit beside the rail, and go only when the row runs out of room.
    const small = ["approved", "running", "merged", "merged"]
    expect(await card(page, "small")).toMatchObject({ overflow: false, cells: small, full: true, faces: 2 })
    expect(await card(page, "small-narrow")).toMatchObject({ overflow: false, full: true, merged: "2", faces: 0 })
    // Faces go one at a time into the overflow count.
    expect(await card(page, "busy")).toMatchObject({ overflow: false, full: true, merged: "2", faces: 1, more: "+4" })
    // Without room, merged PRs fold into a count so the live PRs keep their full size.
    const live = ["approved", "running", "failing", "changes", "draft", "none"]
    expect(await card(page, "mixed-narrow")).toMatchObject({ overflow: false, clear: true, cells: live, merged: "2" })
    const crowded = ["running", "approved", "failing", "running", "none"]
    for (const id of ["crowded", "crowded-narrow"])
      expect(await card(page, id)).toMatchObject({ overflow: false, clear: true, cells: crowded, merged: "25" })

    // Narrowing an already crowded row should not replace its focused merged button.
    const group = page.locator('[data-scenario="crowded"]')
    const count = group.locator(".am-coord-merged-count button")
    await count.focus()
    await group.evaluate((item) => (item.style.width = "190px"))
    await settle(page)
    expect(await count.evaluate((button) => button === document.activeElement)).toBe(true)

    // Resizing folds and unfolds the same card.
    const resize = (width: number) =>
      page.locator('[data-scenario="mixed"]').evaluate((item, value) => (item.style.width = `${value}px`), width)
    await resize(200)
    await settle(page)
    expect(await card(page, "mixed")).toMatchObject({ cells: live, merged: "2" })
    await resize(300)
    await settle(page)
    expect(await card(page, "mixed")).toMatchObject({ cells: mixed, full: true, merged: null })

    // Busy avatars shimmer without a ring. Keep the loop budget independent of the number of dots.
    const row = page.locator('[data-scenario="mixed"]')
    const avatars = row.locator('[data-component="agent-avatar"][data-status="running"]')
    const motion = () => avatars.evaluateAll((items) =>
      items.map((item) => ({
        ring: getComputedStyle(item).boxShadow,
        loops: item.getAnimations({ subtree: true }).filter((a) => a.effect?.getTiming().iterations === Infinity).length,
      })),
    )
    expect(await motion()).toEqual([{ ring: "none", loops: 3 }, { ring: "none", loops: 3 }])
    expect(await row.locator(".am-coord-prs").evaluate((rail) =>
      rail.getAnimations({ subtree: true }).some((a) => a.effect?.getTiming().iterations === Infinity),
    )).toBe(false)
    await page.emulateMedia({ reducedMotion: "reduce" })
    await settle(page)
    expect(await motion()).toEqual([{ ring: "none", loops: 0 }, { ring: "none", loops: 0 }])

    // The hover list shows a small group whole, and folds merged agents out of a long one that scrolls.
    const list = (id: string) =>
      page.locator(`[data-list="${id}"]`).evaluate((item) => {
        const scroller = item.querySelector(".am-coord-pr-list")!
        return {
          lines: scroller.querySelectorAll(".am-coord-pr-line").length,
          bounded: scroller.clientHeight <= 183,
          scrolls: scroller.scrollHeight > scroller.clientHeight,
          folded: item.querySelector(":scope > .am-coord-pr-line")?.textContent ?? null,
        }
      })
    expect(await list("mixed")).toEqual({ lines: 8, bounded: true, scrolls: false, folded: null })
    expect(await list("crowded")).toEqual({ lines: 5, bounded: true, scrolls: false, folded: "25 merged" })

    // A check update on a live PR must not tear down the focused merged group.
    const merged = page.locator('[data-scenario="workers"] .am-coord-merged-count button')
    await merged.focus()
    await page.evaluate(() => document.dispatchEvent(new Event("checks")))
    await settle(page)
    expect(await card(page, "workers")).toMatchObject({ cells: ["failing", "open", "open", "open", "none"], merged: "5" })
    expect(await merged.evaluate((button) => button === document.activeElement)).toBe(true)
  } finally {
    await browser.close()
  }
}, launchTimeout + 20_000)
