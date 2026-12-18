// Progress belongs to the project sidebar. A foreground ready event remembers the current tab before navigating.
import { describe, expect, it } from "bun:test"
import { applyMultiVersion, applySetupMessage } from "../webview-ui/agent-manager/app-messages"
import { families } from "../webview-ui/agent-manager/coordination/children"
import { createLaunchGuard, panelLaunchId, type LaunchSnapshot } from "../webview-ui/agent-manager/launch-focus"
import { clearMultiVersionBusy } from "../webview-ui/agent-manager/project/progress"
import { createProjectStore } from "../webview-ui/agent-manager/project/store"
import { isGroupEnd, isGroupStart, mergePending, sidebarRows } from "../webview-ui/agent-manager/section-helpers"
import { hasDialog } from "../webview-ui/src/utils/focus"
import type { WorktreeState } from "../webview-ui/src/types/messages/agent-manager"

function wt(id: string, groupId?: string): WorktreeState {
  return {
    id,
    branch: id,
    path: `/repo/.kilo/worktrees/${id}`,
    parentBranch: "main",
    createdAt: "2026-01-01T00:00:00.000Z",
    groupId,
  }
}

function scene(selection: string | null) {
  const calls: string[] = []
  let current = selection
  const store = createProjectStore("p")
  const deps = {
    showError: () => calls.push("error"),
    creation: { setup: () => undefined },
    ensure: () => store,
    active: () => store,
    currentProjectId: () => "p",
    selection: () => current,
    isActivePayload: () => true,
    setSelection: (id: string) => {
      calls.push(`select:${id}`)
      current = id
    },
    setReviewActive: () => undefined,
    selectSession: (id: string) => calls.push(`session:${id}`),
    managedSessions: () => [],
    evictLocal: () => undefined,
    requestChatFocus: () => calls.push("focus"),
    saveTabMemory: () => calls.push(`save:${current}`),
    openTerminalWorktree: (projectId: string, worktreeId: string) => calls.push(`open:${projectId}:${worktreeId}`),
  }
  return { calls, deps, store }
}

