import { describe, expect, test } from "bun:test"
import { Effect, Stream } from "effect"
import { HttpServerResponse } from "effect/unstable/http"
import { KiloCloseStream } from "../../../src/kilocode/session/close-stream"
import { createSseClient } from "../../../../sdk/js/src/v2/gen/core/serverSentEvents.gen"

const SESSION = "ses_00000000000000000000000001"
const DIRECTORY = `/cloud-agent/sessions/${SESSION}`
const encoder = new TextEncoder()
const decoder = new TextDecoder("utf-8", { ignoreBOM: true })

const frame = (data: unknown) => `data: ${JSON.stringify(data)}\n\n`
const other = frame({ id: "evt_1", type: "session.updated", properties: { sessionID: SESSION } })
const tail = `event: message\ndata: ${JSON.stringify({ id: "evt_4", type: "server.heartbeat", properties: {} })}\n\n`
const valid = frame({
  id: "evt_3",
  type: "session.turn.close",
  properties: { sessionID: SESSION, reason: "completed", turnId: "msg_start", isAuto: true },
})
const loose = frame({
  id: "evt_2",
  type: "session.turn.close",
  properties: { sessionID: SESSION, reason: "completed", isAuto: "yes", turnId: 42 },
})
const normalized = frame({
  id: "evt_2",
  type: "session.turn.close",
  properties: { sessionID: SESSION, reason: "completed" },
})
const anonymous = frame({ type: "session.turn.close", properties: { sessionID: SESSION, reason: "completed" } })

function bytes(text: string) {
  return encoder.encode(text)
}

function chunks(input: Uint8Array, size: number) {
  return Array.from({ length: Math.ceil(input.length / size) }, (_, index) =>
    input.subarray(index * size, (index + 1) * size),
  )
}

async function collect(input: Uint8Array[], route: "legacy" | "native" = "legacy", limit?: number) {
  return Effect.runPromise(Stream.runCollect(KiloCloseStream.frames(Stream.fromIterable(input), route, limit)))
}

/** Reads output chunks with the SDK's own SSE client, as a downstream client would. */
async function sdk(out: Uint8Array[]) {
  const body = new ReadableStream({
    start(controller) {
      for (const item of out) controller.enqueue(item)
      controller.close()
    },
  })
  const client = createSseClient({
    url: "http://localhost/event",
    fetch: Object.assign(async () => new Response(body, { headers: { "content-type": "text/event-stream" } }), {
      preconnect: fetch.preconnect,
    }),
    sseMaxRetryAttempts: 0,
  })
  const seen: unknown[] = []
  for await (const item of client.stream) seen.push(item)
  return seen
}

/** Counts the SDK's onSseEvent calls when each output chunk arrives as one read. */
async function count(out: Uint8Array[]) {
  const body = new ReadableStream({
    start(controller) {
      for (const item of out) controller.enqueue(item)
      controller.close()
    },
  })
  const seen = { count: 0 }
  const client = createSseClient({
    url: "http://localhost/event",
    fetch: Object.assign(async () => new Response(body, { headers: { "content-type": "text/event-stream" } }), {
      preconnect: fetch.preconnect,
    }),
    sseMaxRetryAttempts: 0,
    onSseEvent: () => {
      seen.count++
    },
  })
  for await (const _ of client.stream) continue
  return seen.count
}

/** Splits the input between the CR and LF of the first CRLF that ends a frame. */
function split(text: string) {
  const at = text.indexOf("\r\n\r\n") + 3
  return [bytes(text.slice(0, at)), bytes(text.slice(at))]
}

async function run(input: Uint8Array[], route: "legacy" | "native" = "legacy", limit?: number) {
  const out = await collect(input, route, limit)
  const all = new Uint8Array(out.reduce((sum, item) => sum + item.length, 0))
  out.reduce((offset, item) => {
    all.set(item, offset)
    return offset + item.length
  }, 0)
  return all
}

