// kilocode_change - new file
import { expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { withTimeout } from "../../../src/util/timeout"

const entry = join(import.meta.dir, "../../../src/index.ts")
const preload = join(import.meta.dir, "fixture/managed-bind-failure-preload.ts")

function env(root: string, extra: Record<string, string> = {}) {
  return {
    PATH: process.env.PATH,
    HOME: root,
    XDG_CONFIG_HOME: join(root, "config"),
    XDG_CACHE_HOME: join(root, "cache"),
    XDG_STATE_HOME: join(root, "state"),
    XDG_DATA_HOME: join(root, "data"),
    KILO_TEST_HOME: join(root, "home"),
    KILO_TEST_MANAGED_CONFIG_DIR: join(root, "managed"),
    KILO_API_URL: "http://127.0.0.1:1",
    KILO_CLI_TOKEN_ISSUER: "uts",
    KILO_CLI_MANAGED_ACCOUNT_WIRE: "1",
    KILO_DISABLE_DEFAULT_PLUGINS: "true",
    KILO_DISABLE_MODELS_FETCH: "1",
    KILO_TELEMETRY_LEVEL: "off",
    ...extra,
  }
}

test(
  "a failed managed listener bind exits 1 after the worker teardown",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "kilo-tui-bind-failure-"))
    const teardown = join(root, "worker-teardown")
    const child = Bun.spawn([process.execPath, "--conditions=browser", "--preload", preload, entry], {
      cwd: root,
      env: env(root, { KILO_TEST_MANAGED_TEARDOWN: teardown }),
      stdin: "ignore",
      stdout: "ignore",
      stderr: "pipe",
    })
    try {
      const exited = withTimeout(child.exited, 30_000, "timed out waiting for the CLI to exit")
      const [exit, stderr] = await Promise.all([exited, new Response(child.stderr).text()])
      expect(stderr).toContain("Kilo sign-in could not start its local listener. Retry the command.")
      expect(exit).toBe(1)
      // The worker received its shutdown request before the process exited.
      expect(await Bun.file(teardown).text()).toBe("shutdown\n")
    } finally {
      if (child.exitCode === null) child.kill()
      await rm(root, { recursive: true, force: true })
    }
  },
  60_000,
)

test(
  "a disallowed bind exits before a worktree is created",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "kilo-tui-bind-refused-"))
    const child = Bun.spawn(
      [process.execPath, "--conditions=browser", entry, "--worktree", "rejected", "--hostname", "192.168.1.10"],
      { cwd: root, env: env(root), stdin: "ignore", stdout: "ignore", stderr: "pipe" },
    )
    try {
      const exited = withTimeout(child.exited, 30_000, "timed out waiting for the CLI to exit")
      const [exit, stderr] = await Promise.all([exited, new Response(child.stderr).text()])
      expect(stderr).toContain("Managed Kilo sign-in cannot cancel or confirm on 192.168.1.10")
      expect(exit).toBe(1)
      // The bind validation runs before resolveTuiDirectory, so the named worktree never appears.
      expect(existsSync(join(root, ".kilo", "worktrees", "rejected"))).toBe(false)
    } finally {
      if (child.exitCode === null) child.kill()
      await rm(root, { recursive: true, force: true })
    }
  },
  60_000,
)