describe("worktree setup selection", () => {
  it("keeps a delegated checkout under its parent before and after the worker session arrives", () => {
    const { store, deps } = scene("local")
    const parent = { id: "ses_lead", worktreeId: null, createdAt: "2026-01-01" }
    const base = { type: "agentManager.state" as const, sessions: [parent] }
    const family = () => families(store.managedSessions(), store.worktrees(), [], store.pending())
    store.applyState({ ...base, worktrees: [] })
    applyMultiVersion(
      {
        type: "agentManager.multiVersionProgress",
        status: "creating",
        total: 1,
        completed: 0,
        pending: [{ checkoutId: "a", parentSessionId: parent.id }],
      },
      { ...deps, creation: { abandon: () => undefined } },
    )
    const creating = { type: "agentManager.worktreeSetup", status: "creating", message: "" } as const
    applySetupMessage({ ...creating, checkoutId: "a", worktreeId: "wt-a" }, deps)
    store.applyState({ ...base, worktrees: [wt("wt-a")] })
    expect(family().starting.get(null)).toMatchObject([{ id: "a" }])
    expect(family().grouped.has("wt-a")).toBe(true)
    store.applyState({
      ...base,
      sessions: [parent, { id: "ses_a", worktreeId: "wt-a", parentSessionId: parent.id, createdAt: "2026-01-02" }],
      worktrees: [{ ...wt("wt-a"), ownerSessionId: "ses_a" }],
    })
    expect(store.pending()).toEqual([])
    expect(family().rows.get(null)).toEqual(["wt-a"])
  })

  it("tracks overlapping checkouts in place until state swaps in the real worktree atomically", () => {
    const test = scene("local")
    const creating = { type: "agentManager.worktreeSetup", status: "creating", message: "Creating git worktree..." } as const
    applySetupMessage({ ...creating, checkoutId: "a", groupId: "grp-1", label: "v1" }, test.deps)
    applySetupMessage({ ...creating, checkoutId: "b", groupId: "grp-1", label: "v2" }, test.deps)
    const siblingBefore = test.store.pending()[1]

    // Binding checkout "a" to wt-1 marks wt-1 busy and keeps the pending row until state arrives.
    applySetupMessage({ ...creating, checkoutId: "a", groupId: "grp-1", worktreeId: "wt-1", branch: "b-1" }, test.deps)
    expect(test.store.pending().map((item) => [item.id, item.worktreeId])).toEqual([
      ["a", "wt-1"],
      ["b", undefined],
    ])
    // Sibling pending rows keep object identity so their spinners do not remount.
    expect(test.store.pending()[1]).toBe(siblingBefore)
    expect(test.store.busy().has("wt-1")).toBe(true)

    // A stale state push without wt-1 must keep both busy and the bound pending row.
    test.store.applyState({ type: "agentManager.state", worktrees: [], sessions: [] })
    expect(test.store.busy().has("wt-1")).toBe(true)
    expect(test.store.pending().map((item) => item.id)).toEqual(["a", "b"])

    // Once state includes wt-1, the bound pending row drops atomically while wt-1 stays busy.
    test.store.applyState({ type: "agentManager.state", worktrees: [wt("wt-1", "grp-1")], sessions: [] })
    expect(test.store.pending().map((item) => item.id)).toEqual(["b"])
    expect(test.store.pending()[0]).toBe(siblingBefore)
    expect(test.store.busy().has("wt-1")).toBe(true)

    applySetupMessage({ ...creating, status: "starting", worktreeId: "wt-1" }, test.deps)
    applySetupMessage({ ...creating, status: "ready", worktreeId: "wt-1", sessionId: "ses_1", background: true }, test.deps)
    expect(test.store.busy().size).toBe(0)
    expect(test.calls).toEqual([])

    applySetupMessage({ ...creating, checkoutId: "b", status: "error" }, test.deps)
    expect(test.store.pending()).toEqual([])
    expect(test.calls).toEqual(["error"])
  })

  it("reserves all multi-version pending rows in one batch and sweeps them on done", () => {
    const test = scene("local")
    const deps = { creation: { abandon: () => undefined }, ensure: () => test.store, active: () => test.store }
    applyMultiVersion(
      {
        type: "agentManager.multiVersionProgress",
        status: "creating",
        total: 3,
        completed: 0,
        groupId: "grp-1",
        pending: [
          { checkoutId: "a", label: "v1" },
          { checkoutId: "b", label: "v2" },
          { checkoutId: "c", label: "v3" },
        ],
      },
      deps,
    )
    expect(test.store.pending().map((item) => [item.id, item.groupId, item.label])).toEqual([
      ["a", "grp-1", "v1"],
      ["b", "grp-1", "v2"],
      ["c", "grp-1", "v3"],
    ])

    applySetupMessage({ type: "agentManager.worktreeSetup", status: "creating", message: "", checkoutId: "d" }, test.deps)
    clearMultiVersionBusy(test.store, "grp-1")
    expect(test.store.pending().map((item) => item.id)).toEqual(["d"])
  })

  it("merges pending rows in place with continuous multi-version group boundaries", () => {
    const existing = [wt("wt-old")]
    const p1 = { id: "c1", groupId: "grp-1" as string | undefined }
    const p2 = { id: "c2", groupId: "grp-1" as string | undefined }
    const p3 = { id: "c3", groupId: "grp-1" as string | undefined }
    const single = { id: "c4", groupId: undefined as string | undefined }

    // Before any grouped checkout lands, all three sit together after existing ungrouped rows.
    const initial = mergePending(existing, [p1, p2, p3, single], new Set(["wt-old"]))
    expect(initial.map((e) => (e.kind === "worktree" ? e.wt.id : e.item.id))).toEqual(["wt-old", "c1", "c2", "c3", "c4"])
    const initialGroups = initial.map((e) => (e.kind === "worktree" ? e.wt : e.item))
    expect(isGroupStart(initialGroups[1]!, 1, initialGroups)).toBe(true)
    expect(isGroupEnd(initialGroups[1]!, 1, initialGroups)).toBe(false)
    expect(isGroupEnd(initialGroups[3]!, 3, initialGroups)).toBe(true)

    // Once wt-1 lands, c2 and c3 stay attached directly after wt-1 in the exact same slots, ahead of c4.
    const mid = mergePending([wt("wt-old"), wt("wt-1", "grp-1")], [p2, p3, single], new Set(["wt-old", "wt-1"]))
    expect(mid.map((e) => (e.kind === "worktree" ? e.wt.id : e.item.id))).toEqual(["wt-old", "wt-1", "c2", "c3", "c4"])
    const midGroups = mid.map((e) => (e.kind === "worktree" ? e.wt : e.item))
    expect(isGroupStart(midGroups[1]!, 1, midGroups)).toBe(true)
    expect(isGroupEnd(midGroups[1]!, 1, midGroups)).toBe(false)
    expect(isGroupStart(midGroups[2]!, 2, midGroups)).toBe(false)
    expect(isGroupEnd(midGroups[3]!, 3, midGroups)).toBe(true)
  })

  it("keeps pending siblings in their group's section or pinned block without duplicating them", () => {
    const landed = { ...wt("first", "group"), sectionId: "sec", pinned: false }
    const pending = { id: "second", groupId: "group" }
    const rows = () => sidebarRows([landed], [pending], new Set([landed.id]))
    expect(rows().sections.get("sec")).toEqual([landed, pending])
    expect(rows().top).toEqual([])
    landed.pinned = true
    expect(rows().pinned).toEqual([landed, pending])
    expect(rows().sections.size).toBe(0)
    expect(rows().top).toEqual([])
  })

  it("does not consume a grouped dialog launch or open a quick-create dialog on a sibling error", () => {
    const test = scene("local")
    const requestId = panelLaunchId()
    const calls: string[] = []
    applySetupMessage({ type: "agentManager.worktreeSetup", status: "error", message: "no commits",
      requestId, groupId: "grp", errorCode: "no_commits" },
      { ...test.deps, onError: () => calls.push("clear"), openBlocked: () => calls.push("dialog") })
    expect(calls).toEqual([])
    expect(test.calls).toEqual(["error"])
  })

  it("saves the tab of the context it leaves before selecting the ready session", () => {
    const test = scene("local")

    applySetupMessage(
      { type: "agentManager.worktreeSetup", status: "ready", message: "", worktreeId: "wt-1", sessionId: "ses_1" },
      test.deps,
    )

    expect(test.calls).toEqual(["save:local", "session:ses_1", "select:wt-1", "focus"])
  })

  it("opens a terminal-only worktree in its owning project without selecting chat", () => {
    const test = scene("local")
    applySetupMessage(
      {
        type: "agentManager.worktreeSetup",
        status: "ready",
        message: "",
        projectId: "other",
        worktreeId: "wt-1",
        terminalId: "terminal:one",
      },
      { ...test.deps, isActivePayload: () => false },
    )
    expect(test.calls).toEqual(["open:other:wt-1"])
  })

  it("leaves a ready terminal in the background when the user has moved on", () => {
    const test = scene("local")
    applySetupMessage(
      {
        type: "agentManager.worktreeSetup",
        status: "ready",
        projectId: "p",
        worktreeId: "wt-1",
        terminalId: "terminal:one",
        requestId: "am:one",
        message: "",
      },
      { ...test.deps, shouldFocus: () => false },
    )
    expect(test.calls).toEqual([])
  })

  it("opens the dialog only for the quick create that reported the blocker", () => {
    const other = scene("local")
    const blocked: string[] = []
    const done: string[] = []
    applySetupMessage(
      {
        type: "agentManager.worktreeSetup",
        status: "error",
        message: "no commits",
        errorCode: "no_commits",
        requestId: "other",
      },
      {
        ...other.deps,
        quick: { requestId: "q-1", project: "p", blocked: (id) => blocked.push(id), done: () => done.push("done") },
      },
    )
    expect(blocked).toEqual([])

    const mine = scene("local")
    const opened: string[] = []
    applySetupMessage(
      {
        type: "agentManager.worktreeSetup",
        status: "error",
        message: "no commits",
        errorCode: "no_commits",
        requestId: "q-1",
      },
      {
        ...mine.deps,
        quick: { requestId: "q-1", project: "p", blocked: (id) => opened.push(id), done: () => done.push("done") },
      },
    )

    expect(opened).toEqual(["p"])
    expect(done).toEqual([])
    expect(mine.calls).toEqual([])
  })

  it("opens the dialog for a foreign blocker while its own quick create is in flight", () => {
    const test = scene("local")
    const opened: string[] = []
    const done: string[] = []
    const quick = { requestId: "q-1", project: "p", blocked: () => {}, done: () => done.push("done") }

    applySetupMessage(
      {
        type: "agentManager.worktreeSetup",
        status: "error",
        message: "not a repository",
        errorCode: "not_git_repo",
        requestId: "q-2",
      },
      { ...test.deps, quick, openBlocked: (id) => opened.push(id) },
    )

    expect(opened).toEqual(["p"])
    expect(done).toEqual([])

    applySetupMessage(
      { type: "agentManager.worktreeSetup", status: "ready", message: "", worktreeId: "wt-1" },
      { ...test.deps, quick, openBlocked: (id) => opened.push(id) },
    )

    expect(done).toEqual(["done"])
  })

  it("opens the dialog for a blocked quick create from another webview", () => {
    const test = scene("local")
    const opened: string[] = []

    applySetupMessage(
      {
        type: "agentManager.worktreeSetup",
        status: "error",
        message: "not a repository",
        errorCode: "not_git_repo",
        requestId: "q-2",
      },
      { ...test.deps, openBlocked: (id) => opened.push(id) },
    )

    expect(opened).toEqual(["p"])
    expect(test.calls).toEqual([])
  })

  it("clears the quick create marker when the setup finishes normally", () => {
    const test = scene("local")
    const done: string[] = []
    const quick = { requestId: "q-1", project: "p", blocked: () => {}, done: () => done.push("done") }

    applySetupMessage(
      { type: "agentManager.worktreeSetup", status: "ready", message: "", worktreeId: "wt-1", sessionId: "ses_1" },
      { ...test.deps, quick },
    )

    expect(done).toEqual(["done"])
  })

  it("does not overwrite the memory of the new worktree on a later ready message", () => {
    const test = scene("wt-1")

    applySetupMessage(
      { type: "agentManager.worktreeSetup", status: "ready", message: "", worktreeId: "wt-1", sessionId: "ses_1" },
      test.deps,
    )

    expect(test.calls).toEqual(["session:ses_1", "select:wt-1", "focus"])
  })

  it("skips switching focus when the launch guard reports the user moved on or opened a dialog", () => {
    const test = scene("local")
    let abandoned = false
    applySetupMessage(
      { type: "agentManager.worktreeSetup", status: "ready", message: "", worktreeId: "wt-1", sessionId: "ses_1" },
      {
        ...test.deps,
        creation: {
          setup: (msg) => {
            if (msg.status === "error") abandoned = true
          },
        },
        shouldFocus: () => false,
      },
    )

    expect(test.calls).toEqual([])
    expect(abandoned).toBe(true)
  })
  it("suppresses the generic error toast when silentError is set while still clearing busy and pending state", () => {
    const test = scene("local")
    applySetupMessage(
      { type: "agentManager.worktreeSetup", status: "creating", message: "", checkoutId: "c1", worktreeId: "wt-1" },
      test.deps,
    )
    expect(test.store.busy().has("wt-1")).toBe(true)

    applySetupMessage(
      {
        type: "agentManager.worktreeSetup",
        status: "error",
        message: "Import failed",
        checkoutId: "c1",
        worktreeId: "wt-1",
        silentError: true,
      },
      test.deps,
    )

    expect(test.store.busy().size).toBe(0)
    expect(test.store.pending()).toEqual([])
    expect(test.calls).toEqual([])
  })

  it("clears the launch guard only for multi-version done messages that carry a requestId", () => {
    const test = scene("local")
    const cleared: Array<string | undefined> = []
    const deps = {
      creation: { abandon: () => undefined },
      onDone: (requestId: string | undefined) => cleared.push(requestId),
      ensure: () => test.store,
      active: () => test.store,
    }

    // Background tool run without requestId must not clear a foreground user launch.
    applyMultiVersion(
      { type: "agentManager.multiVersionProgress", status: "done", total: 2, completed: 0, groupId: "grp-tool" },
      deps,
    )
    expect(cleared).toEqual([])

    applyMultiVersion(
      {
        type: "agentManager.multiVersionProgress",
        status: "done",
        total: 2,
        completed: 0,
        groupId: "grp-dialog",
        requestId: "req-1",
      },
      deps,
    )
    expect(cleared).toEqual(["req-1"])
  })
})

