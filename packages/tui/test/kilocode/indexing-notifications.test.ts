import { describe, expect, test } from "bun:test"
import type { Plugin } from "@opencode/plugin/tui"
import type { KiloIndexingRpc } from "@opencode/schema/kilocode/indexing"
import { watchIndexingWarnings } from "../../src/kilocode/indexing-notifications"

const ROOT_MESSAGE =
  "Automatic indexing is disabled in home and filesystem root directories. Open a project folder to enable indexing. File tools remain available."

function harness(input: {
  directory: string
  status: KiloIndexingRpc.Status
  warnings?: KiloIndexingRpc.Warning[]
}) {
  const toasts: Array<{ title?: string; message: string; variant: string }> = []
  const listeners = {
    status: new Set<(event: { location: { directory: string }; data: { status: KiloIndexingRpc.Status } }) => void>(),
    warning: new Set<(event: { location: { directory: string }; data: KiloIndexingRpc.Warning }) => void>(),
  }
  const rpc = {
    status: async () => input.status,
    warnings: async () => input.warnings ?? [],
    events: {
      on: (name: "status" | "warning", handler: never) => {
        listeners[name].add(handler)
        return () => listeners[name].delete(handler)
      },
    },
  }
  const context = {
    location: { directory: input.directory },
    data: { location: { default: () => ({ directory: input.directory }) } },
    client: { rpc: () => rpc },
    ui: {
      toast: {
        show: (toast: { title?: string; message: string; variant: string }) => {
          toasts.push(toast)
        },
      },
    },
  } as unknown as Plugin.Context
  const stop = watchIndexingWarnings(context)
  return { toasts, listeners, stop }
}

describe("watchIndexingWarnings", () => {
  test("shows a deduplicated warning toast when opened in home or filesystem root", async () => {
    const { toasts, listeners, stop } = harness({
      directory: "/",
      status: { state: "Disabled", message: ROOT_MESSAGE, processedFiles: 0, totalFiles: 0, percent: 0 },
    })
    await Promise.resolve()
    await Promise.resolve()

    expect(toasts).toEqual([
      {
        title: "Automatic Indexing Disabled",
        message: ROOT_MESSAGE,
        variant: "warning",
        duration: 10000,
      } as never,
    ])

    // Duplicate status events for the same location do not re-toast.
    for (const listener of listeners.status) {
      listener({
        location: { directory: "/" },
        data: { status: { state: "Disabled", message: ROOT_MESSAGE, processedFiles: 0, totalFiles: 0, percent: 0 } },
      })
    }
    expect(toasts).toHaveLength(1)
    stop()
  })

  test("does not toast for ordinary disabled indexing status", async () => {
    const { toasts, stop } = harness({
      directory: "/repo",
      status: {
        state: "Disabled",
        message: "Codebase indexing is disabled.",
        processedFiles: 0,
        totalFiles: 0,
        percent: 0,
      },
    })
    await Promise.resolve()
    await Promise.resolve()

    expect(toasts).toEqual([])
    stop()
  })
})
