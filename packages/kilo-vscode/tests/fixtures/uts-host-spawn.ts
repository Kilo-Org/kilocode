import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as vscode from "vscode"
import { ServerManager } from "../../src/services/cli-backend/server-manager"

const root = mkdtempSync(join(tmpdir(), "uts-spawn-"))
const stamp = join(root, "child.selector")
const mode = process.argv[2]
if (mode === "macos" || mode === "windows") {
  Object.defineProperty(process, "platform", { value: mode === "macos" ? "darwin" : "win32" })
}
mkdirSync(join(root, "bin"), { recursive: true })
writeFileSync(
  join(root, "bin", process.platform === "win32" ? "kilo.exe" : "kilo"),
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
const probe = join(root, "probe-ran")
for (const command of ["gdbus", "secret-tool"]) {
  writeFileSync(join(root, "bin", command), `#!/bin/sh\nprintf called > "${probe}"\n`, { mode: 0o700 })
}
process.env.PATH = join(root, "bin")
process.env.DBUS_SESSION_BUS_ADDRESS = "unix:path=/synthetic-session-bus"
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
  assert.equal(readFileSync(stamp, "utf8"), "\n1\n")
  assert.equal(existsSync(probe), false, "the host must not run an account probe")
} finally {
  manager.dispose()
  rmSync(root, { recursive: true, force: true })
}
process.exit(0)
