import { Effect } from "effect"
import { applyEdits, modify, parse } from "jsonc-parser"
import { retryableReplacement, sessionSyncFiles } from "@opencode/util/kilocode/config/session-sync"
import { fail } from "./protocol"

const config = sessionSyncFiles(parse)

// Sync is a global background service: project configuration must not silently opt a user back in.
export const settings = (directory: string) => ({
  enabled: Effect.tryPromise({
    try: () => config.read(directory),
    catch: () => fail("settings_unavailable", "Cannot read the global session_sync setting; synchronization is paused"),
  }).pipe(Effect.map((result) => result.enabled)),
  set: (enabled: boolean) =>
    Effect.tryPromise({
      try: async (signal) => {
        await config.write(
          directory,
          (target) => {
            const text = applyEdits(
              target.text,
              modify(target.text, ["session_sync"], enabled, {
                formattingOptions: { tabSize: 2, insertSpaces: true },
              }),
            )
            return { file: target.file, text: text.endsWith("\n") ? text : `${text}\n` }
          },
          signal,
        )
      },
      catch: (error) =>
        fail("settings_unavailable", "Cannot update the global session_sync setting", retryableReplacement(error)),
    }),
})
