// A terminal tab stays mounted while other tabs become visible. Its selection state has to follow the visible tab:
// a captured value left a hidden terminal tab `aria-selected` and in the tab order, so closing a tab with Cmd+W moved
// keyboard focus to that hidden terminal tab instead of the tab on screen.
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { readdirSync, renameSync, rmSync } from "node:fs"
import path from "node:path"
import { build } from "esbuild"
import { createSolidPlugin } from "../script/solid-cache"

const root = path.resolve(import.meta.dir, "..")
const webview = path.join(root, "webview-ui")

describe("terminal tab rendering", () => {
  const dir = path.join(root, "node_modules", ".cache", `terminal-tabs-${crypto.randomUUID()}`)
  const file = path.join(dir, "terminal-tab-selection.js")

  beforeAll(async () => {
    const solid = path.dirname(Bun.resolveSync("solid-js/package.json", webview))
    const aliases: Record<string, string> = {
      "solid-js": path.join(solid, "dist/solid.js"),
      "solid-js/web": path.join(solid, "web/dist/web.js"),
      "solid-js/store": path.join(solid, "store/dist/store.js"),
    }
    await build({
      entryPoints: [path.join(root, "test/fixtures/terminal-tab-selection.tsx")],
      outdir: dir,
      splitting: true,
      bundle: true,
      conditions: ["browser"],
      external: ["happy-dom"],
      format: "esm",
      platform: "node",
      logLevel: "silent",
      loader: { ".css": "empty", ".svg": "text" },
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
      target: "es2022",
    })
  })

  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  function run(scenario: string) {
    const child = Bun.spawnSync([process.execPath, file, scenario], { cwd: webview, stdout: "pipe", stderr: "pipe" })
    expect(child.exitCode, child.stdout.toString() + child.stderr.toString()).toBe(0)
  }

  test("the rendered terminal tab follows the visible tab", () => {
    run("selection")
  })

  test("a failed Ghostty WASM load shows the terminal error status", () => {
    run("wasm")
  })

  test("a missing lazy renderer chunk shows the terminal error status", () => {
    const chunk = readdirSync(dir).find((name) => /^TerminalTab-.*\.js$/.test(name))
    if (!chunk) throw new Error("Missing TerminalTab test bundle")
    const target = path.join(dir, chunk)
    renameSync(target, `${target}.missing`)
    try {
      run("module")
    } finally {
      renameSync(`${target}.missing`, target)
    }
  })
})
