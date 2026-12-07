// The chat view lives in the Secondary Side Bar by default, so the Explorer stays usable next to it. It has no
// Activity Bar icon there: the editor title button and the status bar item open it wherever the user placed it, and
// two commands move it between the side bars without dragging.
import { commands, StatusBarAlignment, window, type ExtensionContext } from "vscode"

const CHAT = "kilo-code.v2.chat"
// VS Code registers a contributed view container as `workbench.view.extension.<id>`.
const SECONDARY = "workbench.view.extension.kilo-code-v2"
const PRIMARY = "workbench.view.extension.kilo-code-v2-sessions"
/** globalState key: the chat was shown once after install. */
const REVEALED = "kilo-code.v2.chatRevealed"

export function chatPlacement(input: { context: Pick<ExtensionContext, "globalState">; focus: () => Promise<void> }) {
  const item = window.createStatusBarItem("kilo-code.v2.chat", StatusBarAlignment.Right, 101)
  item.name = "Kilo Code (v2)"
  item.text = "$(kilo-v2-logo) Kilo Code"
  item.tooltip = "Kilo Code (v2)"
  item.command = "kilo-code.v2.openChat"
  item.show()
  // The Secondary Side Bar opens on VS Code's own Chat view. Show the Kilo chat once, without taking focus, so a new
  // install starts with it visible.
  if (!input.context.globalState.get(REVEALED)) {
    void input.context.globalState.update(REVEALED, true)
    void commands.executeCommand(`${CHAT}.focus`, { preserveFocus: true })
  }
  const move = (destinationId: string) =>
    commands.executeCommand("vscode.moveViews", { viewIds: [CHAT], destinationId })
  return [
    item,
    commands.registerCommand("kilo-code.v2.openChat", input.focus),
    commands.registerCommand("kilo-code.v2.moveChatToPrimarySideBar", async () => {
      await move(PRIMARY)
      // VS Code keeps the Secondary Side Bar open after its view left, empty or on another view.
      await commands.executeCommand("workbench.action.closeAuxiliaryBar")
    }),
    commands.registerCommand("kilo-code.v2.moveChatToSecondarySideBar", async () => {
      await move(SECONDARY)
      // A drag of the whole container keeps the view in it, so the container goes back as well.
      await commands.executeCommand(`${SECONDARY}.resetViewContainerLocation`)
    }),
  ]
}
