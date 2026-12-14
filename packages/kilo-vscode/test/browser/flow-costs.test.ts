import { expect, test } from "bun:test"
import { build } from "esbuild"
import path from "node:path"
import { chromium } from "playwright-core"
import { createSolidPlugin } from "../../script/solid-cache"
import { executable, launchTimeout } from "../fixtures/chromium"

test.skipIf(!executable)(
  "the session header combines live Flow costs and links to the selected run",
  async () => {
    const root = path.resolve(import.meta.dir, "../..")
    const bundle = await build({
      entryPoints: [path.join(import.meta.dir, "flow-costs.tsx")],
      outfile: "fixture.js",
      bundle: true,
      minify: true,
      platform: "browser",
      loader: { ".woff": "dataurl", ".woff2": "dataurl", ".ttf": "dataurl", ".svg": "text" },
      plugins: [createSolidPlugin({ root })],
      write: false,
    })
    const browser = await chromium.launch({ executablePath: executable, timeout: launchTimeout })
    try {
      const page = await browser.newPage({ viewport: { width: 640, height: 480 }, timezoneId: "UTC" })
      page.setDefaultTimeout(5_000)
      await page.clock.install()
      const queries: string[] = []
      const transcripts: string[] = []
      await page.route("http://webview.test/**", (route) => {
        const request = route.request()
        const url = new URL(request.url())
        if (url.pathname === "/")
          return route.fulfill({
            contentType: "text/html",
            body: `<!doctype html><html lang="en"><link rel="stylesheet" href="fixture.css">
        <style>:root {
          --vscode-font-family: system-ui;
          --vscode-editor-background: #1f1f1f;
          --vscode-editorWidget-background: #262626;
          --vscode-editor-foreground: #efefef;
          --vscode-foreground: #ddd;
          --vscode-descriptionForeground: #aaa;
          --vscode-textLink-foreground: #66baff;
          --vscode-panel-border: #444;
          --vscode-widget-border: #555;
          background: var(--vscode-editor-background);
        }</style><script defer src="fixture.js"></script><body></body></html>`,
          })
        const asset = bundle.outputFiles.find((file) => path.basename(file.path) === url.pathname.slice(1))
        if (asset)
          return route.fulfill({
            contentType: asset.path.endsWith(".css") ? "text/css" : "text/javascript",
            body: asset.text,
          })
        if (url.pathname.endsWith("/message")) {
          transcripts.push(url.pathname)
          return route.fulfill({
            json: {
              data: [
                {
                  id: "msg_setup",
                  type: "assistant",
                  time: { created: 1 },
                  agent: "code",
                  model: { providerID: "fixture", id: "model" },
                  content: [
                    {
                      type: "tool",
                      id: "call_setup",
                      name: "subagent",
                      time: { created: 1 },
                      state: {
                        status: "completed",
                        input: { description: "Check dependencies" },
                        metadata: { sessionID: "ses_task" },
                        content: [],
                      },
                    },
                  ],
                },
              ],
              cursor: {},
            },
          })
        }
        if (url.pathname === "/api/rpc/kilocode.flow/costs") {
          queries.push(request.postDataJSON().input.sourceSessionID)
          if (queries.length === 2) return route.fulfill({ status: 500 })
          const active = queries.length === 1
          return route.fulfill({
            json: {
              output: {
                flows: [
                  {
                    flowID: "flw_daily",
                    name: "Daily maintenance",
                    cost: active ? 1 : 2,
                    active,
                    count: 4,
                    runs: [
                      { sessionID: "ses_latest", created: Date.UTC(2026, 0, 2, 9), cost: active ? 0.25 : 1.25 },
                      { sessionID: "ses_previous", created: Date.UTC(2026, 0, 1, 9), cost: 0.75 },
                    ],
                  },
                ],
              },
            },
          })
        }
        return route.fulfill({ status: 404 })
      })
      await page.goto("http://webview.test/")
      const total = page.locator(".task-cost-trigger")
      await total.filter({ hasText: "$1.75" }).click()
      const panel = page.locator(".task-cost-panel")
      await panel.getByText("Running", { exact: false }).waitFor()
      await page.clock.fastForward(5_000)
      await panel.getByText("Flow costs unavailable").waitFor()
      expect(await total.innerText()).not.toContain("$1.75")
      await panel.getByRole("button", { name: "Retry" }).click()
      await total.filter({ hasText: "$2.75" }).waitFor()
      await panel.getByText("Available runs: 2/4").waitFor()
      await panel.getByText("$1.25").waitFor()
      await panel.getByText("Check dependencies").waitFor()
      expect(await panel.innerText()).toContain("$2.00")
      await page.clock.fastForward(10_000)
      expect(queries).toEqual(["ses_setup", "ses_setup", "ses_setup"])
      expect(transcripts).toEqual(["/api/session/ses_setup/message"])
      await panel.getByRole("button", { name: /Daily maintenance.*\$0\.75/ }).click()
      expect(new URL(page.url()).hash).toBe("#ses_previous")
      await panel.waitFor({ state: "hidden" })

      // An older service still knows about Flows but doesn't implement the cost method.
      await page.route("**/api/rpc/kilocode.flow/costs*", (route) =>
        route.fulfill({
          status: 400,
          json: { _tag: "RpcError", type: "rpc.method_not_found", message: "Unknown method" },
        }),
      )
      await page.reload({ waitUntil: "networkidle" })
      await page.getByText("$0.75", { exact: true }).waitFor()
      expect(await total.count()).toBe(0)
    } finally {
      await browser.close()
    }
  },
  45_000,
)
