import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { extractProperties, parse } from "./lab"
import { firstRunWindow } from "./matrix"
import { select } from "../run"

test("the Docker lab parser keeps boolean flags and selector pass-through", () => {
  expect(parse(["matrix", "--zsh", "--", "SHELL", "BIN-04-", "CFG-16-", "RL-01-"])).toEqual({
    command: "matrix",
    options: { zsh: "true" },
    rest: ["SHELL", "BIN-04-", "CFG-16-", "RL-01-"],
  })
  expect(parse(["install", "--kilo-zip", "/input/kilo.zip"])).toEqual({
    command: "install",
    options: { "kilo-zip": "/input/kilo.zip" },
    rest: [],
  })
})

test("the Docker lab validates flags and values per command", () => {
  expect(parse(["matrix", "--list", "CFG-01-"])).toEqual({
    command: "matrix",
    options: { list: "true" },
    rest: ["CFG-01-"],
  })
  expect(parse(["desktop", "--timeout", "30"]).options.timeout).toBe("30")
  expect(() => parse(["matrix", "--unknown"])).toThrow()
  expect(() => parse(["desktop", "--timeout"])).toThrow()
  expect(() => parse(["desktop", "--timeout", "soon"])).toThrow()
  expect(() => parse(["desktop", "--timeout", "0"])).toThrow()
})

test("the Docker lab parses packaged property maps", () => {
  expect(extractProperties("cli.pinned=true\ncli.version=7.10.0\nlinux-arm64=sha256:abc\n")).toEqual({
    "cli.pinned": "true",
    "cli.version": "7.10.0",
    "linux-arm64": "sha256:abc",
  })
})

test("first-run dialog matching catches JetBrains agreements but not the project window", () => {
  expect(firstRunWindow(["workspace – Settings", "IntelliJ IDEA User Agreement"])).toBe("IntelliJ IDEA User Agreement")
  expect(firstRunWindow(["Data Sharing"])).toBe("Data Sharing")
  expect(firstRunWindow(["workspace - Settings", "Search Everywhere"])).toBeUndefined()
})

test("the Docker image pins the tested IDE, Steroid and Bun inputs", () => {
  const dockerfile = readFileSync(join(import.meta.dir, "Dockerfile"), "utf8")
  expect(dockerfile).toContain("FROM oven/bun:1.4.4 AS bun")
  expect(dockerfile).toContain("IDEA_VERSION=2026.1")
  expect(dockerfile).toContain("IDEA_SHA_ARM64=c235f664c35c20422c3ab28c850b86ea4ab7a05d9df9c027581a3a8c98be401b")
  expect(dockerfile).toContain("IDEA_SHA_X64=f57d3dba9970c774cf377583629aea540418e677ec6365570e76dea9cb2f3f9b")
  expect(dockerfile).toContain("STEROID_SHA=e5d5b3330f8473fa015d8c18756e687d8ed7f72c6af42a8ccb1bc6706af63bd5")
  expect(dockerfile).toContain("mcp-steroid-0.102.0-r-c68d8f15d.zip")
})

test("the zsh selector batch matches the documented 11 cases", () => {
  const ids = Object.values(select(["SHELL", "BIN-04-", "CFG-16-", "RL-01-"])).flat()
  expect(ids).toHaveLength(11)
  expect(new Set(ids).size).toBe(11)
})