describe("KiloCloseStream.frames", () => {
  test("normalizes closes on the stream and forwards other events unchanged", async () => {
    const input = bytes(other + loose + valid + anonymous + tail)
    const expected = other + normalized + valid + tail
    for (const size of [1, 2, 3, 7, 64, input.length]) {
      expect(decoder.decode(await run(chunks(input, size)))).toBe(expected)
    }
  })

  test("forwards non-close frames byte for byte, including CRLF, CR, comments and invalid UTF-8", async () => {
    const raw = [
      bytes(": keep-alive\r\n\r\n"),
      bytes('event: message\rdata: {"type":"session.updated","note":"\\u0041"}\r\r'),
      new Uint8Array([...bytes("data: \\u"), 0xff, 0xfe, ...bytes("\n\n")]),
      bytes('data: {"type":"session.turn.close"\n\n'),
      bytes("\n"),
      bytes('data: {"type":"message.part.updated","properties":{"text":"session.turn.close"}}\n\n'),
    ]
    const input = new Uint8Array(raw.flatMap((item) => [...item]))
    for (const size of [1, 2, 5, input.length]) {
      expect(await run(chunks(input, size))).toEqual(input)
      expect(await run(chunks(input, size), "native")).toEqual(input)
    }
  })

  test("drops a trailing incomplete close and forwards any other trailing bytes", async () => {
    const partial = loose.slice(0, -1)
    expect(decoder.decode(await run([bytes(other + partial)]))).toBe(other)
    expect(decoder.decode(await run([bytes(other + 'data: {"type":"x"}\r')]))).toBe(other + 'data: {"type":"x"}\r')
    expect(decoder.decode(await run([bytes("data: {}\r"), bytes("\r")]))).toBe("data: {}\r\r")
  })

  test("emits each complete frame while the stream stays open", async () => {
    const input = Stream.fromIterable([bytes(other), bytes(loose.slice(0, 10)), bytes(loose.slice(10) + valid)])
    const seen = await Effect.runPromise(
      Stream.runCollect(KiloCloseStream.frames(input.pipe(Stream.concat(Stream.never)), "legacy").pipe(Stream.take(3))),
    )
    expect(seen.map((item) => decoder.decode(item))).toEqual([other, normalized, valid])
  })

  test("forwards a frame ending in CR CR without waiting for another upstream byte", async () => {
    const text = valid.replace("\n\n", "\r\r")
    const cut = KiloCloseStream.cutter()
    expect(cut.push(bytes(text)).map((item) => decoder.decode(item.bytes))).toEqual([text])
    // The LF of a split CRLF belongs to the frame before it and is never a blank line of its own.
    expect(cut.push(bytes("\n" + other))).toEqual([
      { bytes: bytes("\n"), first: false, lf: true },
      { bytes: bytes(other), first: false, lf: false },
    ])
    expect(cut.held()).toBe(0)

    const input = Stream.fromIterable([bytes(text)]).pipe(Stream.concat(Stream.never))
    const seen = await Effect.runPromise(
      Stream.runCollect(KiloCloseStream.frames(input, "legacy").pipe(Stream.take(1))).pipe(Effect.timeout("2 seconds")),
    )
    // The legacy route rebuilds the close, so it comes back with LF line endings.
    expect(seen.map((item) => decoder.decode(item))).toEqual([valid])
  })
})

