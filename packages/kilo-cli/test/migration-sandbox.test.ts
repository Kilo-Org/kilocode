import { afterEach, expect, test } from "bun:test"
import { chmod, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises"
import path from "node:path"
import { MigrationSandbox } from "../src/migration/sandbox"
import { cleanup, machine, sandboxPolicy, sha256 } from "./lib/v1-machine"

afterEach(cleanup)

const work = "/work/project"

/** A machine with v1's sandbox settings beside `root`: a preference for `work` and a policy per session in `sessions`. */
async function settings(root: string, sessions: readonly string[]) {
  const files: Record<string, string> = {
    [path.join(root, "kilo-sandbox-preference", `${sha256(work)}.json`)]: "false",
    ...Object.fromEntries(
      sessions.map((id, index) => [
        path.join(root, "kilo-sandbox-policy", sha256(id), `${sha256(work)}.json`),
        JSON.stringify({ ...sandboxPolicy, version: index }),
      ]),
    ),
  }
  for (const [file, text] of Object.entries(files)) {
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, text)
  }
  return files
}

/** Every file under `dir`, relative, with its text. */
async function tree(dir: string) {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true }).catch(() => [])
  const files = entries.filter((entry) => entry.isFile())
  return Object.fromEntries(
    await Promise.all(
      files.map(async (entry) => {
        const file = path.join(entry.parentPath, entry.name)
        return [path.relative(dir, file), await readFile(file, "utf8")] as const
      }),
    ),
  )
}

test("the preferences and the moved sessions' policies land in v2's sandbox folder as they are; the rest is named", async () => {
  const box = await machine()
  const v1 = await settings(path.dirname(box.paths.state), ["ses_moved", "ses_left"])
  expect(Object.keys(v1).every((file) => file.startsWith(box.root + path.sep))).toBe(true)
  expect(MigrationSandbox.v2Root(box.paths).startsWith(box.root + path.sep)).toBe(true)
  const before = await tree(path.dirname(box.paths.state))

  const result = await MigrationSandbox.convert(box.paths, ["ses_moved"])

  expect(result).toEqual({ count: 2, detail: "1 policies of sessions that weren't moved were left out." })
  // v2's sandbox plugin reads `policy/<sha256 of session id>/<sha256 of directory>.json` and `preference/<sha256 of
  // directory>.json` under `<state>/sandbox`, in v1's format.
  expect(await tree(MigrationSandbox.v2Root(box.paths))).toEqual({
    [path.join("preference", `${sha256(work)}.json`)]: "false",
    [path.join("policy", sha256("ses_moved"), `${sha256(work)}.json`)]: JSON.stringify({ ...sandboxPolicy, version: 0 }),
  })
  if (process.platform !== "win32") {
    const policy = path.join(MigrationSandbox.v2Root(box.paths), "policy", sha256("ses_moved"))
    expect((await stat(policy)).mode & 0o777).toBe(0o700)
    expect((await stat(path.join(policy, `${sha256(work)}.json`))).mode & 0o777).toBe(0o600)
  }
  // v1's files are left where they are, byte for byte.
  const after = await tree(path.dirname(box.paths.state))
  expect(Object.fromEntries(Object.entries(after).filter(([file]) => !file.startsWith(`kilo${path.sep}`)))).toEqual(
    before,
  )
})

test("running it again changes nothing and reports the same, and a setting v2 already has is kept", async () => {
  const box = await machine()
  await settings(path.dirname(box.paths.state), ["ses_moved", "ses_other"])
  // v2 already wrote its own policy for one of the sessions.
  const own = path.join(MigrationSandbox.v2Root(box.paths), "policy", sha256("ses_other"), `${sha256(work)}.json`)
  await mkdir(path.dirname(own), { recursive: true })
  await writeFile(own, JSON.stringify({ ...sandboxPolicy, mode: "allow", version: 9 }))

  const first = await MigrationSandbox.convert(box.paths, ["ses_moved", "ses_other"])
  const copied = await tree(MigrationSandbox.v2Root(box.paths))
  const second = await MigrationSandbox.convert(box.paths, ["ses_moved", "ses_other"])

  expect(first).toEqual({
    count: 2,
    detail: "1 settings Kilo v2 already had were kept.",
    kept: { count: 1, sessions: ["ses_other"] },
  })
  expect(second).toEqual(first)
  expect(await tree(MigrationSandbox.v2Root(box.paths))).toEqual(copied)
  expect(JSON.parse(await readFile(own, "utf8"))).toMatchObject({ mode: "allow", version: 9 })
})

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)("an unreadable preference stays intact", async () => {
  const box = await machine()
  await settings(path.dirname(box.paths.state), [])
  const own = path.join(MigrationSandbox.v2Root(box.paths), "preference", `${sha256(work)}.json`)
  await mkdir(path.dirname(own), { recursive: true })
  await writeFile(own, "true", { mode: 0 })
  try {
    await expect(MigrationSandbox.convert(box.paths, [])).rejects.toMatchObject({ code: "EACCES" })
  } finally {
    await chmod(own, 0o600)
  }
  expect(await readFile(own, "utf8")).toBe("true")
})

test("v1's fallback folder wins once it exists, and the folder v1 wasn't using is named, not copied", async () => {
  const box = await machine()
  await mkdir(path.join(box.paths.data, "state"))
  await settings(box.paths.data, ["ses_moved"])
  await writeFile(path.join(box.paths.data, "kilo-sandbox-preference", ".1234.tmp"), "true")
  // Older settings beside the XDG state folder, which v1 stopped reading when it moved to its fallback folder.
  await settings(path.dirname(box.paths.state), ["ses_moved"])
  expect(MigrationSandbox.v1Roots(box.paths)).toEqual({ active: box.paths.data, unused: path.dirname(box.paths.state) })

  const result = await MigrationSandbox.convert(box.paths, ["ses_moved"])

  expect(result).toEqual({
    count: 2,
    detail: `2 files in ${path.dirname(box.paths.state)}, which Kilo v1 wasn't using, were left out; 1 files that aren't sandbox settings were left out.`,
  })
  expect(Object.keys(await tree(MigrationSandbox.v2Root(box.paths))).sort()).toEqual(
    [
      path.join("policy", sha256("ses_moved"), `${sha256(work)}.json`),
      path.join("preference", `${sha256(work)}.json`),
    ].sort(),
  )
})

test("a machine without sandbox settings has nothing to convert", async () => {
  const box = await machine()
  expect(await MigrationSandbox.convert(box.paths, ["ses_moved"])).toBeUndefined()
  expect(await tree(MigrationSandbox.v2Root(box.paths))).toEqual({})
})
