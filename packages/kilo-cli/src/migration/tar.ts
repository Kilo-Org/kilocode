// A streaming gzip-compressed tar for the v1 session store backup (Plan step 8). The archive must open with the `tar`
// every macOS, Linux and Windows 10+ machine ships (`tar -xzf`), with no Kilo app, and a v1 store can be tens of
// gigabytes: the ustar size field stops at 8 GiB, so every entry carries a pax header with its exact size. Nothing is
// held in memory beyond one chunk.
export * as MigrationTar from "./tar"

import { createHash } from "node:crypto"
import { createReadStream, createWriteStream } from "node:fs"
import { basename } from "node:path"
import { pipeline } from "node:stream/promises"
import { createGunzip, createGzip } from "node:zlib"

const BLOCK = 512

export type Entry = { readonly file: string; readonly size: number; readonly mtime: number }

/** The SHA-256 and size of each entry, by entry name. */
export type Digests = Map<string, { readonly sha256: string; readonly size: number }>

/**
 * Writes `entries` into a gzip tar at `archive`, each under its base name, and returns the SHA-256 and size of the bytes
 * read. The archive is only valid when every size read equals the entry's `size`.
 * `progress` gets the number of source bytes read since its last call.
 */
export async function write(archive: string, entries: readonly Entry[], progress: (bytes: number) => void) {
  const digests: Digests = new Map()
  async function* body() {
    for (const entry of entries) {
      const name = basename(entry.file)
      yield* header(name, entry)
      const hash = createHash("sha256")
      let size = 0
      for await (const chunk of createReadStream(entry.file) as AsyncIterable<Buffer>) {
        hash.update(chunk)
        size += chunk.length
        progress(chunk.length)
        yield chunk
      }
      // A file that grew or shrank while it was read leaves the archive out of step with its header; the caller
      // compares the size read with `entry.size` and discards the archive.
      digests.set(name, { sha256: hash.digest("hex"), size })
      yield Buffer.alloc(padding(size))
    }
    yield Buffer.alloc(BLOCK * 2)
  }
  await pipeline(body, createGzip({ level: 6 }), createWriteStream(archive, { mode: 0o600 }))
  return digests
}

/** Reads the gzip tar at `archive` and returns the SHA-256 and size of each file entry. */
export async function read(archive: string, progress: (bytes: number) => void = () => {}) {
  const digests: Digests = new Map()
  const parser = reader(digests, progress)
  await pipeline(createReadStream(archive), createGunzip(), async (source: AsyncIterable<Buffer>) => {
    for await (const chunk of source) parser.push(chunk)
  })
  parser.end()
  return digests
}

function* header(name: string, entry: Entry) {
  const mtime = Math.floor(entry.mtime / 1000)
  const pax = record("path", name) + record("size", String(entry.size)) + record("mtime", String(mtime))
  const data = Buffer.from(pax, "utf8")
  yield ustar(`PaxHeaders/${name}`.slice(0, 99), data.length, mtime, "x")
  yield data
  yield Buffer.alloc(padding(data.length))
  // The pax size wins in every reader; the ustar field only has room for sizes under 8 GiB.
  yield ustar(name.slice(0, 99), entry.size < 8 ** 11 ? entry.size : 0, mtime, "0")
}

/** One pax record, `<length> <key>=<value>\n`, where the length counts the whole record including itself. */
function record(key: string, value: string) {
  const rest = ` ${key}=${value}\n`
  const length = Buffer.byteLength(rest)
  const digits = String(length + String(length).length).length
  return `${length + digits}${rest}`
}

function ustar(name: string, size: number, mtime: number, type: string) {
  const block = Buffer.alloc(BLOCK)
  block.write(name, 0, 100, "utf8")
  block.write("0000600\0", 100)
  block.write("0000000\0", 108)
  block.write("0000000\0", 116)
  block.write(`${size.toString(8).padStart(11, "0")}\0`, 124)
  block.write(`${mtime.toString(8).padStart(11, "0")}\0`, 136)
  block.write("        ", 148)
  block.write(type, 156)
  block.write("ustar\0", 257)
  block.write("00", 263)
  const sum = block.reduce((total, byte) => total + byte, 0)
  block.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148)
  return block
}

function padding(size: number) {
  return (BLOCK - (size % BLOCK)) % BLOCK
}

type Pending = { name: string; remaining: number; pad: number; hash: ReturnType<typeof createHash>; size: number }

/** A push parser for the archives `write` makes: pax `x` headers, regular files, and the closing zero blocks. */
function reader(digests: Digests, progress: (bytes: number) => void) {
  const state = {
    buffer: Buffer.alloc(0) as Buffer,
    entry: undefined as Pending | undefined,
    pax: undefined as { remaining: number; pad: number; data: Buffer[] } | undefined,
    next: {} as Record<string, string>,
    done: false,
  }

  function push(chunk: Buffer) {
    state.buffer = state.buffer.length ? Buffer.concat([state.buffer, chunk]) : chunk
    while (!state.done && step()) {}
  }

  /** Consumes what the buffer allows; false when it needs more bytes. */
  function step(): boolean {
    if (state.entry) return body(state.entry)
    if (state.pax) return paxBody(state.pax)
    if (state.buffer.length < BLOCK) return false
    const block = state.buffer.subarray(0, BLOCK)
    state.buffer = state.buffer.subarray(BLOCK)
    if (block.every((byte) => byte === 0)) {
      state.done = true
      return false
    }
    const type = String.fromCharCode(block[156]!)
    const size = Number.parseInt(block.toString("ascii", 124, 135), 8)
    if (type === "x") {
      state.pax = { remaining: size, pad: padding(size), data: [] }
      return true
    }
    if (type !== "0" && type !== "\0") throw new Error(`unexpected tar entry type ${JSON.stringify(type)}`)
    const name = state.next.path ?? block.toString("utf8", 0, 100).replace(/\0.*$/s, "")
    const length = state.next.size === undefined ? size : Number(state.next.size)
    state.next = {}
    state.entry = { name, remaining: length, pad: padding(length), hash: createHash("sha256"), size: length }
    return true
  }

  function body(entry: Pending) {
    if (entry.remaining > 0) {
      if (state.buffer.length === 0) return false
      const take = Math.min(entry.remaining, state.buffer.length)
      entry.hash.update(state.buffer.subarray(0, take))
      progress(take)
      state.buffer = state.buffer.subarray(take)
      entry.remaining -= take
      return true
    }
    if (state.buffer.length < entry.pad) return false
    state.buffer = state.buffer.subarray(entry.pad)
    digests.set(entry.name, { sha256: entry.hash.digest("hex"), size: entry.size })
    state.entry = undefined
    return true
  }

  function paxBody(pax: { remaining: number; pad: number; data: Buffer[] }) {
    if (state.buffer.length < pax.remaining + pax.pad) return false
    const text = state.buffer.toString("utf8", 0, pax.remaining)
    state.buffer = state.buffer.subarray(pax.remaining + pax.pad)
    state.next = Object.fromEntries(
      text
        .split("\n")
        .filter(Boolean)
        .map((line) => line.slice(line.indexOf(" ") + 1))
        .map((pair) => [pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)]),
    )
    state.pax = undefined
    return true
  }

  function end() {
    if (!state.done || state.entry || state.pax) throw new Error("the backup archive ends early")
  }

  return { push, end }
}
