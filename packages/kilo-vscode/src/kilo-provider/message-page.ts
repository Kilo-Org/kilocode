import type { KiloClient } from "@kilocode/sdk/v2/client"
import { retry } from "../services/cli-backend/retry"

export const MESSAGE_PAGE_LIMIT = 80

export const MESSAGE_PAGE_MAX_CHARACTERS = 2_000_000

export const MESSAGE_PART_COUNT_LIMIT = 128

export const MESSAGE_PARTS_CHARACTER_LIMIT = 100_000

// Bound assistant-boundary backfill so corrupt histories cannot load an entire session.
const FILL_LIMIT = 2

type PageEntry = { id: string; time: { created: number } }
type PageMessage = { info: PageEntry }

function boundPage<T>(input: { items: T[]; cursor?: string; maxCharacters: number; oldest: (item: T) => PageEntry }): {
  items: T[]
  cursor?: string
} {
  if (input.items.length < 2) return { items: input.items, cursor: input.cursor }

  const serializedSize = (value: T) => JSON.stringify(value)?.length ?? 0
  let start = input.items.length - 1
  let size = serializedSize(input.items[start]!)
  for (let index = start - 1; index >= 0; index--) {
    const next = size + serializedSize(input.items[index]!)
    if (next > input.maxCharacters) break
    size = next
    start = index
  }

  if (start === 0) return { items: input.items, cursor: input.cursor }
  return { items: input.items.slice(start), cursor: synthesizeCursor(input.oldest(input.items[start]!)) }
}

export function boundMessagePage<T extends PageMessage>(input: {
  items: T[]
  cursor?: string
  maxCharacters: number
}): { items: T[]; cursor?: string } {
  return boundPage({ ...input, oldest: (item) => item.info })
}

export function boundMessageEntries<T extends PageEntry>(input: {
  items: T[]
  cursor?: string
  maxCharacters: number
}): { items: T[]; cursor?: string } {
  return boundPage({ ...input, oldest: (item) => item })
}

/**
 * Build the same base64url-encoded cursor format the server emits so a
 * synthesized cursor round-trips through `session.messages({ before })`.
 * Server contract: `{ id, time }` JSON → base64url. See MessageV2.cursor.
 */
function synthesizeCursor(oldest: PageEntry): string {
  const payload = JSON.stringify({ id: oldest.id, time: oldest.time.created })
  return Buffer.from(payload, "utf8").toString("base64url")
}

export function boundMessageParts<T, R = T>(
  parts: T[],
  options: { maxCharacters?: number; maxParts?: number; transform?: (part: T) => R } = {},
): { parts: R[]; omitted: number } {
  const maxCharacters = options.maxCharacters ?? MESSAGE_PARTS_CHARACTER_LIMIT
  const maxParts = options.maxParts ?? MESSAGE_PART_COUNT_LIMIT
  let start = parts.length
  let count = 0
  let size = 0
  const kept: R[] = []
  for (let index = parts.length - 1; index >= 0 && count < maxParts; index--) {
    const part = parts[index]!
    const value = options.transform ? options.transform(part) : (part as unknown as R)
    const next = size + (JSON.stringify(value)?.length ?? 0)
    if (next > maxCharacters) break
    size = next
    count++
    start = index
    kept.push(value)
  }
  return { parts: kept.reverse(), omitted: start }
}

export async function fetchMessageJSON(
  client: KiloClient,
  input: { sessionID: string; messageID: string; workspaceDir: string },
) {
  const result = await retry(() =>
    client.session.message(
      { sessionID: input.sessionID, messageID: input.messageID, directory: input.workspaceDir },
      { throwOnError: true },
    ),
  )
  return JSON.stringify(result.data, null, 2)
}

export async function fetchMessagePage(
  client: KiloClient,
  input: {
    sessionID: string
    workspaceDir: string
    limit: number
    before?: string
    signal?: AbortSignal
    tail?: boolean | (() => Promise<boolean>)
    maxCharacters?: number
  },
) {
  // limit: 0 is the server contract for "return every message".
  const full = input.limit === 0
  const read = async (before?: string) => {
    const result = await retry(() =>
      client.session.messages(
        { sessionID: input.sessionID, directory: input.workspaceDir, limit: input.limit, before },
        { throwOnError: true, signal: input.signal },
      ),
    )
    // When a proxy/auth gateway strips X-Next-Cursor but the response fills
    // the requested limit, synthesize a cursor from the oldest item so the
    // "load earlier" path keeps working. Risk of one extra empty request is
    // preferable to silently hiding older history. Never synthesize for
    // full loads — those return everything by contract.
    const items = result.data
    const header = result.response.headers.get("X-Next-Cursor")
    const cursor = full
      ? undefined
      : (header ?? (items.length >= input.limit && items[0] ? synthesizeCursor(items[0].info) : undefined))
    return { items, cursor }
  }

  const fill = async (page: Awaited<ReturnType<typeof read>>, depth = 0): Promise<Awaited<ReturnType<typeof read>>> => {
    if (input.tail && !full && !input.before) {
      for (let index = page.items.length - 1; index > 0; index--) {
        const first = page.items.at(index)
        if (first?.info.role !== "user") continue
        const items = page.items.slice(index)
        const parents = new Set(items.filter((item) => item.info.role === "user").map((item) => item.info.id))
        const replies = items.map((item) => item.info).filter((info) => info.role === "assistant")
        // Show the newest complete turn first. Queued prompts and compaction
        // replies must still retain every reply's actual parent.
        if (!replies.length || !replies.every((info) => parents.has(info.parentID))) continue
        if ((await (typeof input.tail === "function" ? input.tail() : input.tail)) && !input.signal?.aborted) {
          return { items, cursor: synthesizeCursor(first.info) }
        }
        break
      }
    }
    if (page.items[0]?.info.role !== "assistant") return page
    if (depth >= FILL_LIMIT) return page
    if (!page.cursor || input.signal?.aborted) return page
    const next = await read(page.cursor)
    const items = [...next.items, ...page.items]
    return fill({ items, cursor: next.cursor }, depth + 1)
  }

  const page = await fill(await read(input.before))
  if (full || input.maxCharacters === Number.POSITIVE_INFINITY) return page
  return boundMessagePage({
    items: page.items,
    cursor: page.cursor,
    maxCharacters: input.maxCharacters ?? MESSAGE_PAGE_MAX_CHARACTERS,
  })
}
