import { describe, expect, it } from "bun:test"
import { createRoot } from "solid-js"
import { createWorktreeLaunchPreference } from "../webview-ui/agent-manager/worktree-launch"
import { setWorktreeLaunch } from "../src/agent-manager/worktree-launch"
import type { SetWorktreeLaunchMessage, WorktreeLaunch } from "../src/shared/worktree-launch"
import type { AgentManagerOutMessage } from "../src/agent-manager/types"

describe("worktree launch toggle persistence", () => {
  it("persists both toggle states and ignores stale state pushes while a toggle is in flight", () => {
    createRoot((dispose) => {
      let state: Record<string, unknown> = { unrelated: true }
      const posted: SetWorktreeLaunchMessage[] = []
      const pref = createWorktreeLaunchPreference({
        getState: <T>() => state as T,
        setState: <T>(next: T) => {
          state = next as unknown as Record<string, unknown>
        },
        postMessage: (msg) => posted.push(msg),
      })

      pref.hydrate("terminal")
      expect(pref.value()).toBe("terminal")
      expect(state).toEqual({ unrelated: true, worktreeLaunch: "terminal" })

      // User deselects Terminal (selects Agent session).
      pref.set("agent")
      expect(pref.value()).toBe("agent")
      expect(state.worktreeLaunch).toBe("agent")
      expect(posted).toEqual([{ type: "agentManager.setWorktreeLaunch", launch: "agent", seq: 1 }])

      // A stale state push from before the host processed the toggle must not flip it back to Terminal.
      pref.hydrate("terminal")
      expect(pref.value()).toBe("agent")
      expect(state.worktreeLaunch).toBe("agent")

      // Ack clears the pending guard and keeps Agent session.
      pref.ack({ type: "agentManager.worktreeLaunch", launch: "agent", seq: 1 })
      expect(pref.value()).toBe("agent")

      // Switching back to Terminal persists immediately too.
      pref.set("terminal")
      expect(pref.value()).toBe("terminal")
      expect(posted.at(-1)).toEqual({ type: "agentManager.setWorktreeLaunch", launch: "terminal", seq: 2 })

      // A stale state push with Agent session must not flip it back to Agent session.
      pref.hydrate("agent")
      expect(pref.value()).toBe("terminal")

      pref.ack({ type: "agentManager.worktreeLaunch", launch: "terminal", seq: 2 })
      expect(pref.value()).toBe("terminal")
      dispose()
    })
  })

  it("ignores out-of-order acks during rapid toggling", () => {
    createRoot((dispose) => {
      let state: Record<string, unknown> = {}
      const posted: SetWorktreeLaunchMessage[] = []
      const pref = createWorktreeLaunchPreference({
        getState: <T>() => state as T,
        setState: <T>(next: T) => {
          state = next as unknown as Record<string, unknown>
        },
        postMessage: (msg) => posted.push(msg),
      })

      pref.hydrate("terminal")
      pref.set("agent")
      pref.set("terminal")
      pref.set("agent")
      expect(posted.map((msg) => [msg.launch, msg.seq])).toEqual([
        ["agent", 1],
        ["terminal", 2],
        ["agent", 3],
      ])

      // Stale acks 1 and 2 must not clear pending or flip the toggle to terminal.
      pref.ack({ type: "agentManager.worktreeLaunch", launch: "agent", seq: 1 })
      pref.ack({ type: "agentManager.worktreeLaunch", launch: "terminal", seq: 2 })
      expect(pref.value()).toBe("agent")

      // Stale state push still ignored until seq 3 acks.
      pref.hydrate("terminal")
      expect(pref.value()).toBe("agent")

      pref.ack({ type: "agentManager.worktreeLaunch", launch: "agent", seq: 3 })
      expect(pref.value()).toBe("agent")
      dispose()
    })
  })

  it("saves valid values on the host and echoes the stored value back", async () => {
    let saved: WorktreeLaunch = "terminal"
    const posted: AgentManagerOutMessage[] = []
    const host = {
      host: {
        getWorktreeLaunch: () => saved,
        saveWorktreeLaunch: async (launch: WorktreeLaunch) => {
          saved = launch
        },
      },
      post: (msg: AgentManagerOutMessage) => posted.push(msg),
      log: () => {},
    }

    await setWorktreeLaunch(host, "agent", 4)
    expect(host.host.getWorktreeLaunch()).toBe("agent")
    expect(posted).toEqual([{ type: "agentManager.worktreeLaunch", launch: "agent", seq: 4 }])

    await setWorktreeLaunch(host, "bogus", 5)
    expect(host.host.getWorktreeLaunch()).toBe("agent")
    expect(posted).toHaveLength(1)
  })
})