describe("createLaunchGuard", () => {
  function harness(initial?: Partial<LaunchSnapshot>, clock = Date.now) {
    const state: LaunchSnapshot = {
      project: "p1",
      selection: "local",
      tab: "pending-1",
      dialogOpen: false,
      history: false,
      review: false,
      ...initial,
    }
    return { state, guard: createLaunchGuard(() => ({ ...state }), clock) }
  }

  it("recovers after a dropped launch without focusing its late ready event", () => {
    let time = 0
    const { guard } = harness(undefined, () => time)
    const old = panelLaunchId()
    const fresh = panelLaunchId()
    guard.arm(old)
    time += 120_000
    guard.arm(fresh)
    expect(guard.size()).toBe(1)
    expect(guard.take(old)).toBe(false)
    expect(guard.take(fresh)).toBe(true)
  })

  it("focuses a single launch when the user stayed put", () => {
    const { guard } = harness()
    guard.arm("req-1")
    expect(guard.take("req-1")).toBe(true)
    expect(guard.size()).toBe(0)
  })

  it("stays quiet when the user switched worktrees, tabs, or opened review/history", () => {
    const switched = harness()
    switched.guard.arm("req-1")
    switched.state.selection = "wt-old"
    expect(switched.guard.take("req-1")).toBe(false)

    const tabbed = harness()
    tabbed.guard.arm("req-2")
    tabbed.state.tab = "ses-other"
    expect(tabbed.guard.take("req-2")).toBe(false)

    const reviewed = harness()
    reviewed.guard.arm("req-3")
    reviewed.state.review = true
    expect(reviewed.guard.take("req-3")).toBe(false)
  })

  it("stays quiet when the user typed in the composer or opened a dialog", () => {
    const typed = harness()
    typed.guard.arm("req-1")
    typed.guard.disturb()
    expect(typed.guard.take("req-1")).toBe(false)

    const dialog = harness()
    dialog.guard.arm("req-2")
    dialog.state.dialogOpen = true
    expect(dialog.guard.take("req-2")).toBe(false)

    // Even a launch triggered outside this panel must never steal focus from an open dialog.
    const external = harness({ dialogOpen: true })
    expect(external.guard.take(undefined)).toBe(false)
  })

  it("does not let an unarmed external ready consume an armed panel launch", () => {
    const { guard } = harness()
    guard.arm("req-panel")
    guard.disturb()

    // External ready (e.g. Continue in Worktree / sidebar quick-create) focuses without touching req-panel.
    expect(guard.take(undefined)).toBe(true)
    expect(guard.take("req-other-webview")).toBe(true)
    expect(guard.size()).toBe(1)

    // The disturbed panel launch still remembers it was disturbed and stays quiet.
    expect(guard.take("req-panel")).toBe(false)
    expect(guard.size()).toBe(0)
  })

  it("keeps an entire rapid-fire wave quiet, then resumes focusing on the next single launch", () => {
    const { guard } = harness()
    guard.arm("req-1")
    guard.arm("req-2")
    guard.arm("req-3")
    expect(guard.take("req-2")).toBe(false)
    expect(guard.take("req-1")).toBe(false)
    expect(guard.take("req-3")).toBe(false)
    expect(guard.size()).toBe(0)

    // After the wave settles, a calm single launch focuses again.
    guard.arm("req-4")
    expect(guard.take("req-4")).toBe(true)
  })

  it("clears a failed launch by requestId so a later single launch still focuses", () => {
    const { guard } = harness()
    guard.arm("req-1")
    guard.clear("req-unrelated")
    expect(guard.size()).toBe(1)

    guard.clear("req-1")
    expect(guard.size()).toBe(0)

    guard.arm("req-2")
    expect(guard.take("req-2")).toBe(true)
  })

  it("detects open dialogs via expanded dialog content", () => {
    const root = (found: boolean) => ({ querySelector: () => (found ? {} : null) }) as unknown as ParentNode
    expect(hasDialog(root(true))).toBe(true)
    expect(hasDialog(root(false))).toBe(false)
  })
})
