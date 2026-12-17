import { describe, expect, it } from "bun:test"
import * as path from "path"
import { resolveInside } from "../../src/diff/shared/path"

describe("resolveInside", () => {
  const root = path.parse(process.cwd()).root

  it("resolves files inside a normal directory", () => {
    const dir = path.join(root, "foo")
    expect(resolveInside(dir, "bar/baz.txt")).toBe(path.join(dir, "bar", "baz.txt"))
  })

  it("resolves files under the filesystem root", () => {
    expect(resolveInside(root, path.join("etc", "hosts"))).toBe(path.join(root, "etc", "hosts"))
  })

  it("resolves the directory itself", () => {
    const dir = path.join(root, "foo")
    expect(resolveInside(dir, ".")).toBe(dir)
    expect(resolveInside(root, ".")).toBe(root)
  })

  it("rejects traversal out of a normal directory", () => {
    const dir = path.join(root, "foo")
    expect(resolveInside(dir, path.join("..", "etc", "passwd"))).toBeUndefined()
    expect(resolveInside(dir, "bar/../../etc/passwd")).toBeUndefined()
  })

  it("rejects sibling directories sharing a name prefix", () => {
    const dir = path.join(root, "foo")
    expect(resolveInside(dir, path.join("..", "foo-bar", "x.txt"))).toBeUndefined()
  })

  it("rejects absolute file paths", () => {
    expect(resolveInside(path.join(root, "foo"), path.join(root, "etc", "hosts"))).toBeUndefined()
    expect(resolveInside(root, path.join(root, "etc", "hosts"))).toBeUndefined()
  })
})
