import { expect, test } from "bun:test"
import { build } from "esbuild"
import path from "node:path"
import { chromium } from "playwright-core"
import { createSolidPlugin } from "../../script/solid-cache"
import { executable, launchTimeout } from "../fixtures/chromium"

test.skipIf(!executable)("Mermaid Zoom uses the preview host and keeps the overlay fallback without one", async () => {
  const root = path.resolve(import.meta.dir, "../..")
  const webview = path.join(root, "webview-ui")
  const solid = path.dirname(Bun.resolveSync("solid-js/package.json", webview))
  const aliases: Record<string, string> = {
    "solid-js": path.join(solid, "dist/solid.js"),
    "solid-js/web": path.join(solid, "web/dist/web.js"),
    "solid-js/store": path.join(solid, "store/dist/store.js"),
  }
  const bundle = await build({
    entryPoints: [path.join(import.meta.dir, "mermaid-preview.tsx")],
    outfile: "mermaid-preview.js",
    bundle: true,
    conditions: ["browser"],
    format: "esm",
    platform: "browser",
    logLevel: "silent",
    loader: { ".woff": "dataurl", ".woff2": "dataurl", ".ttf": "dataurl", ".svg": "text", ".css": "empty" },
    plugins: [
      {
        name: "solid-dedupe",
        setup(ctx) {
          ctx.onResolve({ filter: /^solid-js(\/web|\/store)?$/ }, (args) => ({ path: aliases[args.path] }))
        },
      },
      {
        name: "worker-url",
        setup(ctx) {
          ctx.onResolve({ filter: /\?worker(&url)?$/ }, (args) => ({ path: args.path, namespace: "worker-url" }))
          ctx.onLoad({ filter: /.*/, namespace: "worker-url" }, () => ({ contents: "export default ''" }))
        },
      },
      createSolidPlugin({ root }),
    ],
    write: false,
  })
  const browser = await chromium.launch({ executablePath: executable, timeout: launchTimeout })
  try {
    const page = await browser.newPage({ viewport: { width: 900, height: 900 }, colorScheme: "dark" })
    page.setDefaultTimeout(15_000)
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (text: string) => {
            Object.assign(window, { __copiedMermaidSource: text })
          },
        },
      })
    })
    await page.route("http://webview.test/", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: '<!doctype html><body><script type="module" src="mermaid-preview.js"></script></body>',
      }),
    )
    for (const file of bundle.outputFiles) {
      await page.route(`http://webview.test/${path.basename(file.path)}`, (route) =>
        route.fulfill({ contentType: "text/javascript", body: file.text }),
      )
    }
    await page.goto("http://webview.test/")
    await page.locator('.host [data-component="markdown-mermaid"][data-state="rendered"] > svg').waitFor()
    await page.locator('.plain [data-component="markdown-mermaid"][data-state="rendered"] > svg').waitFor()

    const malicious = page.locator('.malicious [data-slot="markdown-mermaid-zoom-canvas"]')
    expect(await malicious.locator('svg [data-safe="true"]').count()).toBe(1)
    expect(await malicious.locator("script").count()).toBe(0)
    expect(await malicious.innerHTML()).not.toContain("onload")
    expect(await page.evaluate(() => (window as unknown as { __mermaidXss?: boolean }).__mermaidXss)).toBeUndefined()

    const hostZoom = page.locator('.host [data-slot="markdown-mermaid-actions"] button', { hasText: "Zoom" }).first()
    await hostZoom.click()
    const opened = JSON.parse((await page.locator("#opened").textContent()) ?? "[]")
    expect(opened).toHaveLength(1)
    expect(opened[0]).toMatchObject({ kind: "mermaid", title: "Zoom" })
    expect(opened[0].svg.startsWith("<svg")).toBe(true)
    expect(opened[0].svg).toContain("Start")
    expect(opened[0].svg).not.toContain("<script")
    expect(await page.locator('[data-component="markdown-mermaid-zoom"]').count()).toBe(0)
    const hostActions = page.locator(".host [data-slot=\"markdown-mermaid-actions\"]")
    await hostActions.locator("button", { hasText: "Copy" }).click()
    await page.locator('[role="menuitem"]', { hasText: "Copy Mermaid source" }).click()
    await page.waitForFunction(() =>
      Boolean((window as unknown as { __copiedMermaidSource?: string }).__copiedMermaidSource),
    )
    expect(
      await page.evaluate(() => (window as unknown as { __copiedMermaidSource?: string }).__copiedMermaidSource),
    ).toContain("graph TD")
    await page.evaluate(() => {
      Object.assign(window, { __savedMermaid: [] as Array<{ filename: string; prefix: string }> })
      window.addEventListener("kilo:save-image", (event) => {
        event.preventDefault()
        const detail = (event as CustomEvent<{ filename: string; dataUrl: string }>).detail
        const saved = (window as unknown as { __savedMermaid: Array<{ filename: string; prefix: string }> }).__savedMermaid
        saved.push({ filename: detail.filename, prefix: detail.dataUrl.slice(0, 22) })
      })
    })
    await hostActions.locator("button", { hasText: "Download" }).click()
    await page.locator('[role="menuitem"]', { hasText: "Download SVG" }).click()
    await page.waitForFunction(
      () => ((window as unknown as { __savedMermaid?: unknown[] }).__savedMermaid?.length ?? 0) === 1,
    )
    expect(await page.evaluate(() => (window as unknown as { __savedMermaid: unknown[] }).__savedMermaid)).toEqual([
      { filename: "mermaid-diagram.svg", prefix: "data:image/svg+xml;bas" },
    ])

    const plainZoom = page.locator('.plain [data-slot="markdown-mermaid-actions"] button', { hasText: "Zoom" }).first()
    await plainZoom.click()
    const overlay = page.locator('[data-component="markdown-mermaid-zoom"]')
    await overlay.waitFor()
    expect(await overlay.getAttribute("role")).toBe("dialog")
    expect(await overlay.locator('[data-slot="markdown-mermaid-zoom-canvas"] svg').count()).toBe(1)
    expect(JSON.parse((await page.locator("#opened").textContent()) ?? "[]")).toHaveLength(1)

    await page.keyboard.press("Escape")
    await overlay.waitFor({ state: "detached" })
  } finally {
    await browser.close()
  }
}, launchTimeout + 20_000)
