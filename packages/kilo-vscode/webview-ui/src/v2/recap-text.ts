// What the transcript shows for a session recap: only a finished recap whose text is a complete sentence. The
// banner is read-only prose, so an unfinished generation or a text an earlier generator clipped is not shown at all.
import { KiloRecapRpc } from "@opencode/schema/kilocode/recap"

export function visibleRecap(state: KiloRecapRpc.State | null | undefined) {
  if (state?.status !== "ready") return undefined
  const text = state.text?.trim()
  if (!text || KiloRecapRpc.isClipped(text)) return undefined
  return state
}
