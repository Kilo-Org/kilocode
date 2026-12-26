import { Effect, Stream } from "effect"
import { IncomingMessage } from "node:http"
import { HttpBody, HttpServerResponse } from "effect/unstable/http"
import * as Log from "@opencode-ai/core/util/log"
import { KiloSessionClose } from "./close"
import { KiloSessionEvent } from "./event"

const LF = 10
const CR = 13
const BOM = [0xef, 0xbb, 0xbf]
const TYPE = KiloSessionEvent.TurnClose.type
// ignoreBOM keeps a U+FEFF in the text, so only the frame that starts the input stream loses it.
const decoder = new TextDecoder("utf-8", { ignoreBOM: true })
const encoder = new TextEncoder()
const log = Log.create({ service: "session.close-stream" })

/** Largest SSE frame the normalizer holds; a longer frame ends the stream. */
const LIMIT = 1024 * 1024
const REASON = "dropped SSE frame over the size limit"
class Oversized extends Error {}

/** `legacy`: bare bus events from a remote `kilo serve`. `native`: Cloud's `{ type, properties }`, bare or in `{ payload }`. */
type Route = "legacy" | "native"

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function parse(text: string) {
  try {
    return { value: JSON.parse(text) as unknown }
  } catch {
    return undefined
  }
}

// Same line rules as the SDK's SSE reader: only `data:` lines carry data, minus all leading whitespace.
const data = (line: string) => line.startsWith("data:")
const named = (line: string) => line === "event" || line.startsWith("event:")

/** Cloud selects an object payload first. Only a conflicting specific SSE name can make a close ambiguous. */
function normalize(value: unknown, route: Route, name: string | undefined) {
  if (route === "legacy") {
    const close = record(value) && value.type === TYPE
    return { event: KiloSessionClose.relay(value), wrap: undefined, close }
  }
  const wrap = record(value) && record(value.payload) ? value : undefined
  const target = wrap ? wrap.payload : value
  const inner = record(target) ? target.type : undefined
  const type = typeof inner === "string" && inner.trim() ? inner : undefined
  if (name && name !== "message" && type && name !== type && (name === TYPE || type === TYPE))
    return { event: undefined, wrap, close: true }
  if (type !== undefined || name !== TYPE || !record(target))
    return { event: KiloSessionClose.native(target), wrap, close: type === TYPE }
  const copy = { ...target, type: TYPE }
  const event = KiloSessionClose.native(copy)
  if (event === copy) return { event: target, wrap, close: true }
  if (!record(event)) return { event, wrap, close: true }
  // The event name stays the type, so the rewrite keeps the frame's own `type` value, if any.
  const out: Record<string, unknown> = { ...event }
  delete out.type
  if ("type" in target) out.type = target.type
  return { event: out, wrap, close: true }
}

/**
 * Returns the frame bytes unchanged unless its data is a close: then the normalized frame, or, when the close is
 * rejected, only its other lines (`id`, `retry`, `event`, comments) so reconnection state survives. JSON can spell the
 * type only literally or with a \u escape. `first` marks the frame that starts the input stream, the only one whose
 * leading byte order mark is stripped. `close` is true for a close, whether it is kept, rewritten or rejected.
 */
function frame(bytes: Uint8Array, route: Route, first: boolean) {
  const same = { out: bytes as Uint8Array | undefined, close: false }
  const raw = decoder.decode(bytes)
  if (!raw.includes(TYPE) && !raw.includes("\\u")) return same
  const text = first && raw.startsWith("\uFEFF") ? raw.slice(1) : raw
  const lines = text.split(/\r\n|\r|\n/).filter((line) => line !== "")
  const values = lines.filter(data).map((line) => line.replace(/^data:\s*/, ""))
  if (values.length === 0) return same
  const parsed = parse(values.join("\n"))
  if (!parsed) return same
  const value = parsed.value
  // SSE removes one optional space after the colon. Any remaining padding is part of the name.
  const field = route === "native" ? lines.findLast(named)?.replace(/^event(: ?)?/, "") : undefined
  const name = field && field.trim() === field ? field : undefined
  const result = normalize(value, route, name)
  const payload = result.wrap ? result.wrap.payload : value
  if (result.event === payload) return { out: bytes, close: result.close }
  const rest = lines.filter((line) => !data(line))
  if (result.event === undefined)
    return { out: rest.length === 0 ? undefined : encoder.encode(rest.join("\n") + "\n\n"), close: result.close }
  const event = result.wrap ? { ...result.wrap, payload: result.event } : result.event
  const index = lines.findIndex(data)
  const kept = lines.flatMap((line, at) => {
    if (at === index) return [`data: ${JSON.stringify(event)}`]
    return data(line) ? [] : [line]
  })
  return { out: encoder.encode(kept.join("\n") + "\n\n"), close: result.close }
}

