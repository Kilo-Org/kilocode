// A conversion for the kill test (../migration-engine.test.ts): runs the engine on the store named by its arguments,
// prints each progress as a JSON line, and after its first batch of sessions waits forever, so the test can kill it
// with the store open and some sessions converted.
import { MigrationConvert } from "../../src/migration/convert"

const [data, store] = process.argv.slice(2)
if (!data || !store) throw new Error("usage: migration-run.ts <data> <store>")
await MigrationConvert.run({
  data,
  store,
  sessions: { kind: "all" },
  batch: 2,
  onProgress: async (progress) => {
    process.stdout.write(`${JSON.stringify(progress)}\n`)
    if (progress.phase === "sessions") await new Promise(() => {})
  },
})
