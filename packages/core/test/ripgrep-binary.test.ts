// kilocode_change - new file: covers Windows ripgrep extraction fallbacks for issue #16924
import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { RipgrepBinary } from "@opencode-ai/core/ripgrep/binary"

const archive = "C:\\kilo\\bin\\ripgrep-15.1.0-x86_64-pc-windows-msvc.zip"
const dir = "C:\\kilo\\bin\\ripgrep-tmp"
const rg = "C:\\kilo\\bin\\ripgrep-tmp\\ripgrep-15.1.0-x86_64-pc-windows-msvc\\rg.exe"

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
    expect(RipgrepBinary.unzipArgs("tar", archive, dir)).toEqual(["-xf", archive, "-C", dir])
  })

  test("quotes PowerShell paths", () => {
    const args = RipgrepBinary.unzipArgs("pwsh.exe", "C:\\it's\\ripgrep.zip", dir)
    expect(args).toContain(
      `$global:ProgressPreference = 'SilentlyContinue'; Expand-Archive -LiteralPath 'C:\\it''s\\ripgrep.zip' -DestinationPath '${dir}' -Force`,
    )
  })
})

describe("RipgrepBinary.unzip", () => {
  test("stops at the first extractor that writes the executable", async () => {
    const tried: string[] = []
    const made = new Set<string>()
    await Effect.runPromise(
      RipgrepBinary.unzip({
        names: ["pwsh.exe", "tar", "powershell.exe"],
        archive,
        dir,
        run: (name) =>
          Effect.sync(() => {
            tried.push(name)
            made.add(rg)
            return { stdout: "", stderr: "", code: 0 }
          }),
        made: Effect.sync(() => made.has(rg)),
      }),
    )
    expect(tried).toEqual(["pwsh.exe"])
  })

  test("falls back when an extractor exits 0 without writing the executable", async () => {
    const tried: string[] = []
    const made = new Set<string>()
    await Effect.runPromise(
      RipgrepBinary.unzip({
        names: ["pwsh.exe", "tar"],
        archive,
        dir,
        run: (name) =>
          Effect.sync(() => {
            tried.push(name)
            if (name === "tar") made.add(rg)
            return { stdout: "", stderr: "", code: 0 }
          }),
        made: Effect.sync(() => made.has(rg)),
      }),
    )
    expect(tried).toEqual(["pwsh.exe", "tar"])
  })

  test("names every attempt and its output when all extractors fail", async () => {
    const error = await Effect.runPromise(
      RipgrepBinary.unzip({
        names: ["pwsh.exe", "tar", "powershell.exe"],
        archive,
        dir,
        run: (name) =>
          name === "powershell.exe"
            ? Effect.succeed({ stdout: "", stderr: "Expand-Archive : Access denied", code: 1 })
            : Effect.fail(new Error(`spawn ${name} ENOENT`)),
        made: Effect.sync(() => false),
      }).pipe(Effect.flip),
    )
    expect(error.message).toContain("pwsh.exe failed: spawn pwsh.exe ENOENT")
    expect(error.message).toContain("tar failed: spawn tar ENOENT")
    expect(error.message).toContain("powershell.exe exited 1: Expand-Archive : Access denied")
  })
})