describe("KiloCloseStream frame budget", () => {
  test("ends at the first oversized event and the SDK reconnects with the last complete id", async () => {
    const prefix = "id: 1\n" + other + "id: 2\n" + valid
    const big = "id: 3\ndata: " + "x".repeat(1024 * 1024) + "\n\n"
    const text = prefix + big + tail
    for (const list of [[bytes(text)], chunks(bytes(text), 4096)]) {
      const ids: (string | null)[] = []
      const seen: unknown[] = []
      const client = createSseClient({
        url: "http://localhost/event",
        fetch: Object.assign(
          async (input: RequestInfo | URL) => {
            ids.push(new Request(input).headers.get("last-event-id"))
            if (ids.length > 1) return new Response("")
            const stream = KiloCloseStream.frames(Stream.fromIterable(list), "native")
            return new Response(Stream.toReadableStream(stream))
          },
          { preconnect: fetch.preconnect },
        ),
        sseMaxRetryAttempts: 2,
        sseDefaultRetryDelay: 0,
      })
      for await (const item of client.stream) seen.push(item)
      expect(ids).toEqual([null, "2"])
      expect(seen).toEqual([JSON.parse(other.slice(6)), JSON.parse(valid.slice(6))])
    }
  })

  test("an unterminated frame growing past the budget is dropped and held memory stays bounded", async () => {
    const limit = 1024 * 1024
    const cut = KiloCloseStream.cutter()
    const piece = bytes("data: " + "x".repeat(64 * 1024 - 6))
    const seen = Array.from({ length: 48 }, (_, index) => {
      const out = cut.push(index === 0 ? piece : piece.map(() => 120))
      expect(cut.held()).toBeLessThanOrEqual(limit)
      return out.length
    })
    expect(seen.every((count) => count === 0)).toBe(true)
    expect(cut.held()).toBe(0)
    expect(cut.copied()).toBeLessThanOrEqual(3 * limit)
    expect(cut.push(bytes("\n\n" + other))).toEqual([])
    expect(cut.rest()).toBeUndefined()
    const input = Stream.make(...Array.from({ length: 17 }, () => piece)).pipe(Stream.concat(Stream.never))
    const error = await Effect.runPromise(
      Stream.runDrain(KiloCloseStream.frames(input, "legacy")).pipe(Effect.flip, Effect.timeout("1 second")),
    )
    expect(error.message).toBe("dropped SSE frame over the size limit")
  })

  test("10,000 one-byte chunks run in linear time", async () => {
    const text =
      loose + `data: ${JSON.stringify({ type: "session.updated", pad: "y".repeat(10_000 - loose.length - 40) })}\n\n`
    const input = bytes(text)
    const cut = KiloCloseStream.cutter()
    const out = chunks(input, 1).flatMap((item) => cut.push(item))
    expect(input.length).toBeGreaterThanOrEqual(9_900)
    expect(out.map((item) => decoder.decode(item.bytes)).join("")).toBe(text)
    expect(cut.copied()).toBeLessThanOrEqual(4 * input.length)

    const start = performance.now()
    expect(decoder.decode(await run(chunks(input, 1)))).toBe(normalized + text.slice(loose.length))
    expect(performance.now() - start).toBeLessThan(5_000)
  })

  test("one chunk containing many complete frames", async () => {
    const list = Array.from({ length: 5_000 }, (_, index) => [other, loose, valid, anonymous][index % 4])
    const input = bytes(list.join(""))
    const cut = KiloCloseStream.cutter()
    const out = cut.push(input)
    expect(out.length).toBe(5_000)
    expect(cut.held()).toBe(0)
    expect(cut.copied()).toBe(0)
    const expected = list.flatMap((item) => (item === anonymous ? [] : [item === loose ? normalized : item])).join("")
    expect(decoder.decode(await run([input]))).toBe(expected)
  })
})

