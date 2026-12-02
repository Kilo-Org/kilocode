import { createHash } from "node:crypto"
import { Effect } from "effect"
import type { SessionV1 } from "@opencode-ai/core/v1/session"
import type { SessionID } from "@/session/schema"
import type { Snapshot } from "@/snapshot"
import type { Storage } from "@/storage/storage"

const subjectHash = /^[0-9a-f]{64}$/
type Stored = { files: Snapshot.FileDiff[]; producer?: string }

export function personalDiffProducer(subject: string): string {
  return createHash("sha256").update("kilo-session-diff:").update(subject).digest("hex")
}

export function readStoredSessionDiff(storage: Storage.Interface, id: SessionID | string): Effect.Effect<Stored> {
  return storage.read<Snapshot.FileDiff[] | Stored>(["session_diff", String(id)]).pipe(
    Effect.map((value) => {
      if (Array.isArray(value)) return { files: value }
      if (!Array.isArray(value?.files)) return { files: [] }
      return typeof value.producer === "string" && subjectHash.test(value.producer) ? value : { files: value.files }
    }),
    Effect.orElseSucceed(() => ({ files: [] })),
  )
}

export function cumulativeDiffProducer(
  sessionID: SessionID,
  messages: readonly { parts: readonly SessionV1.Part[] }[],
) {
  let producer: string | undefined
  let end: string | undefined
  let start: string | undefined
  for (const message of messages) {
    for (const part of message.parts) {
      if (part.type === "step-start") {
        if (!part.snapshot || start !== undefined || (end !== undefined && part.snapshot !== end)) return undefined
        start = part.snapshot
      }
      if (part.type !== "step-finish") continue
      if (!part.snapshot) return undefined
      const binding = part.diffProducer
      if (start === undefined || binding?.from !== start || binding.sessionID !== sessionID) return undefined
      if (!subjectHash.test(binding.subject) || (producer && producer !== binding.subject)) return undefined
      producer = binding.subject
      end = part.snapshot
      start = undefined
    }
  }
  return start === undefined ? producer : undefined
}
