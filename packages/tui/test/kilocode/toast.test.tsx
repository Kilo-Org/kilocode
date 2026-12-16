/** @jsxImportSource @opentui/solid */
import { expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { ToastProvider, useToast, type ToastContext } from "../../src/ui/toast"

test("a plugin notification waits for an actionable alert and cannot run its action", async () => {
  const previous = process.env.OPENCODE_TUI_PRESERVE_ACTIONS
  process.env.OPENCODE_TUI_PRESERVE_ACTIONS = "1"
  let toast: ToastContext
  function Capture() {
    toast = useToast()
    return null
  }
  try {
    const app = await testRender(
      () => (
        <ToastProvider>
          <Capture />
        </ToastProvider>
      ),
      { width: 100, height: 30 },
    )
    try {
      let opened = 0
      toast!.show({
        variant: "error",
        title: "MCP server failed: broken",
        message: "Run /mcps to view details.",
        action: { label: "Open MCP servers", run: () => opened++ },
      })
      toast!.show({ variant: "info", message: "QA plugin loaded" })
      expect(toast!.currentToast?.title).toBe("MCP server failed: broken")
      expect(toast!.pending).toBe(1)
      toast!.activate()
      expect(opened).toBe(1)
      expect(toast!.currentToast?.message).toBe("QA plugin loaded")
      expect(toast!.currentToast?.title).toBeUndefined()
      expect(toast!.currentToast?.action).toBeUndefined()
      toast!.activate()
      expect(opened).toBe(1)
    } finally {
      app.renderer.destroy()
    }
  } finally {
    if (previous === undefined) delete process.env.OPENCODE_TUI_PRESERVE_ACTIONS
    else process.env.OPENCODE_TUI_PRESERVE_ACTIONS = previous
  }
})