describe("KiloCloseStream parser agreement", () => {
  test("strips a byte order mark once, at the start of the stream", async () => {
    // The mark alone is not line content, so the first line is blank and ends the first frame.
    const cut = KiloCloseStream.cutter()
    expect(cut.push(bytes("\uFEFF"))).toEqual([])
    expect(cut.push(bytes("\n" + other)).map((item) => [decoder.decode(item.bytes), item.first])).toEqual([
      ["\uFEFF\n", true],
      [other, false],
    ])

    const first = bytes("\uFEFF" + loose)
    for (const size of [1, 2, first.length]) {
      expect(decoder.decode(await run(chunks(first, size)))).toBe(normalized)
    }

    // A later mark is line content: the SDK reads no data line there, so the frame is forwarded unchanged.
    const later = bytes(other + "\uFEFF" + loose)
    expect(await run([later])).toEqual(later)
    // A partial mark at the start is content too.
    const partial = new Uint8Array([0xef, 0xbb, ...bytes("\n" + other)])
    expect(KiloCloseStream.cutter().push(partial).length).toBe(1)
  })

  test("the SDK never reads a close the normalizer ignored after the first input frame is dropped", async () => {
    // A mark after the start of the input is line content to the normalizer, so this close is not a data line.
    const marked = bytes("\uFEFF" + loose)
    // The first frame starts the stream with its own mark, which both sides strip, so the close is normalized.
    expect(await sdk(await collect([bytes("\uFEFF" + loose)]))).toEqual([JSON.parse(normalized.slice(6))])

    const rejected = await collect([bytes(anonymous), marked])
    expect(await sdk(rejected)).toEqual([])
    expect(decoder.decode(await run([bytes(anonymous), marked]))).toBe("\n\uFEFF" + loose)

    const native = frame({ type: "session.turn.close", properties: { sessionID: SESSION, reason: "done" } })
    expect(await sdk(await collect([bytes(native), marked], "native"))).toEqual([])

    // Only the first output bytes need the guard.
    expect(decoder.decode(await run([bytes(anonymous + other), marked]))).toBe(other + "\uFEFF" + loose)
  })

  test("chooses the envelope shape by route, reading an object payload first on the native route", async () => {
    const wrapped = frame({ payload: JSON.parse(loose.slice(6)) })
    expect(decoder.decode(await run([bytes(wrapped)]))).toBe(wrapped)

    const close = { type: "session.turn.close", properties: { sessionID: SESSION, reason: "completed", isAuto: "yes" } }
    const kept = { type: "session.turn.close", properties: { sessionID: SESSION, reason: "completed" } }
    expect(decoder.decode(await run([bytes(frame({ payload: close }))], "native"))).toBe(frame({ payload: kept }))
    expect(decoder.decode(await run([bytes(frame({ type: close.type, payload: close }))], "native"))).toBe(
      frame({ type: close.type, payload: kept }),
    )
    // An envelope's own type never overrides the selected object.
    const wrappedClose = frame({ type: "session.updated", payload: close })
    expect(decoder.decode(await run([bytes(wrappedClose)], "native"))).toBe(
      frame({ type: "session.updated", payload: kept }),
    )
    const outer = frame({ type: close.type, payload: { type: "session.updated", properties: {} } })
    expect(decoder.decode(await run([bytes(outer)], "native"))).toBe(outer)
    const plain = frame({ type: "session.updated", payload: { type: "session.status", properties: {} } })
    expect(decoder.decode(await run([bytes(plain)], "native"))).toBe(plain)
  })

  test("strips all leading whitespace after data:, as the SDK does", async () => {
    const text = loose.replace("data: ", "data:\u00a0\t ")
    expect(decoder.decode(await run([bytes(text)]))).toBe(normalized)
    const spaced = anonymous.replace("data: ", "data:\u00a0")
    expect(decoder.decode(await run([bytes(spaced)]))).toBe("")
  })

  test("a rejected close keeps its id, retry, event and comment lines and drops only the data", async () => {
    const text = `id: 7\r\nretry: 1000\r\n: note\r\nevent: message\r\n${anonymous}`
    expect(decoder.decode(await run(chunks(bytes(text), 3)))).toBe("id: 7\nretry: 1000\n: note\nevent: message\n\n")
    expect(decoder.decode(await run([bytes(anonymous + other)]))).toBe(other)
  })
})

