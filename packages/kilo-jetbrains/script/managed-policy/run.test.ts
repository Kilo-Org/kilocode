import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { join, resolve } from "node:path"
import { select } from "./run"
import { sandbox } from "./sandbox"

test("the baseline selects each ID once and isolates incompatible account and Core configurations", () => {
  const rows = select([])
  const ids = Object.values(rows).flat()
  expect(ids).toHaveLength(102)
  expect(new Set(ids).size).toBe(102)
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

test.skipIf(process.platform !== "darwin")("the macOS lab confines a real child to its private files", async () => {
  const parent = resolve(import.meta.dir, "../../.artifacts")
  mkdirSync(parent, { recursive: true })
  const dir = mkdtempSync(join(parent, "isolation-"))
  const root = join(dir, "lab")
  mkdirSync(root)
  try {
    // Only disposable files. Even a broken sandbox cannot affect the user's data.
    await Bun.write(join(dir, "outside"), "synthetic")
    const probe = `
      await Bun.write("inside", "synthetic")
      if (await Bun.file("inside").text() !== "synthetic") process.exit(2)
      const read = await Bun.file("../outside").text().then(() => false, err => err.code === "EPERM")
      const write = await Bun.write("../outside", "changed").then(() => false, err => err.code === "EPERM")
      process.exit(read && write ? 0 : 3)
    `
    const child = Bun.spawnSync([...sandbox(root, root), process.execPath, "-e", probe], {
      cwd: root,
      env: { HOME: root, TMPDIR: root },
      stderr: "pipe",
    })
    expect(child.exitCode).toBe(0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
