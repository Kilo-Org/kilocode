import { describe, it, expect } from "bun:test"
import {
  boundMessageParts,
  boundMessagePage,
  fetchMessageJSON,
  fetchMessagePage,
} from "../../src/kilo-provider/message-page"

type Message = {
  info: { id: string; role: "user" | "assistant"; parentID?: string; summary?: boolean; time: { created: number } }
  parts: unknown[]
}

function message(id: string, role: "user" | "assistant", time: number, parentID?: string): Message {
  return { info: { id, role, parentID, time: { created: time } }, parts: [] }
}

function mockClient(pages: { items: Message[]; cursor?: string }[]) {
  const calls: { before?: string; limit?: number }[] = []
  let idx = 0
  const client = {
    session: {
      messages: async (
        params: { sessionID: string; directory: string; limit: number; before?: string },
        _opts: { throwOnError: boolean; signal?: AbortSignal },
      ) => {
        calls.push({ before: params.before, limit: params.limit })
        const page = pages[idx++]
        if (!page) throw new Error("no more mock pages")
        const headers = new Headers()
        if (page.cursor) headers.set("X-Next-Cursor", page.cursor)
        return {
          data: page.items,
          response: { headers } as Response,
        }
      },
    },
  }
  return { client, calls }
}

describe("fetchMessagePage / cursor fallback", () => {
  it("shows only the latest complete turn and keeps every earlier turn pageable", async () => {
    const items = [
      message("m1", "user", 10),
      message("m2", "assistant", 20, "m1"),
      message("m3", "user", 30),
      message("m4", "assistant", 40, "m3"),
      message("m5", "user", 50),
    ]
    const calls: string[] = []
    const client = {
      session: {
        messages: async (params: { before?: string }) => {
          const cursor = params.before ? JSON.parse(Buffer.from(params.before, "base64url").toString()) : undefined
          calls.push(cursor?.id ?? "tail")
          return {
            data: items.filter((item) => !cursor || item.info.time.created < cursor.time),
            response: new Response(),
          }
        },
      },
    }
    const page = await fetchMessagePage(client as never, {
      sessionID: "s1",
      workspaceDir: "/repo",
      limit: 80,
      tail: true,
    })
    expect(page.items.map((item) => item.info.id)).toEqual(["m3", "m4", "m5"])
    const older = await fetchMessagePage(client as never, {
      sessionID: "s1",
      workspaceDir: "/repo",
      limit: 80,
      before: page.cursor,
    })
    expect([...older.items, ...page.items]).toEqual(items)
    expect(calls).toEqual(["tail", "m3"])
  })

  it("returns complete recent turns without waiting for older pages on a cold load", async () => {
    const { client, calls } = mockClient([
      {
        items: [message("m2", "assistant", 30, "m1"), message("m3", "user", 30), message("m4", "assistant", 30, "m3")],
        cursor: "c1",
      },
      { items: [message("m1", "user", 10), message("m2", "assistant", 30, "m1")] },
    ])
    const page = await fetchMessagePage(client as never, {
      sessionID: "s1",
      workspaceDir: "/repo",
      limit: 3,
      tail: true,
    })

    expect(calls).toHaveLength(1)
    expect(page.items.map((item) => item.info.id)).toEqual(["m3", "m4"])
    expect(JSON.parse(Buffer.from(page.cursor!, "base64url").toString())).toEqual({ id: "m3", time: 30 })

    const older = await fetchMessagePage(client as never, {
      sessionID: "s1",
      workspaceDir: "/repo",
      limit: 3,
      before: page.cursor,
    })
    expect([...older.items, ...page.items].map((item) => item.info.id)).toEqual(["m1", "m2", "m3", "m4"])
    expect(calls.at(1)?.before).toBe(page.cursor)
  })

  it("does not trim replies interleaved with queued prompts whose parent is missing", async () => {
    const { client, calls } = mockClient([
      {
        items: [message("m2", "assistant", 20, "m1"), message("m3", "user", 30), message("m4", "assistant", 40, "m1")],
        cursor: "c1",
      },
      { items: [message("m1", "user", 10)] },
    ])
    const page = await fetchMessagePage(client as never, {
      sessionID: "s1",
      workspaceDir: "/repo",
      limit: 3,
      tail: true,
    })
    expect(calls).toHaveLength(2)
    expect(page.items.map((item) => item.info.id)).toEqual(["m1", "m2", "m3", "m4"])
  })

  it("retains a compaction summary together with its compaction parent", async () => {
    const parent = message("m3", "user", 30)
    parent.parts = [{ type: "compaction", auto: true }]
    const summary = message("m4", "assistant", 40, "m3")
    summary.info.summary = true
    const { client, calls } = mockClient([
      { items: [message("m2", "assistant", 20, "m1"), parent, summary], cursor: "c1" },
    ])
    const page = await fetchMessagePage(client as never, {
      sessionID: "s1",
      workspaceDir: "/repo",
      limit: 3,
      tail: true,
    })
    expect(calls).toHaveLength(1)
    expect(page.items).toEqual([parent, summary])
  })

  it("still fills a cold page containing only a partial turn and queued prompts", async () => {
    const { client, calls } = mockClient([
      { items: [message("m2", "assistant", 20), message("m3", "user", 30)], cursor: "c1" },
      { items: [message("m1", "user", 10)] },
    ])
    const page = await fetchMessagePage(client as never, {
      sessionID: "s1",
      workspaceDir: "/repo",
      limit: 2,
      tail: true,
    })
    expect(calls).toHaveLength(2)
    expect(page.items.map((item) => item.info.id)).toEqual(["m1", "m2", "m3"])
    expect(page.cursor).toBeUndefined()
  })

  it("does not trim full-history exports even when tail is requested", async () => {
    const items = [message("m1", "assistant", 10), message("m2", "user", 20), message("m3", "assistant", 30)]
    const { client } = mockClient([{ items }])
    const page = await fetchMessagePage(client as never, {
      sessionID: "s1",
      workspaceDir: "/repo",
      limit: 0,
      tail: true,
    })
    expect(page.items).toEqual(items)
    expect(page.cursor).toBeUndefined()
  })

  it("returns server cursor when X-Next-Cursor header is present", async () => {
    const { client } = mockClient([
      {
        items: [message("m1", "user", 1), message("m2", "assistant", 2), message("m3", "user", 3)],
        cursor: "server-cursor-abc",
      },
    ])
    const page = await fetchMessagePage(client as never, {
      sessionID: "s1",
      workspaceDir: "/repo",
      limit: 3,
    })
    expect(page.cursor).toBe("server-cursor-abc")
  })

  it("synthesizes a cursor when server omits X-Next-Cursor but page is full (header stripped by proxy / missing permission)", async () => {
    // Regression: if a proxy or auth layer strips X-Next-Cursor, the webview
    // loses access to older messages even when they exist. When the response
    // fills the requested limit, derive a cursor from the oldest item so the
    // "load earlier" path keeps working.
    const { client } = mockClient([
      {
        items: [
          message("m1", "user", 10),
          message("m2", "assistant", 20),
          message("m3", "user", 30),
          message("m4", "assistant", 40),
        ],
        // Intentionally no cursor — simulating a stripped header.
      },
    ])
    const page = await fetchMessagePage(client as never, {
      sessionID: "s1",
      workspaceDir: "/repo",
      limit: 4,
    })
    expect(page.cursor).toBeDefined()
    // Cursor must be a base64url-encoded { id, time } of the oldest item so
    // the server's before parser accepts it on the next request.
    const decoded = JSON.parse(Buffer.from(page.cursor!, "base64url").toString("utf8"))
    expect(decoded).toEqual({ id: "m1", time: 10 })
  })

  it("leaves cursor undefined when server omits header AND page is not full (truly no more)", async () => {
    const { client } = mockClient([
      {
        items: [message("m1", "user", 10), message("m2", "assistant", 20)],
      },
    ])
    const page = await fetchMessagePage(client as never, {
      sessionID: "s1",
      workspaceDir: "/repo",
      limit: 80,
    })
    expect(page.cursor).toBeUndefined()
  })

  it("synthesized cursor round-trips through the server's before parameter", async () => {
    // First page: server strips header, items fill limit -> cursor synthesized.
    // Next page request uses that cursor and returns more items.
    const { client, calls } = mockClient([
      {
        items: [message("m3", "user", 30), message("m4", "assistant", 40)],
      },
      {
        items: [message("m1", "user", 10), message("m2", "assistant", 20)],
      },
    ])
    const first = await fetchMessagePage(client as never, {
      sessionID: "s1",
      workspaceDir: "/repo",
      limit: 2,
    })
    expect(first.cursor).toBeDefined()

    await fetchMessagePage(client as never, {
      sessionID: "s1",
      workspaceDir: "/repo",
      limit: 2,
      before: first.cursor,
    })
    expect(calls[1]?.before).toBe(first.cursor)
  })

  it("keeps all fetched older messages when filling a partial assistant turn", async () => {
    const { client, calls } = mockClient([
      {
        items: [message("m4", "assistant", 40), message("m5", "user", 50)],
        cursor: "c1",
      },
      {
        items: [message("m1", "user", 10), message("m2", "assistant", 20), message("m3", "user", 30)],
        cursor: "c2",
      },
    ])

    const page = await fetchMessagePage(client as never, {
      sessionID: "s1",
      workspaceDir: "/repo",
      limit: 3,
    })

    expect(calls.map((call) => call.before)).toEqual([undefined, "c1"])
    expect(page.items.map((item) => item.info.id)).toEqual(["m1", "m2", "m3", "m4", "m5"])
    expect(page.cursor).toBe("c2")
  })

  it("continues fetching until a partial assistant turn reaches the first user message", async () => {
    const { client, calls } = mockClient([
      {
        items: [message("m4", "assistant", 40), message("m5", "user", 50)],
        cursor: "c1",
      },
      {
        items: [message("m2", "assistant", 20), message("m3", "user", 30)],
        cursor: "c2",
      },
      {
        items: [message("m1", "user", 10)],
      },
    ])

    const page = await fetchMessagePage(client as never, {
      sessionID: "s1",
      workspaceDir: "/repo",
      limit: 2,
    })

    expect(calls.map((call) => call.before)).toEqual([undefined, "c1", "c2"])
    expect(page.items.map((item) => item.info.id)).toEqual(["m1", "m2", "m3", "m4", "m5"])
    expect(page.cursor).toBeUndefined()
  })

  it("bounds assistant turn filling when older pages never reach a user message", async () => {
    const { client, calls } = mockClient([
      {
        items: [message("m5", "assistant", 50), message("m6", "assistant", 60)],
        cursor: "c1",
      },
      {
        items: [message("m3", "assistant", 30), message("m4", "assistant", 40)],
        cursor: "c2",
      },
      {
        items: [message("m1", "assistant", 10), message("m2", "assistant", 20)],
        cursor: "c3",
      },
      {
        items: [message("m0", "user", 0)],
      },
    ])

    const page = await fetchMessagePage(client as never, {
      sessionID: "s1",
      workspaceDir: "/repo",
      limit: 2,
    })

    expect(calls.map((call) => call.before)).toEqual([undefined, "c1", "c2"])
    expect(page.items.map((item) => item.info.id)).toEqual(["m1", "m2", "m3", "m4", "m5", "m6"])
    expect(page.cursor).toBe("c3")
  })
})

