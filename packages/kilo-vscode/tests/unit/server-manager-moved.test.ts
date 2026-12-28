import { afterEach, describe, expect, it } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as vscode from "vscode"
import { ServerManager, ServerStartupError } from "../../src/services/cli-backend/server-manager"

const dirs: string[] = []
const folders = Object.getOwnPropertyDescriptor(vscode.workspace, "workspaceFolders")
// Other test files leave `workspace.getConfiguration` stubbed, so use a known one that returns the default.
const config = Object.getOwnPropertyDescriptor(vscode.workspace, "getConfiguration")

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  if (folders) Object.defineProperty(vscode.workspace, "workspaceFolders", folders)
  if (config) Object.defineProperty(vscode.workspace, "getConfiguration", config)
})

function manager(script: string) {
  const root = mkdtempSync(join(tmpdir(), "kilo-moved-"))
  dirs.push(root)
  Object.defineProperty(vscode.workspace, "workspaceFolders", {
    configurable: true,
    value: [{ uri: { fsPath: root } }],
  })
  Object.defineProperty(vscode.workspace, "getConfiguration", {
    configurable: true,
    value: () => ({
      get: (_key: string, fallback?: unknown) => fallback,
      inspect: () => ({}),
      update: async () => undefined,
    }),
  })
  mkdirSync(join(root, "bin"), { recursive: true })
  writeFileSync(join(root, "bin", "kilo"), ["#!/bin/sh", script, ""].join("\n"), { mode: 0o700 })
  return new ServerManager({
    extensionPath: root,
    extensionUri: vscode.Uri.file(root),
    extensionMode: vscode.ExtensionMode.Production,
    globalStorageUri: vscode.Uri.file(join(root, "storage")),
    workspaceState: { get: (_key: string, fallback?: unknown) => fallback, update: async () => undefined },
    extension: { packageJSON: { version: "test" } },
  } as unknown as vscode.ExtensionContext)
}

describe.skipIf(process.platform === "win32")("ServerManager when the CLI reports a move to v2", () => {
  it("rejects with the moved message and offers the restore steps", async () => {
    const shown: string[][] = []
    const original = vscode.window.showErrorMessage
    Object.assign(vscode.window, {
      showErrorMessage: async (...items: string[]) => {
        shown.push(items)
        return undefined
      },
    })
    const err = await manager(
      [
        'echo "You\'ve moved to v2, please update" >&2',
        'echo "To go back to Kilo v1, follow the restore steps: https://kilo.ai/docs/getting-started/restore-v1" >&2',
        // Written after the process exits, while stderr is still open: `exit` fires before it arrives.
        '(sleep 0.3; echo "Your Kilo v1 backup folder: /b/kilo-legacy-v1" >&2) &',
        "exit 78",
      ].join("\n"),
    )
      .getServer()
      .then(
        () => undefined,
        (e: unknown) => e,
      )
      .finally(() => Object.assign(vscode.window, { showErrorMessage: original }))
    expect(err).toBeInstanceOf(ServerStartupError)
    const startup = err as ServerStartupError
    expect(startup.userMessage).toBe("You've moved to v2, please update")
    expect(startup.userDetails).toContain("https://kilo.ai/docs/getting-started/restore-v1")
    expect(startup.userDetails).toContain("Your Kilo v1 backup folder: /b/kilo-legacy-v1")
    expect(shown).toEqual([["You've moved to v2, please update", "Open restore steps"]])
  })

  it("keeps the generic message for other exit codes", async () => {
    const err = await manager('echo "boom" >&2\nexit 1')
      .getServer()
      .then(
        () => undefined,
        (e: unknown) => e,
      )
    expect(err).toBeInstanceOf(ServerStartupError)
    expect((err as ServerStartupError).userMessage).toBe("boom")
  })
})
