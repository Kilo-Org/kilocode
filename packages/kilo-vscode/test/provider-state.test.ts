import { describe, expect, it } from "bun:test"
import { requestState, type ProviderStateHost } from "../src/agent-manager/provider-state"

function host(calls: string[], posted: Parameters<ProviderStateHost["postToWebview"]>[0][] = []) {
  return {
    host: { getWorktreeLaunch: () => "terminal" as const },
    relay: { reset: () => calls.push("relay") },
    terminalRouter: {
      dispose: async () => void calls.push("dispose"),
      retryDismissed: () => void calls.push("retryDismissed"),
      snapshot: () => ({ tabs: [], layouts: {} }),
    },
    scripts: { manager: { snapshot: () => void calls.push("snapshot") } },
    activity: { sync: () => void calls.push("activity") },
    stateReady: undefined,
    state: undefined,
    staleIds: new Set<string>(),
    contexts: { active: () => undefined },
    browserAutomation: () => false,
    postToWebview: (message: Parameters<ProviderStateHost["postToWebview"]>[0]) => posted.push(message),
    log: () => undefined,
  } as unknown as ProviderStateHost
}

describe("Agent Manager requestState", () => {
  it("detaches the previous webview without disposing its live PTYs", async () => {
    const calls: string[] = []
    const posted: Parameters<ProviderStateHost["postToWebview"]>[0][] = []
    await requestState(host(calls, posted))
    expect(calls).toEqual(["relay", "retryDismissed", "snapshot", "activity", "activity"])
    expect(posted.find((message) => message.type === "agentManager.state")).toMatchObject({ worktreeLaunch: "terminal" })
  })

  it("handles a provider state host without a host reference", async () => {
    const calls: string[] = []
    const posted: Parameters<ProviderStateHost["postToWebview"]>[0][] = []
    await requestState({ ...host(calls, posted), host: undefined })
    expect(posted.find((message) => message.type === "agentManager.state")).toMatchObject({ worktreeLaunch: undefined })
  })
})
