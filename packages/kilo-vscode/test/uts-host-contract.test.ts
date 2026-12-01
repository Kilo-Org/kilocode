import { describe, expect, test } from "bun:test"
import { unlinkSync } from "node:fs"
import path from "node:path"
import { build } from "esbuild"
import { createSolidPlugin } from "../script/solid-cache"
import { environment } from "../src/server"

const root = path.resolve(import.meta.dir, "..")
const webview = path.join(root, "webview-ui")

describe("the v2 server environment forwards an operator token issuer selector", () => {
  test("an inherited selector survives while the managed names are replaced", () => {
    const env = environment(
      {
        PATH: "/usr/bin",
        KILO_CLI_TOKEN_ISSUER: "uts",
        OPENCODE_PASSWORD: "inherited",
        KILO_PARENT_PID: "1",
        KILO_TELEMETRY_LEVEL: "all",
        KILO_BROWSER_BROKER_TOKEN: "inherited",
        KILO_DISABLE_CLAUDE_CODE: "inherited",
      },
      { OPENCODE_PASSWORD: "generated" },
    )

    expect(env.KILO_CLI_TOKEN_ISSUER).toBe("uts")
    expect(env.PATH).toBe("/usr/bin")
    expect(env.OPENCODE_PASSWORD).toBe("generated")
    expect(env.KILO_PARENT_PID).toBeUndefined()
    expect(env.KILO_TELEMETRY_LEVEL).toBeUndefined()
    expect(env.KILO_BROWSER_BROKER_TOKEN).toBeUndefined()
    expect(env.KILO_DISABLE_CLAUDE_CODE).toBeUndefined()
  })
})

describe("the v2 profile login forwards no credential to the webview", () => {
  test("a credential-bearing OAuth result reaches neither the device state nor the view", async () => {
    const solid = path.dirname(Bun.resolveSync("solid-js/package.json", webview))
    const aliases: Record<string, string> = {
      "solid-js": path.join(solid, "dist/solid.js"),
      "solid-js/web": path.join(solid, "web/dist/web.js"),
      "solid-js/store": path.join(solid, "store/dist/store.js"),
    }
    const result = await build({
      entryPoints: [path.join(root, "test/fixtures/profile-login-credentials.tsx")],
      bundle: true,
      conditions: ["browser"],
      external: ["happy-dom"],
      format: "esm",
      platform: "node",
      logLevel: "silent",
      loader: { ".css": "empty" },
      plugins: [
        {
          name: "solid-dedupe",
          setup(ctx) {
            ctx.onResolve({ filter: /^solid-js(\/web|\/store)?$/ }, (args) => ({ path: aliases[args.path] }))
          },
        },
        createSolidPlugin({ root }),
      ],
      target: "es2022",
      write: false,
    })
    const file = path.join(root, `.profile-login-credentials-${crypto.randomUUID()}.mjs`)
    await Bun.write(file, result.outputFiles[0]!.contents)
    try {
      const child = Bun.spawnSync([process.execPath, file], { cwd: webview, stdout: "pipe", stderr: "pipe" })
      expect(child.exitCode, child.stdout.toString() + child.stderr.toString()).toBe(0)
    } finally {
      unlinkSync(file)
    }
  }, 30_000)
})
