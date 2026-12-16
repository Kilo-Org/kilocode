import { define } from "@opencode/plugin/effect/plugin"
import { Global } from "@opencode/util/global"
import { Effect, type Scope } from "effect"
import path from "node:path"

export const KiloHomeMemory = define<Global.Service | Scope.Scope>({
  id: "kilocode.home-memory",
  effect: Effect.fn(function* (ctx) {
    const global = yield* Global.Service
    // The reference already prints its root. Use relative paths for its children, before user config applies.
    yield* ctx.reference.transform((editor) => {
      const source = editor.get("files")
      if (source?.type !== "local" || source.path !== path.join(global.data, "files")) return
      const workspace = {
        ...source,
        description: `Persistent across sessions, not auto-loaded. Check before asking again or repeating work.
Keep preferences, decisions and corrections in memory/, project notes in memory/projects/<name>/, shared rules in the project's AGENTS.md.
Use docs/ for user documents and scripts/ for reusable scripts. Maintain small, searchable files here, not scratch work.
Write recurring workflows in ${path.join(global.config, "skills", "<name>", "SKILL.md")} for automatic skill discovery.`,
      }
      editor.add("files", workspace)
    })
  }),
})
