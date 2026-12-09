import type axe from "axe-core"
import type { KiloGatewayRpc } from "@opencode/schema/kilocode/gateway"
import { expect, test } from "bun:test"
import { build } from "esbuild"
import fs from "node:fs/promises"
import path from "node:path"
import { chromium, type Page } from "playwright-core"
import { createSolidPlugin } from "../../script/solid-cache"
import { executable, launchTimeout } from "../fixtures/chromium"

declare global {
  interface Window {
    axe: typeof axe
  }
}

const WCAG_RULES = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22a", "wcag22aa"]

async function assertAccessible(page: Page, selector: string) {
  await page.addScriptTag({ path: Bun.resolveSync("axe-core/axe.min.js", import.meta.dir) })
  const findings = await page.evaluate(
    async (options) => {
      const result = await window.axe.run(options.selector, { runOnly: { type: "tag", values: options.rules } })
      const format = (item: axe.Result) => {
        const nodes = item.nodes.map((node) => `  ${node.target.join(" ")}\n${node.failureSummary ?? ""}`)
        return `${item.id}: ${item.help}\n${nodes.join("\n")}`
      }
      return [
        ...result.violations.map(format),
        ...result.incomplete
          .filter((item) => item.id === "color-contrast")
          .map((item) => `Incomplete: ${format(item)}`),
      ]
    },
    { selector, rules: WCAG_RULES },
  )
  expect(findings, findings.join("\n")).toEqual([])
}

const PROMPT = "Refactor the authentication helper to handle expired tokens and add tests."
const SCREENSHOT_DIR = process.env.AUTO_MODEL_PREVIEW_SCREENSHOT_DIR
const BASELINE_DIR =
  process.env.AUTO_MODEL_PREVIEW_BASELINE_DIR ?? path.join(import.meta.dir, "__screenshots__/auto-model-preview")
const UPDATE_BASELINES = process.env.AUTO_MODEL_PREVIEW_UPDATE_BASELINES === "1"
const MAX_DIFF_RATIO = 0.005

async function comparePng(page: Page, actual: Buffer, expected: Buffer) {
  const actualUrl = `data:image/png;base64,${actual.toString("base64")}`
  const expectedUrl = `data:image/png;base64,${expected.toString("base64")}`
  return page.evaluate(
    async ({ aUrl, bUrl }) => {
      const load = (src: string) =>
        new Promise<HTMLImageElement>((resolve, reject) => {
          const img = new Image()
          img.onload = () => resolve(img)
          img.onerror = () => reject(new Error("Failed to decode PNG for visual comparison"))
          img.src = src
        })
      const [a, b] = await Promise.all([load(aUrl), load(bUrl)])
      if (a.width !== b.width || a.height !== b.height) {
        return { sameSize: false, diffRatio: 1, widthA: a.width, heightA: a.height, widthB: b.width, heightB: b.height }
      }
      const read = (img: HTMLImageElement) => {
        const canvas = document.createElement("canvas")
        canvas.width = img.width
        canvas.height = img.height
        const ctx = canvas.getContext("2d")!
        ctx.drawImage(img, 0, 0)
        return ctx.getImageData(0, 0, img.width, img.height).data
      }
      const dataA = read(a)
      const dataB = read(b)
      let diff = 0
      const pixels = a.width * a.height
      for (let i = 0; i < dataA.length; i += 4) {
        const delta =
          Math.abs(dataA[i]! - dataB[i]!) +
          Math.abs(dataA[i + 1]! - dataB[i + 1]!) +
          Math.abs(dataA[i + 2]! - dataB[i + 2]!) +
          Math.abs(dataA[i + 3]! - dataB[i + 3]!)
        if (delta > 16) diff++
      }
      return { sameSize: true, diffRatio: diff / pixels, widthA: a.width, heightA: a.height, widthB: b.width, heightB: b.height }
    },
    { aUrl: actualUrl, bUrl: expectedUrl },
  )
}

