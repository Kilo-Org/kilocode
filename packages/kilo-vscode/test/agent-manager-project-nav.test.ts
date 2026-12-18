import { describe, expect, it } from "bun:test"
import { resolveProjectNav } from "../webview-ui/agent-manager/navigate"
import { projectEntries } from "../webview-ui/agent-manager/project-nav"
import { createProjectStore } from "../webview-ui/agent-manager/project/store"

const createdAt = "2026-01-01T00:00:00Z"
const tree = (id: string) => ({ id, path: `/repo/${id}`, branch: id, parentBranch: "main", createdAt })
const section = (id: string, collapsed = false) => ({ id, name: id, color: null, order: 0, collapsed })

describe("Agent Manager sidebar navigation", () => {
  it("keeps pinned, grouped versions and section rows in display order across projects", () => {
    const store = createProjectStore("p")
    store.applyState({
      type: "agentManager.state",
      sessions: [{ id: "lead", worktreeId: "a", createdAt }],
      worktrees: [
        { ...tree("a"), groupId: "versions" },
        tree("b"),
        { ...tree("c"), groupId: "versions" },
        { ...tree("pin"), sectionId: "closed", pinned: true },
        { ...tree("hidden"), sectionId: "closed" },
        { ...tree("one"), sectionId: "first" },
        { ...tree("two"), sectionId: "second" },
        tree("pending"),
      ],
      sections: [section("first"), section("closed", true), section("second")],
      worktreeOrder: ["a", "b", "c", "second", "first"],
    })
    store.setPending([{ id: "setup", worktreeId: "pending", parentSessionId: "lead" }])
    const order = [...projectEntries(store), ...projectEntries(createProjectStore("q"))]
    expect(order.map((entry) => entry.id)).toEqual([
      "p:local", "p:pin", "p:a", "p:c", "p:b", "p:two", "p:one", "q:local",
    ])
    const moves = (id: string) => resolveProjectNav(order, id, { has: () => true, merged: () => true })
    expect(moves("p:a").down?.id).toBe("p:c")
    expect(moves("p:c").group).toBeUndefined()
    expect(moves("p:one").down?.id).toBe("q:local")
    expect(moves("q:local").up?.id).toBe("p:one")
    expect(moves("q:local").down).toBeUndefined()
    expect(moves("p:local").up).toBeUndefined()
  })

  it("walks Local's expanded workers in both directions and respects the merged subsection", () => {
    const store = createProjectStore("p")
    store.applyState({
      type: "agentManager.state",
      sessions: [
        { id: "lead", worktreeId: null, createdAt },
        { id: "old", worktreeId: "merged", parentSessionId: "lead", createdAt },
        { id: "a", worktreeId: "first", parentSessionId: "lead", createdAt },
        { id: "b", worktreeId: "nested", parentSessionId: "a", createdAt },
      ],
      worktrees: [
        { ...tree("nested"), ownerSessionId: "b" },
        tree("next"),
        { ...tree("first"), ownerSessionId: "a" },
        { ...tree("merged"), ownerSessionId: "old", prNumber: 1, prUrl: "https://example.com/1", prState: "merged" },
      ],
    })
    const order = projectEntries(store)
    const moves = (id: string, open = true, merged = false) =>
      resolveProjectNav(order, `p:${id}`, { has: () => open, merged: () => merged })
    expect(moves("local", false).down?.id).toBe("p:next")
    expect(moves("next", false).up?.id).toBe("p:local")
    expect(moves("local").down?.target).toEqual({ projectId: "p", kind: "session", sessionId: "a" })
    expect(moves("first").up?.id).toBe("p:local")
    expect(moves("first").down?.id).toBe("p:nested")
    expect(moves("nested").up?.id).toBe("p:first")
    expect(moves("nested").group).toBe("p:local")
    expect(moves("nested").down?.id).toBe("p:next")
    expect(moves("next").up?.id).toBe("p:nested")
    expect(moves("nested", true, true).down?.id).toBe("p:merged")
    expect(moves("next", true, true).up?.id).toBe("p:merged")
    expect(moves("merged", true, true).up?.id).toBe("p:nested")
    expect(moves("first", false).down?.id).toBe("p:next")
    expect(moves("nested", false).up?.id).toBe("p:local")
  })
})