describe("KiloCloseStream native route", () => {
  // Cloud's native projection (toNativePublicEvent): `{ type, properties }` with the public directory and no event ID,
  // sent bare on a session feed or inside the global envelope's `payload`.
  const close = (properties: Record<string, unknown>) => ({
    type: "session.turn.close",
    properties: { ...properties, sessionID: SESSION, directory: DIRECTORY },
  })

  test("keeps native closes without an event ID and drops only invalid attribution fields", async () => {
    const good = frame(close({ reason: "completed", turnId: "msg_start", isAuto: false, error: { name: "x" } }))
    const bare = frame(
      close({
        reason: "completed",
        turnId: 42,
        isAuto: "yes",
        parentID: 7,
        requestedModel: { providerID: "kilo", modelID: "m", variant: "" },
      }),
    )
    const wrapped = frame({
      directory: DIRECTORY,
      payload: { ...close({ reason: "error", continuationIds: ["bad"] }), id: 9 },
    })
    const invalid = frame(close({ reason: "done" }))
    const input = bytes(other + good + bare + wrapped + invalid + tail)
    for (const size of [1, 5, input.length]) {
      expect(decoder.decode(await run(chunks(input, size), "native"))).toBe(
        other +
          good +
          frame({
            type: "session.turn.close",
            properties: {
              reason: "completed",
              requestedModel: { providerID: "kilo", modelID: "m" },
              sessionID: SESSION,
              directory: DIRECTORY,
            },
          }) +
          frame({
            directory: DIRECTORY,
            payload: {
              type: "session.turn.close",
              properties: { reason: "error", sessionID: SESSION, directory: DIRECTORY },
            },
          }) +
          tail,
      )
    }
    // The legacy route still requires a string event ID.
    expect(decoder.decode(await run([bytes(good)]))).toBe("")
  })

  test("keeps the exact bytes of a valid native close whatever its field order or spacing", async () => {
    const text =
      `data: {  "properties" : { "reason":"completed", "requestedModel" : { "variant": "high", "modelID":"m", ` +
      `"providerID" : "kilo" }, "isAuto": true, "sessionID": "${SESSION}", "directory": "${DIRECTORY}" },` +
      ` "type": "session.turn.close" }\r\n\r\n`
    const input = bytes(text)
    for (const size of [1, input.length]) expect(await run(chunks(input, size), "native")).toEqual(input)
  })
})

describe("KiloCloseStream media type", () => {
  const close = frame({ id: "evt_1", type: "session.turn.close", properties: { sessionID: SESSION, reason: "x" } })
  const body = async (type: string) => {
    const res = HttpServerResponse.stream(Stream.make(bytes(close)), { contentType: type })
    const out = KiloCloseStream.response(res, "legacy").body
    if (out._tag !== "Stream") throw new Error("expected a stream body")
    return decoder.decode(
      (await Effect.runPromise(Stream.runCollect(out.stream))).reduce(
        (all, item) => new Uint8Array([...all, ...item]),
        new Uint8Array(),
      ),
    )
  }

  test("compares the Content-Type essence to text/event-stream case-insensitively", async () => {
    expect(KiloCloseStream.sse("text/event-stream")).toBe(true)
    expect(KiloCloseStream.sse("text/event-stream; charset=utf-8")).toBe(true)
    expect(KiloCloseStream.sse(" Text/Event-Stream ;charset=utf-8")).toBe(true)
    expect(KiloCloseStream.sse("text/event-streamx")).toBe(false)
    expect(KiloCloseStream.sse("text/event-stream-x; a=b")).toBe(false)
    expect(KiloCloseStream.sse(undefined)).toBe(false)
    expect(await body("text/event-stream; charset=utf-8")).toBe("")
    expect(await body("Text/Event-Stream")).toBe("")
    expect(await body("text/event-streamx")).toBe(close)
    const raw = HttpServerResponse.raw(close, { contentType: "text/event-stream" })
    expect(KiloCloseStream.response(raw, "legacy")).toBe(raw)
  })
})

