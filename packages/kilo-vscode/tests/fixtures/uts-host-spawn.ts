import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as vscode from "vscode"
import { ServerManager } from "../../src/services/cli-backend/server-manager"

const root = mkdtempSync(join(tmpdir(), "uts-spawn-"))
const stamp = join(root, "child.selector")
mkdirSync(join(root, "bin"), { recursive: true })
writeFileSync(
  join(root, "bin", "kilo"),
  [
    "#!/bin/sh",
    `printf '%s\\n' "\${KILO_CLI_TOKEN_ISSUER}" "\${KILO_CLI_MANAGED_ACCOUNT_WIRE}" > "${stamp}"`,
    'echo "kilo server listening on http://127.0.0.1:43210"',
    "exec sleep 30",
    "",
  ].join("\n"),
  { mode: 0o700 },
)

Object.defineProperty(vscode.workspace, "workspaceFolders", {
  configurable: true,
  value: [{ uri: { fsPath: root } }],
})
process.env.KILO_CLI_TOKEN_ISSUER = "uts"
delete process.env.KILO_CLI_MANAGED_ACCOUNT_WIRE
const manager = new ServerManager({
  extensionPath: root,
  extensionUri: vscode.Uri.file(root),
  extensionMode: vscode.ExtensionMode.Development,
  globalStorageUri: vscode.Uri.file(join(root, "storage")),
  workspaceState: { get: (_key: string, fallback?: unknown) => fallback, update: async () => undefined },
  extension: { packageJSON: { version: "test" } },
} as unknown as vscode.ExtensionContext)
try {
  const server = await manager.getServer()
  assert.equal(server.port, 43210)
  assert.equal(readFileSync(stamp, "utf8"), "uts\n1\n")
} finally {
  manager.dispose()
  rmSync(root, { recursive: true, force: true })
}
process.exit(0)