describe("boundMessagePage", () => {
  function sized(id: string, text: string) {
    const item = message(id, "assistant", 10)
    item.parts = [{ id: `prt_${id}`, type: "text", text }]
    return item
  }

  it("keeps the whole page and the original cursor within the byte budget", () => {
    const items = [sized("m1", "one"), sized("m2", "two")]
    expect(boundMessagePage({ items, cursor: "server", maxCharacters: 100_000 })).toEqual({
      items,
      cursor: "server",
    })
  })

  it("drops oldest messages and rewrites the cursor so omitted messages remain pageable", () => {
    const items = [sized("m1", "x".repeat(400)), sized("m2", "y".repeat(400)), sized("m3", "z".repeat(400))]
    const size = (item: (typeof items)[number]) => JSON.stringify(item).length
    const bounded = boundMessagePage({
      items,
      cursor: "server-cursor",
      maxCharacters: size(items[1]!) + size(items[2]!) + 1,
    })

    expect(bounded.items.map((item) => item.info.id)).toEqual(["m2", "m3"])
    expect(JSON.parse(Buffer.from(bounded.cursor!, "base64url").toString("utf8"))).toEqual({
      id: "m2",
      time: 10,
    })
  })

  it("always retains the newest message even when it alone exceeds the budget", () => {
    const items = [sized("m1", "old"), sized("m2", "x".repeat(10_000))]
    const bounded = boundMessagePage({ items, maxCharacters: 1 })
    expect(bounded.items.map((item) => item.info.id)).toEqual(["m2"])
    expect(JSON.parse(Buffer.from(bounded.cursor!, "base64url").toString("utf8")).id).toBe("m2")
  })

  it("applies the budget to fetched pages without affecting full-history exports", async () => {
    const items = [message("m1", "user", 10), message("m2", "assistant", 20)]
    const { client } = mockClient([{ items }, { items }])
    const bounded = await fetchMessagePage(client as never, {
      sessionID: "s1",
      workspaceDir: "/repo",
      limit: 2,
      maxCharacters: 1,
    })
    expect(bounded.items.map((item) => item.info.id)).toEqual(["m2"])
    expect(bounded.cursor).toBeDefined()

    const full = await fetchMessagePage(client as never, {
      sessionID: "s1",
      workspaceDir: "/repo",
      limit: 0,
      maxCharacters: 1,
    })
    expect(full.items.map((item) => item.info.id)).toEqual(["m1", "m2"])
  })
})

