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
}

test.each([undefined, "follow-up", "parent"])("one parent supplies the inspector for tab %s", (session) => {
  expect(documentSources({ ...input, session })).toEqual({
    reader: "parent",
    owners: ["parent"],
    candidate: session === "follow-up" ? session : undefined,
  })
})

test("before delegation only the active, correctly filed root can supply private notes", () => {
  const solo = { ...input, managed: managed.filter((s) => !s.parentSessionId), freed: [] }
  for (const session of ["parent", "follow-up"]) {
    expect(documentSources({ ...solo, session })).toEqual({ reader: undefined, owners: [], candidate: session })
  }
  expect(documentSources({ ...solo, session: "local", selection: "local" }).candidate).toBe("local")
  expect(documentSources({ ...solo, managed: [], session: "local", selection: "local" }).candidate).toBe("local")
  for (const session of [undefined, "other", "local", "unknown"]) {
    expect(documentSources({ ...solo, session, choice: "parent" })).toEqual({ reader: undefined, owners: [], candidate: undefined })
  }
  expect(documentSources({ ...solo, session: "parent", owner: () => "moved" }).candidate).toBeUndefined()
})

test("private notes take precedence over a borrowed Swarm without becoming a source for sibling tabs", () => {
  const planning = { ...input, populated: "follow-up" }
  expect(documentSources({ ...planning, session: "follow-up" })).toMatchObject({ reader: "follow-up", owners: [] })
  expect(documentSources({ ...planning, session: undefined })).toMatchObject({ reader: "parent", owners: ["parent"] })
  const managed = [...input.managed, { id: "first", worktreeId: "new", parentSessionId: "follow-up" }]
  expect(documentSources({ ...planning, session: "follow-up", managed })).toMatchObject({
    reader: "follow-up",
    owners: ["follow-up"],
  })
  expect(documentSources({ ...planning, session: undefined, managed }).owners).toEqual(["parent", "follow-up"])
})

test("independent roots require a choice on sibling tabs and never override a member's own reader", () => {
  const multiple = { ...input, freed: [{ parentSessionId: "follow-up" }], session: undefined }
  expect(documentSources(multiple)).toEqual({
    reader: undefined,
    owners: ["parent", "follow-up"],
    candidate: undefined,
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
