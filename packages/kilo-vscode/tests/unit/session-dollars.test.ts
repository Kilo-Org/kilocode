import { expect, it } from "bun:test"
import { unlinkSync } from "node:fs"
import path from "node:path"
import { build } from "esbuild"
import { solidPlugin } from "esbuild-plugin-solid"

it("removes session dollars from the live webview while preserving tokens and alert actions", async () => {
  const root = path.resolve(import.meta.dir, "../..")
  const solid = path.dirname(Bun.resolveSync("solid-js/package.json", path.join(root, "webview-ui")))
  const result = await build({
    entryPoints: [path.join(root, "tests/fixtures/session-dollars.tsx")],
    bundle: true,
    conditions: ["browser"],
    external: ["happy-dom"],
    format: "esm",
    loader: { ".svg": "dataurl" },
    platform: "node",
    plugins: [
      {
        name: "solid-dedupe",
        setup(ctx) {
          ctx.onResolve({ filter: /^solid-js(\/web|\/store)?$/ }, ({ path: name }) => {
            if (name === "solid-js/web") return { path: path.join(solid, "web/dist/web.js") }
            if (name === "solid-js/store") return { path: path.join(solid, "store/dist/store.js") }
            return { path: path.join(solid, "dist/solid.js") }
          })
          ctx.onResolve({ filter: /\?worker&url$/ }, () => ({ path: "worker", namespace: "worker-url" }))
          ctx.onLoad({ filter: /.*/, namespace: "worker-url" }, () => ({ contents: "export default undefined" }))
        },
      },
      solidPlugin(),
    ],
    write: false,
  })
  const file = path.join(root, `.session-dollars-${crypto.randomUUID()}.mjs`)
  await Bun.write(file, result.outputFiles[0]!.contents)
  try {
    const child = Bun.spawnSync(["bun", file], { cwd: root, stdout: "pipe", stderr: "pipe" })
    expect(child.exitCode, child.stdout.toString() + child.stderr.toString()).toBe(0)
  } finally {
    unlinkSync(file)
  }
})
