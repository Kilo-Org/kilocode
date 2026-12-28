import { expect, test } from "bun:test"
import { readdir } from "node:fs/promises"
import { join } from "node:path"

const dir = join(import.meta.dir, "../../webview-ui/src/i18n")

test("every locale labels approval with the account and cancel with cancel", async () => {
  for (const file of await readdir(dir)) {
    if (!file.endsWith(".ts") || file === "en.ts" || file === "cloud-provider.ts") continue
    const { dict } = await import(join(dir, file))
    const approve = dict["profile.reconnect.confirm.account"]
    const cancel = dict["profile.reconnect.cancel"]
    expect(approve, file).toContain("{account}")
    expect(cancel, file).not.toContain("{account}")
    expect(approve, file).not.toBe(cancel)
    expect(dict["deviceAuth.title.reconnect"], file).not.toBe(cancel)
  }
})
