import type { ExtensionMessage, Part, ToolPart } from "../types/messages"

type SetTools = (sessionID: string, parts: ToolPart[], mode?: "replace") => void

export function createTranscriptPolicy(
  current: () => string | null | undefined,
  parent: (sessionID: string) => string | null | undefined,
) {
  const wanted = new Set<string>()
  return {
    add: (sessionID: string) => wanted.add(sessionID),
    remove: (sessionID: string) => wanted.delete(sessionID),
    allow: (sessionID?: string) =>
      sessionID != null && (wanted.has(sessionID) || sessionID === current() || !parent(sessionID)),
  }
}

/**
 * Applies compact child-tool updates for task cards. These messages bypass the
 * full transcript store, but must not repopulate a session that was released
 * or removed while the update was in flight.
 */
export function handleCompactToolsMessage(
  message: ExtensionMessage,
  dropped: (sessionID: string | undefined) => boolean,
  removed: ReadonlySet<string>,
  setTools: SetTools,
  patch: (sessionID: string | undefined, messageID: string, part: Part) => void,
  drop: (sessionID: string | undefined, partID: string) => void,
): void {
  if (
    message.type !== "sessionToolPartsLoaded" &&
    message.type !== "sessionToolPartUpdated" &&
    message.type !== "sessionToolPartRemoved"
  ) {
    return
  }
  if (dropped(message.sessionID) || removed.has(message.sessionID)) return
  if (message.type === "sessionToolPartsLoaded") {
    setTools(message.sessionID, message.parts, "replace")
    return
  }
  if (message.type === "sessionToolPartUpdated") {
    patch(message.sessionID, message.messageID, message.part)
    return
  }
  drop(message.sessionID, message.partID)
}
