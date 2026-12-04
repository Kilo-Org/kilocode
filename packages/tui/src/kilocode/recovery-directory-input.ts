import path from "node:path"
import { createSignal } from "solid-js"
import type { DialogWorkspaces } from "../component/dialog-workspaces"

export function recoveryDirectoryInput(title: string): Parameters<typeof DialogWorkspaces>[0]["selectProps"] {
  if (process.env.OPENCODE_APP_DIR_NAME !== "kilo2") return
  const [query, setQuery] = createSignal("")

  return (options, removing) => {
    const directory = query().trim()
    const absolute = path.isAbsolute(directory)
    return {
      title,
      titleView: null,
      placeholder: path.sep + "…",
      ref: () => setQuery(""),
      renderFilter: true,
      onFilter: setQuery,
      emptyView: false,
      locked: removing,
      // An absolute path must not fuzzy-match (and move the session to) a different worktree.
      skipFilter: absolute,
      options: absolute ? [{ title: directory, value: { type: "directory", directory, subdirectory: false } }] : options,
    }
  }
}
