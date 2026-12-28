// kilocode_change - new file
/**
 * Per-message thumbs up/down feedback for the TUI.
 *
 * Wired via the `messages_feedback_up` / `messages_feedback_down` keybinds
 * in the Session route. Kept out of `routes/session/index.tsx` so the
 * upstream-shared session route stays free of Kilo telemetry plumbing.
 */
import { Telemetry } from "@kilocode/kilo-telemetry"
import type { AssistantMessage, KiloClient, Message } from "@kilocode/sdk/v2"
import type { DialogContext } from "@tui/ui/dialog"
import type { ToastContext } from "@tui/ui/toast"

interface SessionRevert {
  revert?: { messageID: string }
  directory: string
  workspaceID?: string
}

interface Context {
  toast: ToastContext
  session: () => SessionRevert | undefined
  messages: () => Message[]
  client: KiloClient
}

export async function submitFeedback(rating: "up" | "down", dialog: DialogContext, ctx: Context) {
  if (!Telemetry.isEnabled()) {
    ctx.toast.show({ message: "Feedback disabled: telemetry is off", variant: "info" })
    dialog.clear()
    return
  }
  const session = ctx.session()
  const revertID = session?.revert?.messageID
  const lastAssistant = ctx
    .messages()
    .findLast((msg): msg is AssistantMessage => msg.role === "assistant" && (!revertID || msg.id < revertID))
  if (!session || !lastAssistant) {
    ctx.toast.show({ message: "No assistant messages found", variant: "error" })
    dialog.clear()
    return
  }
  dialog.clear()
  const result = await ctx.client.telemetry
    .capture({
      directory: session.directory,
      workspace: session.workspaceID,
      event: "Feedback Submitted",
      target: { sessionID: lastAssistant.sessionID, messageID: lastAssistant.id },
      properties: { rating },
    })
    .catch(() => undefined)
  if (result?.data !== true) {
    ctx.toast.show({ message: "Feedback is unavailable for this session", variant: "info" })
    return
  }
  ctx.toast.show({
    message: rating === "up" ? "Thanks for the feedback!" : "Thanks — we'll use this to improve.",
    variant: "success",
  })
}
