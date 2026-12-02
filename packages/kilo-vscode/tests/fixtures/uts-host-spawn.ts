import assert from "node:assert/strict"
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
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
const daemon = Bun.which("dbus-daemon")
const gdbus = Bun.which("gdbus")
process.env.PATH = join(root, "bin")
delete process.env.XDG_RUNTIME_DIR
delete process.env.DBUS_SESSION_BUS_ADDRESS
delete process.env.KILO_CLI_MANAGED_ACCOUNT_WIRE
delete process.env.KILO_CLI_TOKEN_ISSUER
if (mode !== "no-tools") writeFileSync(join(root, "bin", "secret-tool"), "#!/bin/sh\nexit 0\n", { mode: 0o700 })
if (mode !== "live-bus") process.env.KILO_CLI_TOKEN_ISSUER = "uts"
let bus: Bun.Subprocess<"ignore", "pipe", "inherit"> | undefined
const manager = new ServerManager({
  extensionPath: root,
  extensionUri: vscode.Uri.file(root),
  extensionMode: vscode.ExtensionMode.Development,
  globalStorageUri: vscode.Uri.file(join(root, "storage")),
  workspaceState: { get: (_key: string, fallback?: unknown) => fallback, update: async () => undefined },
  extension: { packageJSON: { version: "test" } },
} as unknown as vscode.ExtensionContext)
try {
  if (mode === "live-bus" || mode === "stale-bus" || mode === "no-tools") {
    assert.ok(daemon && gdbus, "the launcher test needs dbus-daemon and gdbus")
    writeFileSync(join(root, "bin", "gdbus"), `#!/bin/sh\nexec "${gdbus}" "$@"\n`, { mode: 0o700 })
    const address = `unix:path=${join(root, "bus")}`
    bus = Bun.spawn([daemon, "--session", "--nofork", "--print-address=1", `--address=${address}`], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "inherit",
    })
    let ready = ""
    for await (const chunk of bus.stdout) {
      ready += Buffer.from(chunk).toString()
      if (ready.includes("\n")) break
    }
    assert.match(ready, /^unix:path=/)
    process.env.DBUS_SESSION_BUS_ADDRESS = ready.trim()
    if (mode === "stale-bus") {
      bus.kill("SIGKILL")
      await bus.exited
      assert.ok(lstatSync(join(root, "bus")).isSocket())
    }
  }
  const server = await manager.getServer()
  assert.equal(server.port, 43210)
  const managed = mode === "live-bus" || mode === "macos" || mode === "windows"
  assert.equal(readFileSync(stamp, "utf8"), `${managed ? "uts" : "legacy"}\n1\n`)
} finally {
  manager.dispose()
  if (bus) {
    bus.kill("SIGTERM")
    await bus.exited
  }
  rmSync(root, { recursive: true, force: true })
}
process.exit(0)
