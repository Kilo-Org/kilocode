// kilocode_change - new file
import { expect, test } from "bun:test"
import { Effect } from "effect"
import { tmpdir } from "../../../core/test/fixture/tmpdir"
import { AbsolutePath, Location, OpenCode, Session } from "../../src/effect"

test("Effect SDK create ignores producer-only ownership", async () => {
  await using directory = await tmpdir("opencode-sdk-ownership-")
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const opencode = yield* OpenCode.create({
          config: { directory: directory.path, project: false, content: "{}" },
          models: { fetch: false },
          fs: { filewatcher: false },
        })
        const input = {
          location: Location.Ref.make({ directory: AbsolutePath.make(directory.path) }),
          ownership: { type: "flow-run", sourceSessionID: Session.ID.create() },
        }
        const created = yield* opencode.sessions.create(input)
        expect(created.ownership).toBeUndefined()
        expect(created.metadata).toBeUndefined()
      }),
    ),
  )
})
