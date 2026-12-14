import { describe, expect, test } from "bun:test"
import path from "node:path"

// Loads the parser in a subprocess: `loadRequiredLanguageParsers` is real-WASM work, and the sibling `index.test.ts`
// replaces the module process-wide with `mock.module`, which would otherwise leak into a directory run.
const load = async (files: readonly string[]) => {
  const script = `
    import { loadRequiredLanguageParsers } from ${JSON.stringify(
      path.join(import.meta.dir, "../../../src/tree-sitter/languageParser.ts"),
    )}
    const parsers = await loadRequiredLanguageParsers(${JSON.stringify(files)})
    console.log(JSON.stringify({
      keys: Object.keys(parsers),
      scala: parsers.scala
        ? parsers.scala.query.captures(parsers.scala.parser.parse(
            ["package demo", "class Circle(radius: Int)", "object Main {", "  val pi = 3.14", "}"].join("\\n"),
          ).rootNode).filter((c) => c.name.includes("definition")).map((c) => c.node.text)
        : undefined,
    }))
  `
  const proc = Bun.spawn(["bun", "-e", script], { stdout: "pipe", stderr: "pipe" })
  const out = await new Response(proc.stdout).text()
  const err = await new Response(proc.stderr).text()
  if ((await proc.exited) !== 0) throw new Error(err || out)
  return JSON.parse(out.trim()) as { keys: string[]; scala?: string[] }
}

describe("loadRequiredLanguageParsers", () => {
  test("resolves the real scala grammar and captures definitions", async () => {
    // Scala used to parse through the Lua query as a compatibility shim; this pins the dedicated grammar file
    // shipping in the pinned `tree-sitter-wasms` package and its query matching real definitions.
    const result = await load(["Example.scala"])
    expect(result.scala).toContain("Circle")
    expect(result.scala).toContain("Main")
  })

  test("keys embedded template parsers by extension", async () => {
    // The grammar name is `embedded_template`, shared by ejs/erb, but the map is keyed by the file extension.
    expect((await load(["view.ejs", "view.erb"])).keys.sort()).toEqual(["ejs", "erb"])
  })
})
