import { describe, expect, it } from "bun:test"
import { createRoot } from "solid-js"
import { createProjectStore } from "../webview-ui/agent-manager/project/store"
import { createTabDrag } from "../webview-ui/agent-manager/tab-drag"
import { createTabPersistence } from "../webview-ui/agent-manager/tab-persistence"
import type { FreedChildState, ManagedSessionState, PRStatus, WorktreeState } from "../webview-ui/src/types/messages/agent-manager"
import { childDrop, childRow, families, freedRow, ownedChildren } from "../webview-ui/agent-manager/coordination/children"

const createdAt = "2026-01-01T00:00:00Z"
const worktree = (id: string, extra: Partial<WorktreeState> = {}): WorktreeState => ({
  id, branch: `branch-${id}`, path: `/repo/${id}`, parentBranch: "main", createdAt, ...extra,
})
const session = (id: string, extra: Partial<ManagedSessionState> = {}): ManagedSessionState => ({
  id, worktreeId: `wt-${id}`, createdAt, ...extra,
})
const livePR: PRStatus = {
  number: 3, title: "Live PR", url: "https://github.com/acme/app/pull/3", state: "open",
  checks: { status: "none", total: 0, passed: 0, failed: 0, pending: 0, checks: [] },
  review: null, reviewers: [], additions: 0, deletions: 0, files: 0,
}

function lookup<T>(expected: Record<string, T>) {
  return (id: string) => {
    if (!(id in expected)) throw new Error(`Unexpected lookup for ${id}`)
    return expected[id]
  }
}

describe("child row mapping", () => {
  it("keeps the assigned worker ahead of saved pins without changing the user's order", () => {
    createRoot((dispose) => {
      const store = createProjectStore("project")
      const selection = () => "wt-child"
      const sessions = [
        session("child", { parentSessionId: "lead" }),
        session("side", { worktreeId: selection() }),
        session("guest", { worktreeId: selection(), parentSessionId: "lead" }),
      ]
      store.setWorktrees([worktree(selection(), { ownerSessionId: "child" })])
      store.setManagedSessions([session("lead", { worktreeId: null }), ...sessions])
      store.setPinnedTabs({ [selection()]: ["side", "child"] })
      const state = createTabPersistence(() => store, selection, "review", () => {
        throw new Error("The assigned tab must not write user pins")
      })
      const drag = createTabDrag({
        ...state.drag,
        selection,
        sessions: () => sessions.map((item) => ({ id: item.id, time: { updated: 0 } })),
        review: { id: "review", open: () => true, title: () => "Review" },
        order: () => ({ [selection()]: ["guest", "side", "child"] }),
        setOrder: store.setTabOrder,
        setLocal: () => {},
        terms: { current: () => [], title: () => undefined, reorder: () => {} },
        namespace: (id) => id,
        persist: state.persistOrder,
      })
      expect(drag.ids()).toEqual(["child", "side", "guest", "review"])
      expect(state.tab.isPinned("guest")).toBe(false)
      state.tab.togglePinned("child")
      expect(store.pinnedTabs()[selection()]).toEqual(["side", "child"])
      dispose()
    })
  })

  it("does not start a mention for a reservation or an unavailable worker", () => {
    const pending = { title: "Worker", activity: "busy" as const, active: false }
    const live = { ...pending, sessionId: "child", worktreeId: "wt-child" }
    expect(childDrop(pending, () => false)).toBeUndefined()
    expect(childDrop({ ...live, active: true }, () => false)).toBeUndefined()
    expect(childDrop({ ...live, stale: true }, () => false)).toBeUndefined()
    expect(childDrop(live, lookup({ "wt-child": true }))).toBeUndefined()
  })

  it("pairs only child sessions with the worktree Agent Manager created for them", () => {
    const sessions = [
      session("lead", { worktreeId: null }),
      session("child", { parentSessionId: "lead" }),
      session("shared", { parentSessionId: "lead", worktreeId: "wt-lead" }),
      session("unowned", { parentSessionId: "lead", worktreeId: "wt-other" }),
      session("missing", { parentSessionId: "lead", worktreeId: "wt-missing" }),
      session("root"),
    ]
    const worktrees = [
      worktree("wt-child", { ownerSessionId: "child" }),
      worktree("wt-lead", { ownerSessionId: "lead" }),
      worktree("wt-other", { ownerSessionId: "someone" }),
    ]
    expect(ownedChildren(sessions, worktrees).map((child) => [child.parentSessionId, child.session.id, child.worktree.id])).toEqual([
      ["lead", "child", "wt-child"],
    ])
    expect(families(sessions, worktrees).rows.get(null)).toEqual(["wt-child"])
  })

  it("builds the shared live row from title, activity and PR inputs", () => {
    const child = ownedChildren(
      [session("lead", { worktreeId: null }), session("child", { parentSessionId: "lead" })],
      [worktree("wt-child", {
        ownerSessionId: "child", label: "Assigned worker",
        prNumber: 1, prUrl: "https://github.com/acme/app/pull/1", prState: "open",
      })],
    )[0]!
    const title = lookup({ child: "Generated title" })
    const activity = lookup({ "wt-child": "busy" as const })
    expect(childRow(child, title, activity, { "wt-child": livePR })).toEqual({
      worktreeId: "wt-child", sessionId: "child", parentSessionId: "lead",
      title: "Assigned worker", activity: "busy", pr: livePR,
    })
    expect(childRow(child, title, activity, { "wt-child": null }).pr).toBeUndefined()
    expect(childRow(child, title, activity).pr).toMatchObject({
      number: 1, url: "https://github.com/acme/app/pull/1", state: "open",
    })
    const unlabeled = { ...child, worktree: { ...child.worktree, label: undefined } }
    expect(childRow(unlabeled, title, activity).title).toBe("Generated title")
    expect(childRow(unlabeled, lookup({ child: undefined }), activity).title).toBe("branch-wt-child")
  })

  it("builds the shared freed row with its dismissal key and saved PR", () => {
    const freed: FreedChildState = {
      id: "released", parentSessionId: "lead", createdAt, freedAt: "2026-01-02T00:00:00Z",
      branch: "old-branch", label: "Released worker",
      prNumber: 4, prUrl: "https://github.com/acme/app/pull/4", prState: "merged",
    }
    const title = lookup({ released: "Generated title" })
    expect(freedRow(freed, title(freed.id), lookup({ released: "idle" as const })(freed.id))).toMatchObject({
      sessionId: "released", parentSessionId: "lead", clearKey: "released:2026-01-02T00:00:00Z",
      title: "Released worker", freedBranch: "old-branch", activity: "idle",
      pr: { number: 4, url: "https://github.com/acme/app/pull/4", state: "merged" },
    })
    expect(freedRow(freed, title(freed.id), lookup({ released: "busy" as const })(freed.id)).clearKey).toBeUndefined()
    expect(freedRow({ ...freed, label: undefined }, title(freed.id), "idle").title).toBe("Generated title")
  })
})
