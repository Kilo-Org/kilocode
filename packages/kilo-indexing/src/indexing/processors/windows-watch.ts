import { watch } from "node:fs"
import path from "node:path"
import type { FileWatchSubscribe } from "./file-watcher"

// Parcel's Windows backend can free a subscription while ReadDirectoryChangesW is still completing
// (parcel-bundler/watcher#262). Use a single recursive OS watch; FileWatcher filters the reported paths.
export const windowsSubscribe: FileWatchSubscribe = async (directory, onEvents, _ignore, onError) => {
  const watcher = watch(directory, { recursive: true }, (event, name) => {
    if (!name) return onError(new Error("File watcher reported a change without a path."))
    // fs.watch reports both sides of a rename as "rename". The batch resolves the final state on disk.
    onEvents([{ path: path.join(directory, name), type: event === "rename" ? "create" : "update" }])
  })
  watcher.on("error", onError)
  const closed = new Promise<void>((resolve) => watcher.once("close", resolve))
  return {
    unsubscribe() {
      watcher.close()
      return closed
    },
  }
}
