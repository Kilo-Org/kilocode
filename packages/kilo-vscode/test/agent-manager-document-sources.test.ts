import { expect, test } from "bun:test"
import { documentSources } from "../webview-ui/agent-manager/documents/sources"

const managed = [
  { id: "parent", worktreeId: "release" },
  { id: "follow-up", worktreeId: "release" },
  { id: "worker", worktreeId: "docs", parentSessionId: "parent" },
  { id: "guest", worktreeId: "release", parentSessionId: "parent" },
  { id: "other", worktreeId: "other" },
  { id: "local", worktreeId: null },
]
const input = {
  selection: "release",
  managed,
  freed: [{ parentSessionId: "other" }, { parentSessionId: "local" }],
  owner: (id: string) => managed.find((s) => s.id === id)?.worktreeId,
  multi: () => false,
}

test.each([undefined, "follow-up", "parent"])("one parent supplies the inspector for tab %s", (session) => {
  expect(documentSources({ ...input, session })).toEqual({ reader: "parent", owners: ["parent"] })
})

test("independent roots require a choice on sibling tabs and never override a member's own reader", () => {
  const multiple = { ...input, freed: [{ parentSessionId: "follow-up" }], session: undefined }
  expect(documentSources(multiple)).toEqual({
    reader: undefined,
    owners: ["parent", "follow-up"],
  })
  expect(documentSources({ ...multiple, choice: "other" }).reader).toBeUndefined()
  for (const choice of ["parent", "follow-up"]) {
    expect(documentSources({ ...multiple, choice }).reader).toBe(choice)
    for (const session of ["parent", "follow-up", "guest"]) {
      expect(documentSources({ ...multiple, session, choice }).reader).toBe(session)
    }
  }
})

test("Local, detached views, worker checkouts and stale filings cannot lend a parent's documents", () => {
  for (const selection of ["local", null, "docs", "empty"]) {
    expect(documentSources({ ...input, selection, session: undefined }).owners).toEqual([])
  }
  expect(documentSources({ ...input, session: "follow-up", owner: () => "moved" }).reader).toBeUndefined()
  expect(documentSources({ ...input, selection: "local", session: "local" }).reader).toBe("local")
  expect(documentSources({ ...input, selection: "docs", session: "worker" }).reader).toBe("worker")
})
