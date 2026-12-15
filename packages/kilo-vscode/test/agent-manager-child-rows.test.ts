import { describe, expect, it } from "bun:test"
import type {
  FreedChildState,
  ManagedSessionState,
  PRStatus,
  WorktreeState,
} from "../webview-ui/src/types/messages/agent-manager"
import {
  childRow,
  families,
  freedChildRow,
  ownedChildren,
  type ChildRowContext,
} from "../webview-ui/agent-manager/coordination/children"

const createdAt = "2026-01-01T00:00:00Z"

const worktree = (id: string, extra: Partial<WorktreeState> = {}): WorktreeState => ({
  id,
  branch: `branch-${id}`,
  path: `/repo/${id}`,
  parentBranch: "main",
  createdAt,
  ...extra,
})

const session = (id: string, extra: Partial<ManagedSessionState> = {}): ManagedSessionState => ({
  id,
  worktreeId: `wt-${id}`,
  createdAt,
  ...extra,
})

const livePR: PRStatus = {
  number: 3,
  title: "Live PR",
  url: "https://github.com/acme/app/pull/3",
  state: "open",
  checks: { status: "none", total: 0, passed: 0, failed: 0, pending: 0, checks: [] },
  review: null,
  reviewers: [],
  additions: 0,
  deletions: 0,
  files: 0,
}

function lookup<T>(expected: Record<string, T>) {
  return (id: string) => {
    if (!(id in expected)) throw new Error(`Unexpected lookup for ${id}`)
    return expected[id]
  }
}

describe("child row mapping", () => {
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
    const children = ownedChildren(sessions, worktrees)
    expect(children.map((child) => [child.parentSessionId, child.session.id, child.worktree.id])).toEqual([
      ["lead", "child", "wt-child"],
    ])
    expect(families(sessions, worktrees).rows.get(null)).toEqual(["wt-child"])
  })

  it("builds the shared live row from title, activity and PR inputs", () => {
    const child = ownedChildren(
      [session("lead", { worktreeId: null }), session("child", { parentSessionId: "lead" })],
      [
        worktree("wt-child", {
          ownerSessionId: "child",
          label: "Assigned worker",
          prNumber: 1,
          prUrl: "https://github.com/acme/app/pull/1",
          prState: "open",
        }),
      ],
    )[0]!
    const context: ChildRowContext = {
      title: lookup({ child: "Generated title" }),
      activity: lookup({ "wt-child": "busy" as const }),
      sessionActivity: lookup({ child: "idle" as const }),
      prs: { "wt-child": livePR },
    }
    expect(childRow(child, context)).toEqual({
      worktreeId: "wt-child",
      sessionId: "child",
      parentSessionId: "lead",
      title: "Assigned worker",
      activity: "busy",
      pr: livePR,
    })
    expect(childRow(child, { ...context, prs: { "wt-child": null } }).pr).toBeUndefined()
    expect(childRow(child, { ...context, prs: undefined }).pr).toMatchObject({
      number: 1,
      url: "https://github.com/acme/app/pull/1",
      state: "open",
    })
    const unlabeled = { ...child, worktree: { ...child.worktree, label: undefined } }
    expect(childRow(unlabeled, context).title).toBe("Generated title")
    expect(childRow(unlabeled, { ...context, title: lookup({ child: undefined }) }).title).toBe("branch-wt-child")
  })

  it("builds the shared freed row with its dismissal key and saved PR", () => {
    const freed: FreedChildState = {
      id: "released",
      parentSessionId: "lead",
      createdAt,
      freedAt: "2026-01-02T00:00:00Z",
      branch: "old-branch",
      label: "Released worker",
      prNumber: 4,
      prUrl: "https://github.com/acme/app/pull/4",
      prState: "merged",
    }
    const context: Pick<ChildRowContext, "title" | "sessionActivity"> = {
      title: lookup({ released: "Generated title" }),
      sessionActivity: lookup({ released: "idle" as const }),
    }
    expect(freedChildRow(freed, context)).toMatchObject({
      sessionId: "released",
      parentSessionId: "lead",
      clearKey: "released:2026-01-02T00:00:00Z",
      title: "Released worker",
      freedBranch: "old-branch",
      activity: "idle",
      pr: { number: 4, url: "https://github.com/acme/app/pull/4", state: "merged" },
    })
    expect(
      freedChildRow(freed, { ...context, sessionActivity: lookup({ released: "busy" as const }) }).clearKey,
    ).toBeUndefined()
    expect(freedChildRow({ ...freed, label: undefined }, context).title).toBe("Generated title")
  })
})
