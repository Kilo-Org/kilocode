import { describe, expect, it } from "bun:test"
import { requestState, type ProviderStateHost } from "../src/agent-manager/provider-state"

function host(calls: string[]) {
  return {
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
    postToWebview: () => undefined,
    log: () => undefined,
  } as unknown as ProviderStateHost
}

describe("Agent Manager requestState", () => {
  it("detaches the previous webview without disposing its live PTYs", async () => {
    const calls: string[] = []
    await requestState(host(calls))
    expect(calls).toEqual(["relay", "retryDismissed", "snapshot", "activity", "activity"])
  })
})
