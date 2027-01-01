import { describe, expect, test } from "bun:test"
import { pinnedEditorContext, staticEnvLines } from "../../src/kilocode/editor-context"

const user = (editorContext?: { shell?: string; activeFile?: string }, created?: number) => ({
  info: { role: "user", editorContext, ...(created === undefined ? {} : { time: { created } }) },
})
const assistant = { info: { role: "assistant" } }

describe("pinnedEditorContext", () => {
  test("keeps the shell line when a peer request has no editor context", () => {
    const msgs = [user({ shell: "/bin/zsh" }), assistant, user()]
    const pinned = pinnedEditorContext(msgs, undefined)
    expect(pinned).toEqual({ shell: "/bin/zsh" })
    expect(staticEnvLines(pinned)).toEqual(["  Default shell: /bin/zsh"])
  })

  test("fills only the shell, keeping the current message's other context", () => {
    const msgs = [user({ shell: "/bin/fish" }), user({ activeFile: "src/app.ts" })]
    expect(pinnedEditorContext(msgs, { activeFile: "src/app.ts" })).toEqual({
      activeFile: "src/app.ts",
      shell: "/bin/fish",
    })
  })

  test("prefers the current shell and the most recent earlier shell", () => {
    const msgs = [user({ shell: "/bin/bash" }), user({ shell: "/bin/zsh" }), user()]
    expect(pinnedEditorContext(msgs, { shell: "/bin/fish" })).toEqual({ shell: "/bin/fish" })
    expect(pinnedEditorContext(msgs, undefined)).toEqual({ shell: "/bin/zsh" })
  })

  test("picks the chronologically latest shell when compaction reorders messages", () => {
    const msgs = [user({ shell: "/bin/zsh" }, 200), user({ shell: "/bin/bash" }, 100), user(undefined, 300)]
    expect(pinnedEditorContext(msgs, undefined)).toEqual({ shell: "/bin/zsh" })
  })

  test("returns the current context unchanged when no shell was ever reported", () => {
    expect(pinnedEditorContext([user(), assistant], undefined)).toBeUndefined()
    expect(pinnedEditorContext([user({ activeFile: "a.ts" })], { activeFile: "a.ts" })).toEqual({
      activeFile: "a.ts",
    })
  })
})
