import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import fs from "fs/promises"
import path from "path"
import { KiloMoved } from "../../../src/kilocode/cli/moved"
import { cliIt } from "../../lib/cli-process"
import { tmpdir } from "../../fixture/fixture"

describe("KiloMoved", () => {
  test("marker lives in the kilo folder of the XDG data home", () => {
    expect(KiloMoved.marker("/x/share")).toBe(path.join("/x/share", "kilo", "v2-install.json"))
    expect(KiloMoved.marker("/x/share\n")).toBe(path.join("/x/share", "kilo", "v2-install.json"))
    expect(KiloMoved.marker("")).toBeUndefined()
  })

  test("detects the marker only when the file exists", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "kilo", KiloMoved.FILE)
    expect(KiloMoved.detect(file)).toBeUndefined()
    await fs.mkdir(path.dirname(file), { recursive: true })
    await Bun.write(file, "not json")
    expect(KiloMoved.detect(file)).toBe(file)
    await Bun.write(file, "")
    expect(KiloMoved.detect(file)).toBe(file)
  })

  test("names the backup folder only when the backup passed", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, KiloMoved.FILE)
    const record = (backup: unknown) => JSON.stringify({ migration: { state: "done", backup } })
    const cases: Array<[string, string | undefined]> = [
      [record({ path: "/b/kilo-legacy-v1", state: "passed" }), "/b/kilo-legacy-v1"],
      [record({ path: "/b/kilo-legacy-v1", state: "skipped", declined: true }), undefined],
      [record({ path: "/b/kilo-legacy-v1", state: "failed" }), undefined],
      [record({ path: "/b/kilo-legacy-v1", state: "pending" }), undefined],
      [record({ path: "/b/kilo-legacy-v1", state: "running" }), undefined],
      [record({ path: "/b/kilo-legacy-v1" }), undefined],
      [record({ path: "", state: "passed" }), undefined],
      [record({ path: 3, state: "passed" }), undefined],
      [JSON.stringify({ migration: { backup: null } }), undefined],
      [JSON.stringify({ migration: {} }), undefined],
      [JSON.stringify({}), undefined],
      [JSON.stringify([1]), undefined],
      ["null", undefined],
      ["{", undefined],
      ["", undefined],
    ]
    for (const [body, expected] of cases) {
      await Bun.write(file, body)
      expect(KiloMoved.backup(file)).toBe(expected)
    }
    expect(KiloMoved.backup(path.join(dir.path, "missing.json"))).toBeUndefined()
    expect(KiloMoved.backup(dir.path)).toBeUndefined()
  })

  test("message names the restore page, and the backup folder when known", () => {
    expect(KiloMoved.text()).toBe(
      "You've moved to v2, please update\n" +
        "To go back to Kilo v1, follow the restore steps: https://kilo.ai/docs/getting-started/restore-v1\n",
    )
    expect(KiloMoved.text("/b/kilo-legacy-v1")).toContain("Your Kilo v1 backup folder: /b/kilo-legacy-v1\n")
  })
})

const mark = (home: string, body = "{}") => {
  const file = path.join(home, ".local/share", "kilo", KiloMoved.FILE)
  return fs.mkdir(path.dirname(file), { recursive: true }).then(() => Bun.write(file, body))
}

cliIt.live(
  "serve exits with the moved code before opening kilo.db",
  ({ home, opencode }) =>
    Effect.gen(function* () {
      yield* Effect.promise(() =>
        mark(
          home,
          JSON.stringify({ migration: { state: "done", backup: { path: "/b/kilo-legacy-v1", state: "passed" } } }),
        ),
      )
      const result = yield* opencode.spawn(["serve", "--port", "0"])
      opencode.expectExit(result, KiloMoved.CODE, "serve")
      expect(result.stderr).toContain(KiloMoved.MESSAGE)
      expect(result.stderr).toContain(KiloMoved.RESTORE)
      expect(result.stderr).toContain("Your Kilo v1 backup folder: /b/kilo-legacy-v1")
      expect(result.stdout).not.toContain("listening on")
      const db = yield* Effect.promise(() => fs.readdir(path.join(home, ".local/share", "kilo")))
      expect(db.filter((name) => name.endsWith(".db"))).toEqual([])
    }),
  60_000,
)

cliIt.live(
  "account exits with the moved code, and a skipped backup isn't named",
  ({ home, opencode }) =>
    Effect.gen(function* () {
      yield* Effect.promise(() =>
        mark(home, JSON.stringify({ migration: { backup: { path: "/b/kilo-legacy-v1", state: "skipped" } } })),
      )
      const result = yield* opencode.spawn(["account", "status"])
      opencode.expectExit(result, KiloMoved.CODE, "account")
      expect(result.stderr).toContain(KiloMoved.MESSAGE)
      expect(result.stderr).not.toContain("backup folder")
    }),
  60_000,
)

cliIt.live(
  "--version still works, other commands stop, and KILO_V1_LEGACY=1 no longer skips the check",
  ({ home, opencode }) =>
    Effect.gen(function* () {
      opencode.expectExit(yield* opencode.spawn(["debug", "paths"]), 0, "before")
      yield* Effect.promise(() => mark(home))
      opencode.expectExit(yield* opencode.spawn(["--version"]), 0, "version")
      const help = yield* opencode.spawn(["help"])
      opencode.expectExit(help, 0, "help")
      expect(help.stdout).toContain("Commands:")
      opencode.expectExit(yield* opencode.spawn(["account", "--help"]), 0, "account help")
      const files = yield* Effect.promise(() => fs.readdir(path.join(home, ".local/share", "kilo")))
      expect(files.filter((name) => name.endsWith(".db"))).toEqual([])
      opencode.expectExit(yield* opencode.spawn(["debug", "paths"]), KiloMoved.CODE, "blocked")
      const legacy = yield* opencode.spawn(["debug", "paths"], { env: { KILO_V1_LEGACY: "1" } })
      opencode.expectExit(legacy, KiloMoved.CODE, "legacy")
      expect(legacy.stderr).toContain(KiloMoved.MESSAGE)
    }),
  60_000,
)
