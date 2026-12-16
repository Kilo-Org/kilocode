import { expect } from "bun:test"
import { rmSync } from "node:fs"
import path from "node:path"
import { build } from "esbuild"
import { createSolidPlugin } from "../../script/solid-cache"

const root = path.resolve(import.meta.dir, "../..")
const webview = path.join(root, "webview-ui")
const solid = path.dirname(Bun.resolveSync("solid-js/package.json", webview))
const aliases: Record<string, string> = {
  "solid-js": path.join(solid, "dist/solid.js"),
  "solid-js/web": path.join(solid, "web/dist/web.js"),
  "solid-js/store": path.join(solid, "store/dist/store.js"),
}

export function solidDomFixture(entry: string, options: { svg: "text" | "dataurl"; worker: RegExp }) {
  const file = path.join(root, `.${entry}-${crypto.randomUUID()}.mjs`)
  return {
    async build() {
      await build({
        entryPoints: [path.join(import.meta.dir, `${entry}.tsx`)],
        outfile: file,
        bundle: true,
        conditions: ["browser"],
        external: ["happy-dom"],
        format: "esm",
        platform: "node",
        target: "es2022",
        logLevel: "silent",
        loader: { ".css": "empty", ".svg": options.svg },
        plugins: [
          {
            name: "solid-dom",
            setup(ctx) {
              ctx.onResolve({ filter: /^solid-js(\/web|\/store)?$/ }, (args) => ({ path: aliases[args.path] }))
              ctx.onResolve({ filter: options.worker }, (args) => ({ path: args.path, namespace: "worker-url" }))
              ctx.onLoad({ filter: /.*/, namespace: "worker-url" }, () => ({ contents: 'export default ""' }))
            },
          },
          createSolidPlugin({ root }),
        ],
      })
    },
    run() {
      const child = Bun.spawnSync([process.execPath, file], { cwd: webview, stdout: "pipe", stderr: "pipe" })
      expect(child.exitCode, child.stdout.toString() + child.stderr.toString()).toBe(0)
    },
    cleanup: () => rmSync(file, { force: true }),
  }
}