async function captureAndVerify(page: Page, name: string) {
  const baselinePath = path.join(BASELINE_DIR, name)
  const hasBaseline = await fs
    .access(baselinePath)
    .then(() => true)
    .catch(() => false)
  if (!SCREENSHOT_DIR && !UPDATE_BASELINES && !hasBaseline) return

  const actual = await page.screenshot()
  if (SCREENSHOT_DIR) {
    await fs.mkdir(SCREENSHOT_DIR, { recursive: true })
    await fs.writeFile(path.join(SCREENSHOT_DIR, name), actual)
  }
  if (UPDATE_BASELINES) {
    await fs.mkdir(BASELINE_DIR, { recursive: true })
    await fs.writeFile(baselinePath, actual)
    return
  }
  if (!hasBaseline) return

  const expected = await fs.readFile(baselinePath)
  const diff = await comparePng(page, actual, expected)
  expect(
    diff.sameSize,
    `${name} dimensions changed (${diff.widthA}x${diff.heightA} vs baseline ${diff.widthB}x${diff.heightB})`,
  ).toBe(true)
  expect(
    diff.diffRatio,
    `${name} visual diff ${(diff.diffRatio * 100).toFixed(2)}% exceeded ${(MAX_DIFF_RATIO * 100).toFixed(2)}% threshold`,
  ).toBeLessThanOrEqual(MAX_DIFF_RATIO)
}

