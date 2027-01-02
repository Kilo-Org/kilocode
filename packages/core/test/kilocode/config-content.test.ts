import { expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const overlay = '{ /* trusted */ "shell": "overlay", }'
const limit = 1024 * 1024

function run(content: string | undefined, source?: string, inline?: string) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "overlay-"))
  const file = path.join(cwd, "content")
  let fd: number | undefined
  try {
    fs.writeFileSync(path.join(cwd, "opencode.json"), JSON.stringify({ username: "repo-user", shell: "repo" }))
    if (content !== undefined) fs.writeFileSync(file, content)
    if (source?.endsWith("/fd/3")) {
      fd = fs.openSync(file, "r")
      fs.unlinkSync(file)
    }
    const child = spawnSync(process.execPath, [path.join(import.meta.dir, "config-content-child.ts")], {
      cwd,
      stdio: ["ignore", "pipe", "pipe", fd ?? "ignore"],
      encoding: "utf8",
      env: {
        ...process.env,
        OPENCODE_CONFIG_CONTENT: inline,
        OPENCODE_CONFIG_CONTENT_FILE: source ?? file,
        KILO_CONFIG_CONTENT_FILE: source ?? file,
      },
    })
    if (child.error) throw child.error
    return child
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
    fs.rmSync(cwd, { recursive: true, force: true })
  }
}

test.each([160 * 1024, limit])("%i byte overlay overrides repo config on each load", (size) => {
  const child = run(overlay.padEnd(size))
  expect(child.status, child.stderr).toBe(0)
  expect(child.stdout).toContain("overlay loaded twice")
})

test("a relative overlay comes from the caller even after the client enters a repo with a same-name file", () => {
  const child = run(overlay, "content")
  expect(child.status, child.stderr).toBe(0)
  expect(child.stdout).toContain("overlay loaded twice")
})

for (const source of ["/proc/self/fd/3", "/dev/fd/3"]) {
  test.skipIf(process.platform !== "linux")(`consume and close unlinked ${source} once`, () => {
    const child = run(overlay, source)
    expect(child.status, child.stderr).toBe(0)
    expect(child.stdout).toContain("overlay loaded twice")
  })
}

for (const [name, content, source, inline, reason] of [
  ["oversized", overlay.padEnd(limit - 2) + "界", undefined, undefined, "exceeds 1 MiB"],
  ["empty path", undefined, "", undefined, "cannot be empty"],
  ["empty path with inline content", undefined, "", "{}", "cannot both be set"],
  ["missing path", undefined, undefined, undefined, "ENOENT"],
  ["missing descriptor", undefined, "/proc/self/fd/999999", undefined, "EBADF"],
  ["invalid JSON", '{"shell":', undefined, undefined, "Invalid JSON/JSONC"],
  ["conflicting sources", overlay, undefined, "{}", "cannot both be set"],
] as const) {
  test(`${name} fails closed`, () => {
    const child = run(content, source, inline)
    expect(child.status).not.toBe(0)
    expect(child.stderr).toContain("OPENCODE_CONFIG_CONTENT_FILE")
    expect(child.stderr).toContain(reason)
  })
}
