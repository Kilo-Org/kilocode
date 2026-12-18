import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { allowed, message } from "../src/indexing/root"

describe("indexing root boundaries", () => {
  test.each(["/", "/workspace/..", "C:\\", "D:/", "\\\\server\\share\\", "\\\\?\\C:\\", "\\\\?\\UNC\\server\\share\\"])(
    "blocks filesystem root %s",
    (directory) => {
      expect(allowed(directory)).toBe(false)
    },
  )

  test("blocks home directory, dirty-newline HOME, and symlinks to home or root while allowing projects", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "kilo-indexing-root-"))
    const root = path.parse(dir).root
    const project = path.join(dir, "project")
    const homeLink = path.join(dir, "home-alias")
    const rootLink = path.join(dir, "root-alias")
    const kind = process.platform === "win32" ? "junction" : "dir"
    await fs.mkdir(project)
    await fs.symlink(dir, homeLink, kind)
    await fs.symlink(root, rootLink, kind)
    try {
      expect(allowed(dir, dir)).toBe(false)
      expect(allowed(dir, `${dir}\n`)).toBe(false)
      expect(allowed(homeLink, dir)).toBe(false)
      expect(allowed(rootLink, dir)).toBe(false)
      expect(allowed(project, dir)).toBe(true)
      expect(allowed(project, `${dir}\r\n`)).toBe(true)
      expect(message).toContain("Automatic indexing is disabled in home and filesystem root directories.")
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  test("falls back to os.homedir() instead of failing open when home or test home env is blank", () => {
    const savedKilo = process.env.KILO_TEST_HOME
    const savedTest = process.env.OPENCODE_TEST_HOME
    const savedDir = process.env.OPENCODE_HOME_DIR
    try {
      process.env.KILO_TEST_HOME = "   \n"
      process.env.OPENCODE_TEST_HOME = ""
      process.env.OPENCODE_HOME_DIR = ""
      const realHome = os.homedir()
      expect(allowed(realHome, "")).toBe(false)
      expect(allowed(realHome, "   \r\n")).toBe(false)
      expect(allowed(realHome)).toBe(false)
    } finally {
      if (savedKilo === undefined) delete process.env.KILO_TEST_HOME
      else process.env.KILO_TEST_HOME = savedKilo
      if (savedTest === undefined) delete process.env.OPENCODE_TEST_HOME
      else process.env.OPENCODE_TEST_HOME = savedTest
      if (savedDir === undefined) delete process.env.OPENCODE_HOME_DIR
      else process.env.OPENCODE_HOME_DIR = savedDir
    }
  })
})
