import { describe, expect, test } from "bun:test"
import path from "node:path"
import { Effect } from "effect"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { resolveNpx } from "../../../src/kilocode/mcp/npx"
import { MCP } from "../../../src/mcp"
import { TestInstance } from "../../fixture/fixture"
import { testEffect } from "../../lib/effect"

const it = testEffect(LayerNode.compile(MCP.node))

describe.skipIf(process.platform !== "win32")("local MCP on Windows", () => {
  test("leaves explicit paths, other executables and missing shims to the SDK", () => {
    const env = { PATH: "" }
    for (const cmd of ["npx", "npx.cmd", "node", "npx.exe", "C:\\custom\\npx.cmd"]) {
      expect(resolveNpx(cmd, env)).toBe(cmd)
    }
  })

  it.instance("starts npx.cmd from the server PATH with the workspace as cwd", () =>
    Effect.gen(function* () {
      const { directory } = yield* TestInstance
      const mcp = yield* MCP.Service
      const bin = path.join(directory, "node install")
      const fixture = path.join(import.meta.dir, "../../fixture/mcp-lifecycle-stdio.ts")
      // npm's shim locates npx-cli.js relative to the batch file, not the MCP working directory.
      yield* Effect.promise(() => Bun.write(path.join(bin, "npx.cmd"), '@"%MCP_BUN%" "%~dp0cli.ts" %*\r\n'))
      yield* Effect.promise(() =>
        Bun.write(path.join(bin, "cli.ts"), 'if (process.argv[2] === "one & two") await import(process.argv[3])'),
      )
      yield* mcp.add("local", {
        type: "local",
        command: ["npx", "one & two", fixture],
        environment: { PATH: bin, MCP_BUN: process.execPath },
      })

      expect((yield* mcp.tools()).local_current_directory?.def.description).toBe(directory)
    }),
  )
})
