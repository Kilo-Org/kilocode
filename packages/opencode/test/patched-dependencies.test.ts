import { describe, expect, test } from "bun:test"
import path from "path"

// kilocode_change start
// Bun applies a patch only to the exact `name@version` named in
// `patchedDependencies`. Bumping the dependency without regenerating the patch
// does not fail `bun install`; the patch just stops applying and the runtime
// silently loses whatever the patch fixed. This pins the two together.
const root = path.resolve(import.meta.dir, "../../..")
const workspaces = ["packages/opencode", "packages/core"]
const patched = (await Bun.file(path.join(root, "package.json")).json()).patchedDependencies as Record<string, string>
const store = path.join(root, "node_modules", ".bun")

// Bun keeps every resolved copy under `node_modules/.bun/<name>@<version>+<hash>/`.
// The workspace `node_modules` only link direct dependencies, so transitive
// packages such as `gcp-metadata` are only visible here.
async function read(file: string) {
  const pkg: { version: string } = await Bun.file(file).json()
  return pkg.version
}

async function stored(name: string) {
  const found = new Set<string>()
  for (const file of new Bun.Glob(`*/node_modules/${name}/package.json`).scanSync({ cwd: store, absolute: true })) {
    found.add(await read(file))
  }
  return found
}

describe("patched dependencies", () => {
  for (const key of Object.keys(patched)) {
    const at = key.lastIndexOf("@")
    const name = key.slice(0, at)
    const version = key.slice(at + 1)

    test(`${key} matches the installed version`, async () => {
      expect(await Bun.file(path.join(root, patched[key])).exists()).toBe(true)
      // No install on this machine, so there is nothing to compare against.
      if (!(await Bun.file(path.join(root, "node_modules", ".bun", "node_modules")).exists())) return
      // A patch whose exact version is not installed anywhere is not applied, so the
      // entry (and its patch file) is stale.
      const installed = await stored(name)
      expect(
        [...installed],
        `${key} is not installed (found ${[...installed].join(", ") || "none"}); drop or regenerate the patch`,
      ).toContain(version)
      for (const workspace of workspaces) {
        const file = path.join(root, workspace, "node_modules", name, "package.json")
        if (!(await Bun.file(file).exists())) continue
        const direct = await read(file)
        // Kilo intentionally patches more than one version of some
        // dependencies (for example @ai-sdk/openai-compatible 2.0.41 for a nested consumer
        // and 2.0.48 for the direct dependency). A workspace that resolves another patched
        // version of the same name is still pinned, so only keep the guard when the
        // installed version has no patch entry of its own.
        if (direct !== version && `${name}@${direct}` in patched) continue
        expect(direct, `${workspace} resolves ${name}@${direct}; patch is for ${version}`).toBe(version)
      }
    })
  }
})
// kilocode_change end
