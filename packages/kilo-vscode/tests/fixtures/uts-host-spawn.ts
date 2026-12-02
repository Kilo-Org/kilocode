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
    "exec /bin/sleep 30",
    "",
  ].join("\n"),
  { mode: 0o700 },
)

Object.defineProperty(vscode.workspace, "workspaceFolders", {
  configurable: true,
  value: [{ uri: { fsPath: root } }],
})
const mode = process.argv[2]
process.env.PATH = join(root, "bin")
delete process.env.XDG_RUNTIME_DIR
delete process.env.DBUS_SESSION_BUS_ADDRESS
delete process.env.KILO_CLI_MANAGED_ACCOUNT_WIRE
delete process.env.KILO_CLI_TOKEN_ISSUER
if (mode !== "no-bus") process.env.DBUS_SESSION_BUS_ADDRESS = "unix:path=/synthetic/session-bus"
if (mode !== "no-tools") {
  for (const command of ["gdbus", "secret-tool"]) {
    writeFileSync(join(root, "bin", command), "#!/bin/sh\nexit 0\n", { mode: 0o700 })
  }
}
if (mode === "no-bus" || mode === "no-tools") process.env.KILO_CLI_TOKEN_ISSUER = "uts"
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
  const managed = process.platform === "linux" && mode === "supported"
  assert.equal(readFileSync(stamp, "utf8"), `${managed ? "uts" : "legacy"}\n1\n`)
} finally {
  manager.dispose()
  rmSync(root, { recursive: true, force: true })
}
process.exit(0)
