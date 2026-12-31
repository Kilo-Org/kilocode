import { afterEach, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { Migration } from "../src/migration"
import { MigrationItems } from "../src/migration/items"
import { cleanup, itemIDs, machine, v1Conversations, v1Profile, v1Store } from "./lib/v1-machine"

afterEach(cleanup)

const shared = { KILO_DISABLE_CHANNEL_DB: "1" }

test("inspect lists every Kilo-specific item of a v1 machine, with how the move handles it", async () => {
  const profile = await v1Profile()
  const inventory = await Migration.make(profile.paths, shared).inspect({})
  expect(inventory.items.map((item) => item.id)).toEqual([...itemIDs])
  const byID = new Map(inventory.items.map((item) => [item.id, item]))
  // Each catalog item reports the handling of the catalog, and none is optional.
  for (const definition of MigrationItems.catalog)
    expect(byID.get(definition.id)).toMatchObject({ handling: definition.handling, optional: false })
  expect(byID.get("sessions")).toMatchObject({ handling: "convert", count: 6 })
  // Rows of the store's Kilo-only tables: one board (its messages add bytes), one intent, four billing rows.
  expect(byID.get("boards")).toMatchObject({ count: 1 })
  expect(byID.get("boards")!.bytes).toBeGreaterThan(byID.get("continuation-intents")!.bytes!)
  expect(byID.get("continuation-intents")).toMatchObject({ count: 1 })
  expect(byID.get("session-billing")).toMatchObject({ handling: "convert", count: 4 })
  // Four session-visibility files and two session-ingest-owner files.
  expect(byID.get("session-organizations")).toMatchObject({ handling: "convert", count: 6 })
  // Project items count the projects that have them; worktrees are counted, never walked.
  expect(byID.get("agent-manager")).toMatchObject({ count: 1 })
  expect(byID.get("worktrees")).toMatchObject({ count: 1, bytes: 0 })
  // The project .kilocodeignore and the parts of .kilocode v2 uses are carried; the rest of .kilocode is dropped.
  expect(byID.get("legacy-project-used")).toMatchObject({ handling: "carry", count: 1 })
  expect(byID.get("legacy-project")).toMatchObject({ handling: "drop", count: 1 })
  // ~/.kilo/bin is where v1's installer puts the CLI, not config: only the rule and ~/.kilocodemodes count. The global
  // .kilocodeignore is its own dropped item, so the report names it.
  expect(byID.get("legacy-home")).toMatchObject({ count: 2 })
  expect(byID.get("global-kilocodeignore")).toMatchObject({ handling: "drop", count: 1 })
  expect(byID.get("prompt-history")).toMatchObject({ handling: "convert", count: 1 })
  expect(byID.get("tui-config")).toMatchObject({ handling: "convert", count: 2 })
})

test("a machine with only a v1 store finds sessions and nothing else", async () => {
  const { paths, store } = await machine()
  await v1Store(store)
  const inventory = await Migration.make(paths, shared).inspect({})
  expect(inventory.items.map((item) => item.id)).toEqual(["sessions"])
})

test("account discovery uses only the simulated machine's home", async () => {
  const first = await machine()
  const second = await machine()
  await v1Store(first.store)
  await v1Store(second.store)
  const account = MigrationItems.accountStore(first.home, shared)
  await mkdir(account, { recursive: true })
  await writeFile(path.join(account, "production.keyring.sqlite"), "sample")
  const inventory = await Migration.make(first.paths, shared).inspect({})
  expect(inventory.items.find((item) => item.id === "kilo-account")).toMatchObject({ count: 1, bytes: 6 })
  const other = await Migration.make(second.paths, shared).inspect({})
  expect(other.items.map((item) => item.id)).toEqual(["sessions"])
})

test("the prompt history in v1's fallback state folder is found too", async () => {
  const { paths, store } = await machine()
  await v1Store(store)
  const fallback = MigrationItems.legacyState(paths.data)
  await mkdir(fallback, { recursive: true })
  await writeFile(path.join(fallback, "prompt-history.jsonl"), JSON.stringify({ input: "hi", parts: [] }) + "\n")
  const inventory = await Migration.make(paths, shared).inspect({})
  expect(inventory.items.find((item) => item.id === "prompt-history")).toMatchObject({ handling: "convert", count: 1 })
})

test("a project's .kilocode splits into the parts v2 uses, carried, and the rest, dropped", async () => {
  const { paths, store, root } = await machine()
  const work = path.join(root, "work")
  await v1Conversations(store, work)
  const write = (name: string, text: string) =>
    mkdir(path.dirname(path.join(work, name)), { recursive: true }).then(() => writeFile(path.join(work, name), text))
  // Only the parts v2 uses: the Agent Manager files, with a worktree's own metadata, and the project id.
  await write(".kilocode/agent-manager.json", "{}")
  await write(".kilocode/worktrees/feature/.kilocode/metadata.json", "{}")
  await write(".kilocode/setup-script.ps1", "")
  await write(".kilocode/config.json", JSON.stringify({ project: { id: "sample" } }))
  const used = await Migration.make(paths, shared).inspect({})
  expect(used.items.find((item) => item.id === "legacy-project-used")).toMatchObject({ count: 1, handling: "carry" })
  expect(used.items.find((item) => item.id === "legacy-project")).toBeUndefined()
  // v1 config v2 doesn't read, and the run script, which v2's Agent Manager doesn't move, are dropped.
  await write(".kilocode/kilo.json", "{}")
  await write(".kilocode/run-script", "")
  await write(".kilocodemodes", "customModes: []")
  const both = await Migration.make(paths, shared).inspect({})
  expect(both.items.find((item) => item.id === "legacy-project")).toMatchObject({ count: 1, handling: "drop" })
  expect(both.items.find((item) => item.id === "legacy-project-used")).toMatchObject({ count: 1 })
})

test("only a project .kilocodeignore is carried, and only the home folder's global one is dropped", async () => {
  const { paths, store, root, home } = await machine()
  const work = path.join(root, "work")
  await v1Conversations(store, work)
  await writeFile(path.join(work, ".kilocodeignore"), "secrets/\n")
  await mkdir(path.join(home, ".kilocode"), { recursive: true })
  await writeFile(path.join(home, ".kilocode", ".kilocodeignore"), "*.pem\n")
  const inventory = await Migration.make({ ...paths, home }, shared).inspect({})
  expect(inventory.items.filter((item) => item.id !== "sessions").map((item) => [item.id, item.handling])).toEqual([
    ["global-kilocodeignore", "drop"],
    ["legacy-project-used", "carry"],
  ])
})

test("inspecting a whole v1 machine changes and creates no file", async () => {
  const profile = await v1Profile()
  const before = await tree(profile.root)
  await Migration.make({ ...profile.paths, home: profile.home }, shared).inspect({})
  await Migration.make({ ...profile.paths, home: profile.home }, shared).inspect({ since: new Date(0).toISOString() })
  const after = await tree(profile.root)
  expect(after).toEqual(before)
})

/** Every file under `root` with its SHA-256, except SQLite's `-shm` index, which any reader may rebuild (Decision, 2026-12-12). */
async function tree(root: string) {
  const entries = await readdir(root, { recursive: true, withFileTypes: true })
  const files = entries
    .filter((entry) => entry.isFile() && !entry.name.endsWith("-shm"))
    .map((entry) => path.join(entry.parentPath, entry.name))
    .sort()
  return Object.fromEntries(
    await Promise.all(
      files.map(async (file) => [
        path.relative(root, file),
        createHash("sha256")
          .update(await readFile(file))
          .digest("hex"),
      ]),
    ),
  )
}
