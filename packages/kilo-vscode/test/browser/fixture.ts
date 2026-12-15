import { build, type Loader, type OutputFile } from "esbuild"
import path from "node:path"
import { chromium, type Page } from "playwright-core"
import { createSolidPlugin } from "../../script/solid-cache"
import { executable, launchTimeout } from "../fixtures/chromium"

const root = path.resolve(import.meta.dir, "../..")

export async function bundleFixture(entry: string, options?: { scriptOnly: boolean }) {
  const scriptOnly = options?.scriptOnly
  const loader: Record<string, Loader> = scriptOnly
    ? { ".svg": "text", ".css": "empty" }
    : { ".woff": "dataurl", ".woff2": "dataurl", ".ttf": "dataurl", ".svg": "text" }
  const bundle = await build({
    entryPoints: [path.join(import.meta.dir, `${entry}.tsx`)],
    outfile: scriptOnly ? "fixture.js" : `${entry}.js`,
    bundle: true,
    minify: !scriptOnly,
    platform: "browser",
    loader,
    plugins: [
      createSolidPlugin({ root }),
      {
        name: "webview-workers",
        setup(ctx) {
          // Exercise the production loader's main-thread fallback: no host injects a worker URI.
          ctx.onResolve({ filter: /pierre\/worker$/ }, () => ({
            path: path.join(root, "webview-ui/pierre-worker.ts"),
          }))
          const filter = scriptOnly ? /\?worker&url$/ : /markdown-shiki\.worker\.ts\?worker&url$/
          ctx.onResolve({ filter }, () => ({ path: scriptOnly ? "worker" : "markdown", namespace: "url" }))
          ctx.onLoad({ filter: /.*/, namespace: "url" }, () => ({ contents: 'export default ""' }))
        },
      },
    ],
    write: false,
  })
  return bundle.outputFiles
}

export function launchBrowser() {
  return chromium.launch({ executablePath: executable, timeout: launchTimeout })
}

export async function withWebview(
  entry: string,
  width: number,
  run: (page: Page, files: OutputFile[]) => Promise<void>,
) {
  const files = await bundleFixture(entry)
  const browser = await launchBrowser()
  try {
    const page = await browser.newPage({ viewport: { width, height: 700 } })
    await run(page, files)
  } finally {
    await browser.close()
  }
}

export async function mountInline(page: Page, files: OutputFile[]) {
  await page.route("http://webview.test/", (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" }),
  )
  await page.goto("http://webview.test/")
  await page.addStyleTag({ content: files.find((f) => f.path.endsWith(".css"))!.text })
  await page.addScriptTag({ content: files.find((f) => f.path.endsWith(".js"))!.text })
}
