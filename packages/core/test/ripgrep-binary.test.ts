// kilocode_change - new file: covers Windows ripgrep extraction fallbacks for issue #16924
import { describe, expect, test } from "bun:test"
import path from "node:path"
import { Effect } from "effect"
import { RipgrepBinary } from "@opencode-ai/core/ripgrep/binary"

const archive = "C:\\kilo\\bin\\ripgrep-15.1.0-x86_64-pc-windows-msvc.zip"
const base = "C:\\kilo\\bin\\ripgrep-tmp"
const rg = "ripgrep-15.1.0-x86_64-pc-windows-msvc\\rg.exe"

const dirs = (name: string) => Effect.succeed(path.join(base, name))
const slug = (name: string) => name.replaceAll(".", "-")

describe("RipgrepBinary.extractors", () => {
  test("prefers pwsh over Windows PowerShell but keeps it as a last resort", () => {
    expect(RipgrepBinary.extractors((name) => name !== "powershell.exe")).toEqual(["pwsh.exe", "tar", "powershell.exe"])
  })

  test("uses tar when pwsh is missing", () => {
    expect(RipgrepBinary.extractors((name) => name === "tar")).toEqual(["tar", "powershell.exe"])
  })

  test("still tries Windows PowerShell when nothing else is found", () => {
    expect(RipgrepBinary.extractors(() => false)).toEqual(["powershell.exe"])
  })
})

describe("RipgrepBinary.unzipArgs", () => {
  test("extracts zip archives with bsdtar", () => {
    expect(RipgrepBinary.unzipArgs("tar", archive, base)).toEqual(["-xf", archive, "-C", base])
  })

  test("quotes PowerShell paths", () => {
    const args = RipgrepBinary.unzipArgs("pwsh.exe", "C:\\it's\\ripgrep.zip", base)
    expect(args).toContain(
      `$global:ProgressPreference = 'SilentlyContinue'; Expand-Archive -LiteralPath 'C:\\it''s\\ripgrep.zip' -DestinationPath '${base}' -Force`,
    )
  })
})

describe("RipgrepBinary.unzip", () => {
  test("stops at the first extractor that writes the executable", async () => {
    const tried: string[] = []
    const files = new Set<string>()
    const dir = await Effect.runPromise(
      RipgrepBinary.unzip({
        names: ["pwsh.exe", "tar", "powershell.exe"],
        archive,
        dir: dirs,
        run: (name) =>
          Effect.sync(() => {
            tried.push(name)
            files.add(path.join(base, slug(name), rg))
            return { stdout: "", stderr: "", code: 0 }
          }),
        made: (dir) => Effect.sync(() => files.has(path.join(dir, rg))),
      }),
    )
    expect(tried).toEqual(["pwsh.exe"])
    expect(dir).toBe(path.join(base, "pwsh-exe"))
  })

  test("keeps a stale executable from an earlier attempt out of the next attempt", async () => {
    const tried: string[] = []
    const files = new Set<string>()
    const error = await Effect.runPromise(
      RipgrepBinary.unzip({
        names: ["pwsh.exe", "tar"],
        archive,
        dir: dirs,
        run: (name) =>
          Effect.sync(() => {
            tried.push(name)
            if (name !== "pwsh.exe") return { stdout: "", stderr: "", code: 0 }
            files.add(path.join(base, slug(name), rg))
            return { stdout: "", stderr: "Expand-Archive : Partial write", code: 1 }
          }),
        made: (dir) => Effect.sync(() => files.has(path.join(dir, rg))),
      }).pipe(Effect.flip),
    )
    expect(tried).toEqual(["pwsh.exe", "tar"])
    expect(files.has(path.join(base, "pwsh-exe", rg))).toBe(true)
    expect(error.message).toContain("tar exited 0 but wrote no ripgrep executable")
  })

  test("names every attempt and its output when all extractors fail", async () => {
    const error = await Effect.runPromise(
      RipgrepBinary.unzip({
        names: ["pwsh.exe", "tar", "powershell.exe"],
        archive,
        dir: dirs,
        run: (name) =>
          name === "powershell.exe"
            ? Effect.succeed({ stdout: "writing output", stderr: "Expand-Archive : Access denied", code: 1 })
            : Effect.fail(new Error(`spawn ${name} ENOENT`)),
        made: () => Effect.succeed(false),
      }).pipe(Effect.flip),
    )
    expect(error.message).toContain("pwsh.exe failed: spawn pwsh.exe ENOENT")
    expect(error.message).toContain("tar failed: spawn tar ENOENT")
    expect(error.message).toContain("powershell.exe exited 1: Expand-Archive : Access denied\nwriting output")
  })

  test("bounds the retained output of a failing extractor", async () => {
    const error = await Effect.runPromise(
      RipgrepBinary.unzip({
        names: ["pwsh.exe"],
        archive,
        dir: dirs,
        run: () => Effect.succeed({ stdout: "", stderr: "x".repeat(10_000), code: 1 }),
        made: () => Effect.succeed(false),
      }).pipe(Effect.flip),
    )
    expect(error.message.length).toBeLessThan(2300)
    expect(error.message).toContain("...")
  })
})