/** A cut frame; `first` marks the frame that starts the input stream, `lf` the LF completing the previous frame's CRLF. */
type Piece = { bytes: Uint8Array; first: boolean; lf: boolean }

type State = { cut: ReturnType<typeof KiloCloseStream.cutter>; sent: boolean; kept: boolean }

/** True when the bytes start with a UTF-8 byte order mark. */
const marked = (bytes: Uint8Array) => BOM.every((byte, at) => bytes[at] === byte)

export namespace KiloCloseStream {
  /** True when a Content-Type's media type essence is `text/event-stream`, compared case-insensitively. */
  export function sse(type: string | null | undefined) {
    return type?.split(";")[0]?.trim().toLowerCase() === "text/event-stream"
  }

  /**
   * Cuts an SSE byte stream into complete frames, each ending with its blank line. It scans each chunk in place and
   * holds only the current incomplete frame, copied into one buffer that grows by doubling up to `limit`. A frame
   * passes when its bytes up to and including its last CR (or the LF of an LF-only ending) are at most `limit`; a longer
   * frame stops the cutter immediately, even before its blank line arrives. A byte order mark at the very
   * start of the stream is not line content. When both bytes of a CRLF separator are in hand they stay with the frame
   * that ends there, and that LF is never counted. A frame ending in a CR that ends a read is cut at once; an LF that
   * then follows belongs to that frame and comes out as its own `lf` piece. Each piece
   * says whether it is the frame that starts the input stream, so no view of the input is kept to tell.
   */
  export function cutter(limit = LIMIT) {
    let buf = new Uint8Array()
    let size = 0
    let blank = true
    let cr = false
    let over = false
    let bom = 0
    let copied = 0
    let cuts = 0
    let pend = false

    const hold = (bytes: Uint8Array) => {
      if (bytes.length === 0) return
      if (size + bytes.length > buf.length) {
        const next = new Uint8Array(Math.min(limit, Math.max(256, buf.length * 2, size + bytes.length)))
        next.set(buf.subarray(0, size))
        copied += size
        buf = next
      }
      buf.set(bytes, size)
      copied += bytes.length
      size += bytes.length
    }

    const take = (piece: Uint8Array, out: Piece[]) => {
      const whole = (() => {
        if (size === 0) return piece
        const all = new Uint8Array(size + piece.length)
        all.set(buf.subarray(0, size))
        all.set(piece, size)
        copied += all.length
        return all
      })()
      size = 0
      const first = cuts++ === 0
      if (buf.length > 64 * 1024) buf = new Uint8Array()
      out.push({ bytes: whole, first, lf: false })
    }

    return {
      push(chunk: Uint8Array) {
        const out: Piece[] = []
        if (over) return out
        const start = (() => {
          if (!pend || chunk.length === 0) return 0
          pend = false
          if (chunk[0] !== LF) return 0
          cr = false
          out.push({ bytes: chunk.slice(0, 1), first: false, lf: true })
          return 1
        })()
        let from = start
        for (let at = start; at < chunk.length; at++) {
          // The LF completing a frame separator is consumed with the CR or by the split handling above.
          if (size + at - from >= limit) {
            over = true
            size = 0
            buf = new Uint8Array()
            log.warn(REASON, { limit })
            return out
          }
          const byte = chunk[at]
          if (cr) {
            cr = false
            if (byte === LF) continue
          }
          if (bom < BOM.length) {
            if (byte === BOM[bom]) {
              bom++
              continue
            }
            if (bom > 0) blank = false
            bom = BOM.length
          }
          if (byte !== LF && byte !== CR) {
            blank = false
            continue
          }
          const stop = blank
          blank = true
          if (byte === CR) cr = true
          if (!stop) continue
          const crlf = byte === CR && chunk[at + 1] === LF
          const end = crlf ? at + 2 : at + 1
          take(chunk.subarray(from, end), out)
          from = end
          if (crlf) {
            cr = false
            at++
            continue
          }
          if (byte === CR && end === chunk.length) pend = true
        }
        hold(chunk.subarray(from))
        return out
      },
      /** The trailing incomplete frame at the end of the stream, if any was held within the limit. */
      rest(): Piece | undefined {
        if (over || size === 0) return undefined
        return { bytes: buf.slice(0, size), first: cuts++ === 0, lf: false }
      },
      over: () => over,
      /** Bytes currently held, never more than `limit`. */
      held: () => size,
      /** Bytes copied so far, including buffer growth; linear in the input. */
      copied: () => copied,
    }
  }