describe("KiloCloseStream CRLF separators", () => {
  const LIMIT = 1024 * 1024
  const crlf = (text: string) => text.replace(/\n/g, "\r\n")
  const small = crlf(other)
  // A data frame whose bytes up to its last terminator byte total `size`.
  const pad = (size: number, end: string) => {
    const head = 'data: {"type":"session.updated","pad":"'
    const tail = '"}' + end
    const counted = end === "\r\n\r\n" ? tail.length - 1 : tail.length
    return head + "x".repeat(size - head.length - counted) + tail
  }

  test("keeps both bytes of a CRLF separator in hand with the frame that ends there", () => {
    const cut = KiloCloseStream.cutter()
    expect(cut.push(bytes(small + other)).map((item) => decoder.decode(item.bytes))).toEqual([small, other])
    expect(cut.held()).toBe(0)
  })

  test("a 1,048,576-byte frame after a small CRLF event passes", async () => {
    const big = pad(LIMIT, "\n\n")
    expect(bytes(big).length).toBe(LIMIT)
    const input = small + big
    for (const list of [[bytes(input)], split(input)]) {
      expect(decoder.decode(await run(list, "native"))).toBe(input)
    }
  })

  test("the LF completing a CRLF is not counted: 1,048,576 counted bytes pass, 1,048,577 are dropped whole", async () => {
    const close = (size: number) => {
      const head = `data: {"type":"session.turn.close","properties":{"sessionID":"${SESSION}","reason":"completed","pad":"`
      const tail = '"}}\r\n\r\n'
      return head + "x".repeat(size - head.length - tail.length + 1) + tail
    }
    const fits = close(LIMIT)
    const over = close(LIMIT + 1)
    expect(bytes(fits).length).toBe(LIMIT + 1)
    expect(bytes(over).length).toBe(LIMIT + 2)
    for (const list of [[bytes(fits + other)], split(fits + other)]) {
      expect(decoder.decode(await run(list, "native"))).toBe(fits + other)
    }
    for (const list of [[bytes(over + other)], split(over + other), chunks(bytes(over + other), 4096)]) {
      const seen: Uint8Array[] = []
      const error = await Effect.runPromise(
        KiloCloseStream.frames(Stream.fromIterable(list), "native").pipe(
          Stream.runForEach((item) => Effect.sync(() => seen.push(item))),
          Effect.flip,
        ),
      )
      expect(error.message).toBe("dropped SSE frame over the size limit")
      expect(seen.every((item) => item.byteLength === 0)).toBe(true)
    }
  })

  test("a CR and LF split between reads count as one line ending only in the checker", async () => {
    const input = [bytes("data: 1\r"), bytes("\ndata: 2\n\n")]
    expect(await sdk(input)).toEqual([1, 2])
    const checked = await collect(input, "native")
    expect(checked).toEqual([bytes("data: 1\r\ndata: 2\n\n")])
    expect(await sdk(checked)).toEqual(["1\n2"])
  })

  test("the LF after a cut at CR goes with its frame only when that frame was forwarded unchanged", async () => {
    const kept = crlf(valid)
    const rejected = frame({ type: "session.turn.close", properties: { sessionID: SESSION, reason: "done" } })
    const rewritten = crlf(loose)
    const cases = [
      // An unchanged close keeps its exact CRLF bytes when the next close is rejected or rewritten.
      { input: kept + rejected, route: "native", expected: kept },
      { input: kept + rewritten, route: "native", expected: kept + normalized },
      // A rewritten close already ends its own separator, so the LF is dropped.
      { input: rewritten + other, route: "native", expected: normalized + other },
      // A rejected close with no other lines drops its LF too.
      { input: crlf(anonymous) + other, route: "legacy", expected: other },
    ] as const
    for (const item of cases) {
      for (const list of [[bytes(item.input)], split(item.input), chunks(bytes(item.input), 1)]) {
        expect(decoder.decode(await run(list, item.route))).toBe(item.expected)
      }
    }
  })

  test("one read holding a CRLF yields the same SDK event count as the unsplit input", async () => {
    const input = bytes(small + crlf(valid) + crlf(tail) + small)
    const expected = await count([input])
    expect(expected).toBe(4)
    for (const size of [input.length, 64, 7, 3]) {
      const list = chunks(input, size)
      // A CR and LF split across reads is the SDK's own line-ending difference; only reads holding both bytes count here.
      if (list.some((item, at) => item.at(-1) === 13 && list[at + 1]?.[0] === 10)) continue
      expect(await count(await collect(list, "native"))).toBe(expected)
    }
  })
})

