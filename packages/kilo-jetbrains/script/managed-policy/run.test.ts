import { expect, test } from "bun:test"
import { rejects } from "node:assert/strict"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { select } from "./run"
import { control, sandbox } from "./sandbox"

test("the baseline selects each ID once and isolates incompatible account and Core configurations", () => {
  const rows = select([])
  const ids = Object.values(rows).flat()
  expect(ids).toHaveLength(106)
  expect(new Set(ids).size).toBe(106)
  expect(rows["local-permissions"]).toContain("BIN-03-local-ask-org-allow")
  expect(rows["CFG-14-needs-organization"]).toEqual(["CFG-14-needs-organization"])
  expect(rows["CFG-16-org-switch-approve"]).toEqual(["CFG-16-org-switch-approve"])
  expect(rows.settings).toContain("RL-03-policy-revision-mid-prompt")
})

test("targeted runs reuse baseline selectors and reject unknown IDs rather than running everything", () => {
  expect(select(["BIN-04-", "BIN-04-ask", "CFG-19-"])).toEqual({
    default: ["BIN-04-ask"],
    settings: ["CFG-19-byok-actions-hidden"],
  })
  expect(() => select(["BIN-04-", "not-a-case"])).toThrow("Unknown scenario selector")
})

test.skipIf(process.platform !== "darwin")("the macOS lab also blocks host data outside /Users", async () => {
  const parent = join(realpathSync(tmpdir()), "kilo")
  mkdirSync(parent, { recursive: true, mode: 0o700 })
  expect(realpathSync(parent)).toBe(parent)
  expect(parent).not.toStartWith("/Users/")
  const dir = mkdtempSync(join(parent, "isolation-"))
  const root = join(dir, "lab")
  try {
    // Only disposable files. Even a broken sandbox cannot affect the user's data.
    mkdirSync(root)
    await Bun.write(join(dir, "outside"), "synthetic")
    symlinkSync("../outside", join(root, "link"))
    const probe = `
      if ([...new Intl.Segmenter().segment("ok")].length !== 2 || !new Date(0).toString()) process.exit(1)
      if (!require("node:fs").readdirSync("/dev/fd").includes("1")) process.exit(4)
      await Bun.write("inside", "synthetic")
      if (await Bun.file("inside").text() !== "synthetic") process.exit(2)
      for (const file of ["../outside", "link"]) {
        const read = await Bun.file(file).text().then(() => false, err => err.code === "EPERM")
        const write = await Bun.write(file, "changed").then(() => false, err => err.code === "EPERM")
        if (!read || !write) process.exit(3)
      }
    `
    const child = Bun.spawnSync([...sandbox(root, root), process.execPath, "-e", probe], {
      cwd: root,
      env: { HOME: root, TMPDIR: root },
      stderr: "pipe",
      timeout: 5_000,
    })
    expect(child.exitCode, child.stderr.toString()).toBe(0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

const limit = { ready: 1_500, command: 100, shutdown: 100, grace: 250 }

function spawn(source: string) {
  return Bun.spawn([process.execPath, "--no-env-file", "-e", source], {
    env: {},
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    timeout: 4_000,
    killSignal: "SIGKILL",
  })
}

test("the IDE channel decodes replies and shuts down normally on stdin EOF", async () => {
  const child = spawn(`
    console.log("KILO_LAB:status=b2s=")
    for await (const line of console) console.log("KILO_LAB:line=" + Buffer.from(line).toString("base64"))
  `)
  await control(child, async (cmd) => {
    expect(await cmd("ready")).toEqual({ status: "ok" })
    expect(await cmd("inspect", "test")).toEqual({ line: "inspect\ttest" })
  })
  expect(child.exitCode).toBe(0)
})

const posix = test.skipIf(process.platform === "win32")

posix("startup timeout rejects ready and lets the TERM handler exit", async () => {
  const child = spawn(`
    process.on("SIGTERM", () => process.exit(42))
    console.error("listening")
    setTimeout(() => process.exit(1), 3_000)
  `)
  const reader = child.stderr.getReader()
  await reader.read()
  reader.releaseLock()
  await rejects(
    control(
      child,
      async (cmd) => {
        await cmd("ready")
      },
      { ...limit, ready: 100 },
    ),
    /IDE ready timed out/,
  )
  expect(child.exitCode).toBe(42)
})

const stubborn = `
  process.on("SIGTERM", () => undefined)
  console.log("KILO_LAB:")
  setTimeout(() => process.exit(1), 3_000)
`

posix("a timed-out command cancels reads and refuses retries before escalating to KILL", async () => {
  const child = spawn(stubborn)
  await control(
    child,
    async (cmd) => {
      await cmd("ready")
      await rejects(cmd("inspect"), /IDE inspect timed out/)
      await rejects(cmd("abort"), /IDE inspect timed out/)
      expect(child.signalCode).toBeNull()
      expect(child.stdout.locked).toBe(false)
      expect(child.stderr.locked).toBe(false)
    },
    limit,
  )
  expect(child.signalCode).toBe("SIGKILL")
})

posix("shutdown escalates when the IDE ignores both stdin EOF and TERM", async () => {
  const child = spawn(stubborn)
  await control(
    child,
    async (cmd) => {
      await cmd("ready")
    },
    limit,
  )
  expect(child.signalCode).toBe("SIGKILL")
})
