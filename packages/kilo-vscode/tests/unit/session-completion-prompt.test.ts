import { describe, expect, it } from "bun:test"
import { unlinkSync } from "node:fs"
import path from "node:path"
import { build } from "esbuild"
import { solidPlugin } from "esbuild-plugin-solid"

const ROOT = path.resolve(import.meta.dir, "../..")
const WEBVIEW = path.join(ROOT, "webview-ui")
const FIXTURE = path.join(ROOT, "tests/fixtures/session-completion-prompt.tsx")

const MOCKS: Record<string, string> = {
  vscode: "export const useVSCode = () => globalThis.__mockVscode",
  session: "export const useSession = () => globalThis.__mockSession",
  "local-tabs": "export const useLocalTabs = () => globalThis.__mockTabs",
  language: `export const useLanguage = () => ({
    t: (key, params) => {
      const value = globalThis.__mockLanguage[key] ?? key
      if (!params) return value
      return value.replace(/\\{\\{(\\w+)\\}\\}/g, (_, name) => String(params[name]))
    },
  })`,
}

describe("SessionCompletionPrompt", () => {
  it("shows, queues, opens and dismisses background completion prompts", async () => {
    const solid = path.dirname(Bun.resolveSync("solid-js/package.json", WEBVIEW))
    const aliases: Record<string, string> = {
      "solid-js": path.join(solid, "dist/solid.js"),
      "solid-js/web": path.join(solid, "web/dist/web.js"),
      "solid-js/store": path.join(solid, "store/dist/store.js"),
    }
    const dedupe = {
      name: "solid-dedupe",
      setup(ctx: Parameters<NonNullable<Parameters<typeof build>[0]["plugins"]>[number]["setup"]>[0]) {
        ctx.onResolve({ filter: /^solid-js(\/web|\/store)?$/ }, (args) => ({ path: aliases[args.path] }))
      },
    }
    const contexts = {
      name: "context-mocks",
      setup(ctx: Parameters<NonNullable<Parameters<typeof build>[0]["plugins"]>[number]["setup"]>[0]) {
        ctx.onResolve({ filter: /context\/(vscode|session|local-tabs|language)$/ }, (args) => ({
          path: args.path.split("/").pop()!,
          namespace: "mock-context",
        }))
        ctx.onLoad({ filter: /.*/, namespace: "mock-context" }, (args) => ({
          contents: MOCKS[args.path],
          loader: "js",
        }))
      },
    }
    const result = await build({
      entryPoints: [FIXTURE],
      bundle: true,
      conditions: ["browser"],
      external: ["happy-dom"],
      format: "esm",
      logLevel: "silent",
      platform: "node",
      plugins: [dedupe, contexts, solidPlugin()],
      target: "es2022",
      write: false,
    })
    const file = path.join(ROOT, `.session-completion-prompt-${crypto.randomUUID()}.mjs`)
    await Bun.write(file, result.outputFiles[0]!.contents)
    const child = Bun.spawnSync(["bun", file], { cwd: WEBVIEW, stdout: "pipe", stderr: "pipe" })
    unlinkSync(file)

    const output = child.stdout.toString() + child.stderr.toString()
    expect(child.exitCode, output).toBe(0)
  })
})
