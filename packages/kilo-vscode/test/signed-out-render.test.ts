import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { rmSync } from "node:fs"
import path from "node:path"
import { build } from "esbuild"
import { createSolidPlugin } from "../script/solid-cache"

const root = path.resolve(import.meta.dir, "..")
const webview = path.join(root, "webview-ui")

describe("signed-out UI", () => {
  const file = path.join(root, `.signed-out-render-${crypto.randomUUID()}.mjs`)

  // Keep cold Solid compilation on Windows out of the render test's timeout.
  beforeAll(async () => {
    const solid = path.dirname(Bun.resolveSync("solid-js/package.json", webview))
    const aliases: Record<string, string> = {
      "solid-js": path.join(solid, "dist/solid.js"),
      "solid-js/web": path.join(solid, "web/dist/web.js"),
      "solid-js/store": path.join(solid, "store/dist/store.js"),
    }
    await build({
      entryPoints: [path.join(root, "test/fixtures/signed-out-render.tsx")],
      bundle: true,
      conditions: ["browser"],
      external: ["happy-dom"],
      format: "esm",
      platform: "node",
      logLevel: "silent",
      loader: { ".css": "empty", ".svg": "dataurl" },
      plugins: [
        {
          name: "solid-dedupe",
          setup(ctx) {
            ctx.onResolve({ filter: /^solid-js(\/web|\/store)?$/ }, (args) => ({ path: aliases[args.path] }))
            ctx.onResolve({ filter: /\?worker&url$/ }, (args) => ({ path: args.path, namespace: "worker-url" }))
            ctx.onLoad({ filter: /.*/, namespace: "worker-url" }, () => ({ contents: 'export default ""', loader: "js" }))
          },
        },
        createSolidPlugin({ root }),
      ],
      target: "es2022",
      outfile: file,
    })
  }, 60_000)

  afterAll(() => rmSync(file, { force: true }))

  test("renders ErrorCard signed-out prompt, DeviceAuthCard 10:00 fallback, and ProfilePanel auto-login", () => {
    const child = Bun.spawnSync([process.execPath, file], { cwd: webview, stdout: "pipe", stderr: "pipe" })
    expect(child.exitCode, child.stdout.toString() + child.stderr.toString()).toBe(0)
  })
})