describe("KiloCloseStream first frame and end of stream", () => {
  test("keeps no view of the first chunk once its first frame is classified", async () => {
    const event = `data: ${JSON.stringify({ type: "session.updated", properties: { sessionID: SESSION } })}\n\n`
    expect(bytes(event).length).toBe(94)
    const cut = KiloCloseStream.cutter()
    const ref = (() => {
      const chunk = new Uint8Array(1024 * 1024)
      chunk.set(bytes(event))
      chunk.fill(120, 94)
      chunk.set(bytes("\n\n"), chunk.length - 2)
      const out = cut.push(chunk)
      expect(out.map((item) => item.first)).toEqual([true, false])
      expect(decoder.decode(out.at(0)?.bytes)).toBe(event)
      return new WeakRef(chunk.buffer)
    })()
    Bun.gc(true)
    await Bun.sleep(0)
    Bun.gc(true)
    expect(ref.deref()).toBeUndefined()
    expect(cut.push(bytes(other)).map((item) => item.first)).toEqual([false])
  })

  test("drops a trailing unterminated close even when normalization would keep its bytes", async () => {
    const close = `data: ${JSON.stringify({ type: "session.turn.close", properties: { sessionID: SESSION, reason: "completed", directory: DIRECTORY } })}\n`
    for (const size of [1, 7, other.length + close.length]) {
      expect(decoder.decode(await run(chunks(bytes(other + close), size), "native"))).toBe(other)
    }
    expect(decoder.decode(await run([bytes(close)], "native"))).toBe("")
    // Other trailing bytes are still forwarded.
    expect(decoder.decode(await run([bytes(other + "data: {}\n")], "native"))).toBe(other + "data: {}\n")
  })
})

describe("KiloCloseStream hosted event name", () => {
  const props = { sessionID: SESSION, reason: "completed", directory: DIRECTORY }
  const named = (data: unknown, name = "session.turn.close") => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`

  test("treats a hosted frame named session.turn.close with no JSON type as a close", async () => {
    const good = named({ properties: props })
    const loose = named({ properties: { ...props, isAuto: "yes", turnId: 42 } })
    const wrapped = named({ directory: DIRECTORY, payload: { properties: { ...props, turnId: 42 } } })
    const invalid = named({ properties: { ...props, reason: "done" } })
    const input = bytes(good + loose + wrapped + invalid + other)
    for (const size of [1, 9, input.length]) {
      expect(decoder.decode(await run(chunks(input, size), "native"))).toBe(
        good +
          named({ properties: props }) +
          named({ directory: DIRECTORY, payload: { properties: props } }) +
          "event: session.turn.close\n\n" +
          other,
      )
    }
    // The legacy route does not read event names.
    expect(await run([bytes(loose)])).toEqual(bytes(loose))
  })

  test("keeps a typed close with a generic, empty or padded name", async () => {
    const raw = { type: "session.turn.close", properties: { ...props, turnId: 42 } }
    const clean = { type: raw.type, properties: props }
    for (const name of ["message", "", " session.updated", "session.updated "]) {
      expect(decoder.decode(await run([bytes(named(raw, name))], "native"))).toBe(named(clean, name))
      expect(decoder.decode(await run([bytes(named({ payload: raw }, name))], "native"))).toBe(
        named({ payload: clean }, name),
      )
    }
  })

  test("only the selected type or an exact explicit event name identifies a close", async () => {
    const nested = { properties: { ...props, type: "session.turn.close", turnId: 42 } }
    for (const text of [
      frame(nested),
      named(nested, "session.updated"),
      frame(nested).trimEnd(),
      "event: session.turn.close\nevent\n" + frame(nested),
      named(nested, ""),
      named(nested, " session.turn.close"),
      named(nested, "session.turn.close "),
    ]) {
      expect(decoder.decode(await run([bytes(text)], "native"))).toBe(text)
    }
    for (const type of [42, "", " ", null]) {
      const event = { type, properties: { ...props, turnId: 42 } }
      expect(decoder.decode(await run([bytes(frame(event))], "native"))).toBe(frame(event))
      expect(decoder.decode(await run([bytes(named(event))], "native"))).toBe(named({ properties: props, type }))
    }
  })

  test("rejects a hosted frame whose JSON type and event name conflict when either is a close", async () => {
    const conflicts = [
      named({ type: "session.updated", properties: props }),
      named({ type: "session.turn.close", properties: props }, "session.updated"),
      named({ payload: { type: "session.updated", properties: props } }),
    ]
    for (const item of conflicts) {
      const name = item.slice(0, item.indexOf("\n") + 1)
      expect(decoder.decode(await run([bytes(item)], "native"))).toBe(name + "\n")
    }
    const plain = named({ type: "session.updated", properties: props }, "session.status")
    expect(await run([bytes(plain)], "native")).toEqual(bytes(plain))
  })
})
