import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Effect } from "effect"
import { readWorktreeBase, worktreeBase } from "../src/review/worktree"

const roots: string[] = []
afterEach(() => Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true }))))

/** A linked worktree: a `.git` file pointing at an administrative directory outside the checkout. */
async function linked() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "kilo-review-worktree-"))
  roots.push(root)
  const checkout = path.join(root, "checkout")
  const admin = path.join(root, "repo", ".git", "worktrees", "checkout")
  await fs.mkdir(checkout, { recursive: true })
  await fs.mkdir(admin, { recursive: true })
  await fs.writeFile(path.join(checkout, ".git"), `gitdir: ${admin}\n`)
  return { root, checkout, admin: path.join(admin, "kilo-agent-manager-metadata.json") }
}

const read = (checkout: string) => Effect.runPromise(readWorktreeBase(checkout))
const json = (value: unknown) => JSON.stringify(value)

describe("worktreeBase", () => {
  test("joins the remote and parent branch without doubling or splitting it", () => {
    expect(worktreeBase({ parentBranch: "main", remote: "origin" })).toEqual({ ref: "origin/main" })
    expect(worktreeBase({ parentBranch: "origin/main", remote: "origin" })).toEqual({ ref: "origin/main" })
    expect(worktreeBase({ parentBranch: "release/1.0", remote: "origin" })).toEqual({ ref: "origin/release/1.0" })
    expect(worktreeBase({ parentBranch: "release/1.0" })).toEqual({ ref: "release/1.0" })
    expect(worktreeBase({ parentBranch: " main ", remote: " origin " })).toEqual({ ref: "origin/main" })
  })

  test("rejects option-like refs", () => {
    expect(worktreeBase({ parentBranch: "--upload-pack=x" })).toHaveProperty("reason")
    expect(worktreeBase({ parentBranch: "main", remote: "-x" })).toHaveProperty("reason")
  })
})

describe("readWorktreeBase", () => {
  test("reads the administrative metadata of a linked worktree outside the checkout", async () => {
    const tree = await linked()
    await fs.writeFile(tree.admin, json({ sessionId: "s", parentBranch: "main", remote: "origin" }))
    expect(await read(tree.checkout)).toEqual({ ref: "origin/main" })
  })

  test("prefers administrative metadata over .kilo over .kilocode", async () => {
    const tree = await linked()
    for (const directory of [".kilo", ".kilocode"]) await fs.mkdir(path.join(tree.checkout, directory))
    await fs.writeFile(path.join(tree.checkout, ".kilocode", "metadata.json"), json({ parentBranch: "c" }))
    expect(await read(tree.checkout)).toEqual({ ref: "c" })
    await fs.writeFile(path.join(tree.checkout, ".kilo", "metadata.json"), json({ parentBranch: "b" }))
    expect(await read(tree.checkout)).toEqual({ ref: "b" })
    await fs.writeFile(tree.admin, json({ parentBranch: "a" }))
    expect(await read(tree.checkout)).toEqual({ ref: "a" })
  })

  test("skips missing, malformed and invalid-shape candidates", async () => {
    const tree = await linked()
    await fs.writeFile(tree.admin, "{not json")
    await fs.mkdir(path.join(tree.checkout, ".kilo"))
    await fs.writeFile(path.join(tree.checkout, ".kilo", "metadata.json"), json({ parentBranch: "  ", remote: "o" }))
    await fs.mkdir(path.join(tree.checkout, ".kilocode"))
    await fs.writeFile(path.join(tree.checkout, ".kilocode", "metadata.json"), json({ parentBranch: "dev" }))
    expect(await read(tree.checkout)).toEqual({ ref: "dev" })
  })

  test("does not follow a symlinked candidate or legacy directory", async () => {
    const tree = await linked()
    const elsewhere = path.join(tree.root, "elsewhere")
    await fs.mkdir(elsewhere)
    await fs.writeFile(path.join(elsewhere, "metadata.json"), json({ parentBranch: "evil" }))
    await fs.symlink(elsewhere, path.join(tree.checkout, ".kilo"))
    await fs.symlink(path.join(elsewhere, "metadata.json"), tree.admin)
    expect(await read(tree.checkout)).toHaveProperty("reason")
  })

  test("the first valid candidate is authoritative even when its ref is option-like", async () => {
    const tree = await linked()
    await fs.writeFile(tree.admin, json({ parentBranch: "-x" }))
    await fs.mkdir(path.join(tree.checkout, ".kilo"))
    await fs.writeFile(path.join(tree.checkout, ".kilo", "metadata.json"), json({ parentBranch: "main" }))
    expect(await read(tree.checkout)).toHaveProperty("reason", expect.stringContaining("option-like"))
  })

  test("requires metadata, with no silent fallback", async () => {
    const tree = await linked()
    expect(await read(tree.checkout)).toEqual({
      reason: "Valid Agent Manager worktree metadata is required for a worktree review.",
    })
  })
})