test.skipIf(!executable)(
  "Auto Model preview button is always visible, disabled until a prompt is written, works for both Auto and explicit models, and stays accessible across dark and light themes",
  async () => {
    const root = path.resolve(import.meta.dir, "../..")
    const bundle = await build({
      entryPoints: [path.join(import.meta.dir, "auto-model-preview.tsx")],
      outfile: "auto-model-preview.js",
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
      const mount = async (query = "", viewport = { width: 390, height: 780 }) => {
        const search = new URLSearchParams(query.replace(/^\?/, ""))
        const missing = search.get("missing") === "1"
        const unavailable = search.get("unavailable") === "1"
        const withCandidates = search.get("candidates") === "1"
        const context = await browser.newContext({ viewport, deviceScaleFactor: 2 })
        const page = await context.newPage()
        page.setDefaultTimeout(5_000)
        const errors: string[] = []
        let previewRequests = 0
        page.on("pageerror", (err) => errors.push(err.message))
        page.on("console", (msg) => {
          if (msg.type() === "error") errors.push(msg.text())
        })
        await page.route("http://webview.test/**", async (route) => {
          const url = new URL(route.request().url())
          if (url.pathname.startsWith("/icons/")) {
            const file = path.join(root, "assets/icons", path.basename(url.pathname))
            const svg = await fs.readFile(file, "utf8").catch(() => "")
            if (svg) return route.fulfill({ contentType: "image/svg+xml", body: svg })
          }
          if (url.pathname === "/api/rpc/kilocode.gateway/autoModel.preview") {
            previewRequests++
            const parsed = JSON.parse(route.request().postData() ?? "{}") as {
              input?: KiloGatewayRpc.AutoModelPreviewInput
            }
            const req = parsed.input ?? { prompt: "" }
            const profile: KiloGatewayRpc.AutoModelProfile =
              req.profile ??
              (req.currentModel?.id.toLowerCase().includes("frontier") ? "frontier" : "efficient")
            const isQuestion = /^explain\b/i.test(req.prompt.trim())
            const base: KiloGatewayRpc.AutoModelPreviewResult = isQuestion
              ? {
                  profile,
                  task: {
                    category: "Investigation · Codebase Understanding",
                    summary: "Explaining how existing code works, including contracts, data flow, dependencies, or behavior.",
                  },
                  attributes: {
                    contextComplexity: "Small",
                    reasoningComplexity: "Low",
                    risk: { level: "low" },
                    executionMode: "Answer only",
                    toolsRequired: false,
                  },
                  selection: unavailable
                    ? null
                    : {
                        modelID: "google/gemini-2.5-flash-lite",
                        modelName: "Gemini 2.5 Flash Lite",
                        rationale: null,
                      },
                  candidates: [],
                  recommendation: null,
                  illustrative: false,
                }
              : {
                  profile,
                  task: {
                    category: "Refactoring · Code Cleanup",
                    summary:
                      "Small to medium behavior-preserving simplification, naming, deduplication, formatting, or organization.",
                  },
                  attributes: {
                    contextComplexity: "Medium",
                    reasoningComplexity: "Medium",
                    risk: { level: "high" },
                    executionMode: "Code change",
                    toolsRequired: true,
                  },
                  selection: unavailable
                    ? null
                    : {
                        modelID: "anthropic/claude-sonnet-4.6",
                        modelName: "Claude Sonnet 4.6",
                        rationale: null,
                      },
                  candidates: [],
                  recommendation: null,
                  illustrative: false,
                }
            const enriched: KiloGatewayRpc.AutoModelPreviewResult = withCandidates
              ? {
                  ...base,
                  candidates: [
                    {
                      modelID: "anthropic/claude-sonnet-4.6",
                      modelName: "Claude Sonnet 4.6",
                      estimatedCostUsd: 0.04,
                      taskFit: "high",
                      predicted: true,
                    },
                    {
                      modelID: "anthropic/claude-opus-4.6",
                      modelName: "Claude Opus 4.6",
                      estimatedCostUsd: 0.16,
                      taskFit: "very_high",
                      predicted: false,
                      current: true,
                    },
                  ],
                  recommendation: {
                    suggestedProfile: "frontier",
                    reason: "for this high-risk change if you prefer maximum reasoning quality.",
                  },
                }
              : base
            const output = missing
              ? {
                  ...enriched,
                  attributes: {
                    ...enriched.attributes,
                    reasoningComplexity: null,
                    toolsRequired: null,
                  },
                }
              : enriched
            return route.fulfill({ contentType: "application/json", body: JSON.stringify({ output }) })
          }
          if (url.pathname === "/" || url.pathname === "/index.html") {
            return route.fulfill({
              contentType: "text/html",
              body: `<!doctype html>
                <link rel="stylesheet" href="/auto-model-preview.css">
                <style>
                  html, body {
                    height: 100%;
                    margin: 0;
                    overflow: hidden;
                    background: var(--vscode-sideBar-background);
                    color: var(--vscode-foreground);
                    font-family: var(--vscode-font-family);
                    font-size: var(--vscode-font-size);
                  }
                  .chat-panel-shell { display: flex; flex-direction: column; height: 100%; width: 100%; }
                </style>
                <script defer src="/auto-model-preview.js"></script>
                <body></body>`,
            })
          }
          const asset = bundle.outputFiles.find((file) => `/${path.basename(file.path)}` === url.pathname)
          if (asset) {
            const contentType = asset.path.endsWith(".css") ? "text/css" : "text/javascript"
            return route.fulfill({ contentType, body: asset.text })
          }
          return route.continue()
        })
        await page.goto(`http://webview.test/${query}`, { waitUntil: "load" })
        await page.locator("textarea.prompt-input").waitFor({ state: "visible" })
        // Wait for the model selector to resolve the fixture default model and toolbar fold to settle.
        try {
          await page.waitForFunction(() => {
            const text = document.querySelector(".prompt-input-hint")?.textContent ?? ""
            const hasModel =
              text.includes("Auto Efficient") || text.includes("Auto Frontier") || text.includes("Claude Opus")
            const triggerRect = document.querySelector('[data-action="auto-model-preview"]')?.getBoundingClientRect()
            if (!hasModel || !triggerRect) return false
            const actions = [...document.querySelectorAll(".prompt-action:not([data-folded])")]
            return actions.every((node) => node.getBoundingClientRect().right <= triggerRect.left + 1)
          })
        } catch (err) {
          const hint = await page.locator(".prompt-input-hint").textContent().catch(() => null)
          throw new Error(`Hint=${JSON.stringify(hint)} errors=${JSON.stringify(errors)}: ${String(err)}`)
        }
        return { context, page, previewRequests: () => previewRequests }
      }

      // 1. Auto Efficient + empty prompt: Preview model button is visible and disabled until text is written.
      const auto = await mount("?theme=dark&model=auto")
      try {
        const trigger = auto.page.locator('[data-action="auto-model-preview"]')
        const textarea = auto.page.locator("textarea.prompt-input")
        await expect(auto.page.locator(".startup-error-banner").count()).resolves.toBe(0)
        await trigger.waitFor({ state: "visible" })
        await expect(trigger.isDisabled()).resolves.toBe(true)
        await expect(trigger.textContent()).resolves.toContain("Preview model")
        await captureAndVerify(auto.page, "01-empty-prompt-disabled.png")

        // 2. Typing a prompt enables the Preview model button.
        await textarea.fill(PROMPT)
        await expect(trigger.isDisabled()).resolves.toBe(false)
        await captureAndVerify(auto.page, "02-prompt-ready-auto-efficient.png")

        // 3. Clicking Preview model opens the dock above the composer with all 4 outcomes.
        await trigger.click()
        const panel = auto.page.locator('[data-component="auto-model-preview"]')
        await panel.waitFor({ state: "visible" })
        await auto.page.locator(".auto-model-preview-task-title").waitFor({ state: "visible" })

        const panelText = (await panel.textContent()) ?? ""
        expect(panelText).toContain("Auto Model preview")
        expect(panelText).toContain("Refactoring · Code Cleanup")
        expect(panelText).toContain("Additional attributes")
        expect(panelText).toContain("High")
        expect(panelText).toContain("Predicted selection · Auto Efficient")
        expect(panelText).toContain("Claude Sonnet 4.6")
        expect(panelText).toContain("Predicted")
        expect(panelText).toContain('Missing attributes display as "Not available."')
        expect(panelText).not.toContain("Illustrative classification")
        expect(panelText).not.toContain("Current")
        await expect(auto.page.locator(".auto-model-preview-table").count()).resolves.toBe(0)

        // Verify geometry: panel sits strictly above the prompt composer without horizontal overflow.
        const geometry = await auto.page.evaluate(() => {
          const preview = document.querySelector('[data-component="auto-model-preview"]')?.getBoundingClientRect()
          const composer = document.querySelector(".prompt-input-container")?.getBoundingClientRect()
          const triggerBox = document.querySelector('[data-action="auto-model-preview"]')?.getBoundingClientRect()
          const sendBox = document
            .querySelector('.prompt-input-hint-pinned button[data-component="icon-button"]')
            ?.getBoundingClientRect()
          return {
            previewBottom: preview?.bottom ?? 0,
            composerTop: composer?.top ?? 0,
            overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
            triggerRight: triggerBox?.right ?? 0,
            sendLeft: sendBox?.left ?? 0,
          }
        })
        expect(geometry.overflow).toBe(false)
        expect(geometry.previewBottom).toBeLessThanOrEqual(geometry.composerTop + 1)
        expect(geometry.triggerRight).toBeLessThanOrEqual(geometry.sendLeft + 1)

        await assertAccessible(auto.page, '[data-component="auto-model-preview"]')
        await captureAndVerify(auto.page, "03-preview-open-dark-auto-efficient.png")

        // 4. Collapsing Additional attributes hides the attribute list and flips aria-expanded.
        const attrsToggle = auto.page.locator('[data-action="auto-model-preview-attributes"]')
        expect(await attrsToggle.getAttribute("aria-expanded")).toBe("true")
        await attrsToggle.click()
        expect(await attrsToggle.getAttribute("aria-expanded")).toBe("false")
        await expect(auto.page.locator(".auto-model-preview-attrs-list").count()).resolves.toBe(0)
        await captureAndVerify(auto.page, "04-preview-collapsed-dark.png")
        await attrsToggle.click()
        expect(await attrsToggle.getAttribute("aria-expanded")).toBe("true")

        // 5. Editing the prompt displays the stale hint; clicking Preview model refreshes.
        await textarea.fill("Explain how session inbox delivery works.")
        await auto.page.locator(".auto-model-preview-stale").waitFor({ state: "visible" })
        await trigger.click()
        await auto.page.waitForFunction(() =>
          document
            .querySelector(".auto-model-preview-task-title")
            ?.textContent?.includes("Investigation · Codebase Understanding"),
        )

        // 6. Clearing the prompt closes the open preview automatically and disables the button again.
        await textarea.fill("")
        await panel.waitFor({ state: "hidden" })
        await expect(trigger.isVisible()).resolves.toBe(true)
        await expect(trigger.isDisabled()).resolves.toBe(true)

        // 7. Re-typing the previously previewed prompt, toggling repeatedly, and pressing Escape hits the cache (no extra RPCs).
        expect(auto.previewRequests()).toBe(2)
        await textarea.fill(PROMPT)
        await expect(trigger.isDisabled()).resolves.toBe(false)
        await trigger.click()
        await panel.waitFor({ state: "visible" })
        await trigger.click()
        await panel.waitFor({ state: "hidden" })
        await trigger.click()
        await panel.waitFor({ state: "visible" })
        expect(auto.previewRequests()).toBe(2)
        await auto.page.keyboard.press("Escape")
        await panel.waitFor({ state: "hidden" })
      } finally {
        await auto.context.close()
      }

      // 8. Explicit model (Claude Opus 4.6) with candidate comparison table (T26 shape): renders Current badge and costs.
      const explicit = await mount("?theme=dark&model=explicit&candidates=1")
      try {
        const trigger = explicit.page.locator('[data-action="auto-model-preview"]')
        await expect(trigger.isDisabled()).resolves.toBe(true)
        await explicit.page.locator("textarea.prompt-input").fill(PROMPT)
        await expect(trigger.isDisabled()).resolves.toBe(false)
        await trigger.click()
        const panel = explicit.page.locator('[data-component="auto-model-preview"]')
        await panel.waitFor({ state: "visible" })
        await explicit.page.locator(".auto-model-preview-task-title").waitFor({ state: "visible" })
        const text = (await panel.textContent()) ?? ""
        expect(text).toContain("Current")
        expect(text).toContain("Claude Opus 4.6")
        expect(text).toContain("~$0.04")
        expect(text).toContain("Consider Auto Frontier")
        await assertAccessible(explicit.page, '[data-component="auto-model-preview"]')
        await captureAndVerify(explicit.page, "05-preview-open-dark-explicit-model.png")
      } finally {
        await explicit.context.close()
      }

      // 9. Unavailable selection (gateway returned model: null): shows Unavailable badge while keeping live classification.
      const unavailable = await mount("?theme=dark&model=frontier&unavailable=1")
      try {
        const trigger = unavailable.page.locator('[data-action="auto-model-preview"]')
        await unavailable.page.locator("textarea.prompt-input").fill(PROMPT)
        await trigger.click()
        const panel = unavailable.page.locator('[data-component="auto-model-preview"]')
        await panel.waitFor({ state: "visible" })
        await unavailable.page.locator(".auto-model-preview-task-title").waitFor({ state: "visible" })
        const text = (await panel.textContent()) ?? ""
        expect(text).toContain("Refactoring · Code Cleanup")
        expect(text).toContain("Unavailable")
        expect(text).toContain("No eligible model is available")
        await assertAccessible(unavailable.page, '[data-component="auto-model-preview"]')
      } finally {
        await unavailable.context.close()
      }

      // 10. Light Modern theme + missing attributes ("Not available.") + accessibility check.
      const light = await mount("?theme=light&model=auto&missing=1")
      try {
        const trigger = light.page.locator('[data-action="auto-model-preview"]')
        await expect(trigger.isDisabled()).resolves.toBe(true)
        await light.page.locator("textarea.prompt-input").fill(PROMPT)
        await expect(trigger.isDisabled()).resolves.toBe(false)
        await trigger.click()
        const panel = light.page.locator('[data-component="auto-model-preview"]')
        await panel.waitFor({ state: "visible" })
        await light.page.locator(".auto-model-preview-task-title").waitFor({ state: "visible" })
        expect((await panel.textContent()) ?? "").toContain("Not available.")
        await assertAccessible(light.page, '[data-component="auto-model-preview"]')
        await captureAndVerify(light.page, "06-preview-open-light-missing-attrs.png")
      } finally {
        await light.context.close()
      }
    } finally {
      await browser.close()
    }
  },
  60_000,
)