describe("boundMessageParts", () => {
  const parts = Array.from({ length: 10 }, (_, index) => ({ id: `p${index}`, text: `${index}` }))

  it("keeps the newest parts up to the count limit", () => {
    expect(boundMessageParts(parts, { maxParts: 3, maxCharacters: Number.POSITIVE_INFINITY })).toEqual({
      parts: parts.slice(-3),
      omitted: 7,
    })
  })

  it("stops before the first older part that exceeds the character budget", () => {
    const sized = [
      { id: "old", text: "x".repeat(100) },
      { id: "new", text: "y".repeat(20) },
    ]
    const newestSize = JSON.stringify(sized[1]).length
    const bounded = boundMessageParts(sized, { maxParts: 10, maxCharacters: newestSize })
    expect(bounded).toEqual({ parts: [sized[1]], omitted: 1 })
  })

  it("omits every part when even the newest exceeds the character budget", () => {
    const bounded = boundMessageParts(parts, { maxParts: 10, maxCharacters: 1 })
    expect(bounded).toEqual({ parts: [], omitted: parts.length })
  })

  it("returns all parts without an omission count within both limits", () => {
    expect(boundMessageParts(parts, { maxParts: 10, maxCharacters: 100_000 })).toEqual({ parts, omitted: 0 })
  })

  it("measures transformed parts so stripped metadata cannot hide a large edit", () => {
    const raw = [
      { id: "old", before: "x".repeat(100_000) },
      { id: "new", before: "y".repeat(100_000) },
    ]
    const bounded = boundMessageParts(raw, {
      maxCharacters: 100,
      transform: (part) => ({ id: part.id }),
    })

    expect(bounded).toEqual({ parts: [{ id: "old" }, { id: "new" }], omitted: 0 })
  })
})

describe("fetchMessageJSON", () => {
  it("requests the complete message from its owning session and formats the result", async () => {
    let request: Record<string, unknown> | undefined
    const full = { info: { id: "m1" }, parts: [{ id: "p1", text: "complete" }] }
    const client = {
      session: {
        message: async (params: Record<string, unknown>, options: Record<string, unknown>) => {
          request = { params, options }
          return { data: full }
        },
      },
    }

    const content = await fetchMessageJSON(client as never, {
      sessionID: "s1",
      messageID: "m1",
      workspaceDir: "/repo",
    })

    expect(request).toEqual({
      params: { sessionID: "s1", messageID: "m1", directory: "/repo" },
      options: { throwOnError: true },
    })
    expect(content).toBe(JSON.stringify(full, null, 2))
  })
})