  /**
   * Normalizes `session.turn.close` frames on an SSE byte stream, frame by frame, as the workspace relay does.
   * The legacy route validates bare bus closes with `KiloSessionClose.relay`; the native route validates Cloud's
   * native closes with `KiloSessionClose.native`. Other in-budget frames are forwarded byte for byte. A trailing incomplete
   * frame is forwarded unless it is a close, even one that normalization would keep as is. The LF completing a CRLF
   * after a cut at a CR is forwarded only when that frame was forwarded unchanged.
   *
   * Clients strip a byte order mark only at the start of the bytes they receive. When the frame that starts the input
   * was dropped or rewritten, a later frame could become the first output bytes and lose a mark the normalizer read as
   * line content, so such a frame is preceded by one LF, an empty line that dispatches nothing.
   */
  export function frames<E, R>(stream: Stream.Stream<Uint8Array, E, R>, route: Route, limit = LIMIT) {
    return Stream.suspend(() => {
      const state: State = { cut: cutter(limit), sent: false, kept: false }
      return stream.pipe(
        Stream.flatMap((chunk) => {
          const out = Stream.fromArray(emit(state, state.cut.push(chunk), route))
          // A clean EOF tells the SDK to stop. Fail after delivering earlier frames so it retries with their last ID.
          if (!state.cut.over()) return out
          // Wait for the next pull before failing. Web streams discard unread queued bytes on error.
          return out.pipe(
            Stream.concat(Stream.make(new Uint8Array())),
            Stream.concat(Stream.fail(new Oversized(REASON))),
          )
        }),
        Stream.concat(
          Stream.suspend(() => {
            const rest = state.cut.rest()
            if (!rest || frame(rest.bytes, route, rest.first).close) return Stream.empty
            return Stream.fromArray(send(state, rest.bytes, rest.first, true))
          }),
        ),
      )
    })
  }

  function emit(state: State, items: Piece[], route: Route) {
    return items.flatMap((item) => {
      if (item.lf) return state.kept ? [item.bytes] : []
      const out = frame(item.bytes, route, item.first).out
      state.kept = out === item.bytes
      if (!out) return []
      return send(state, out, item.first, out === item.bytes)
    })
  }

  function send(state: State, out: Uint8Array, first: boolean, same: boolean) {
    const guard = !state.sent && !(first && same) && marked(out)
    state.sent = true
    return guard ? [encoder.encode("\n"), out] : [out]
  }

  /** Applies `frames` to a streamed `text/event-stream` response; any other response is returned as is. */
  export function response(res: HttpServerResponse.HttpServerResponse, route: Route, source?: unknown) {
    if (res.body._tag !== "Stream" || !sse(res.body.contentType)) return res
    const stream = frames(res.body.stream, route).pipe(
      // The Node adapter would otherwise convert a failed body to a clean EOF.
      Stream.tapError((error) => {
        if (!(error instanceof Oversized) || !(source instanceof IncomingMessage)) return Effect.void
        // Bun can discard the preceding writes if the socket closes in the same I/O cycle.
        // Allow a short drain interval on overflow only. Replay starts at the last ID the client actually read.
        return Effect.sync(() => source.socket.destroySoon()).pipe(Effect.delay("10 millis"))
      }),
    )
    return HttpServerResponse.setBody(res, HttpBody.stream(stream, res.body.contentType, res.body.contentLength))
  }
}
