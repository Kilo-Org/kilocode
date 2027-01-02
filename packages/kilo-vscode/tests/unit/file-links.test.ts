import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import * as path from "node:path"
import * as vscode from "vscode"
import { validateFiles } from "../../src/kilo-provider/file-links"

describe("validateFiles", () => {
  let root = ""
  const stat = vscode.workspace.fs.stat

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "kilo-file-links-"))
    await mkdir(path.join(root, "my-repo"))
    await mkdir(path.join(root, "src"))
    await writeFile(path.join(root, "src", "index.html"), "<html></html>")
    // The shared vscode mock always reports a file; report the real type so
    // directory candidates are exercised the way the extension host sees them.
    vscode.workspace.fs.stat = (async (uri: vscode.Uri) => {
      const { stat: real } = await import("node:fs/promises")
      const s = await real(uri.fsPath)
      return {
        type: s.isDirectory() ? vscode.FileType.Directory : vscode.FileType.File,
        ctime: 0,
        mtime: 0,
        size: s.size,
      }
    }) as typeof vscode.workspace.fs.stat
  })

  afterEach(async () => {
    vscode.workspace.fs.stat = stat
    await rm(root, { recursive: true, force: true })
  })

  it("accepts a relative directory path", async () => {
    expect(await validateFiles(root, ["./my-repo/"])).toEqual(["./my-repo/"])
  })

  it("accepts a relative file path", async () => {
    expect(await validateFiles(root, ["./src/index.html"])).toEqual(["./src/index.html"])
  })

  it("rejects a path that does not exist", async () => {
    expect(await validateFiles(root, ["./missing/"])).toEqual([])
  })

  it("rejects traversal outside the root", async () => {
    expect(await validateFiles(root, ["../"])).toEqual([])
  })
})
