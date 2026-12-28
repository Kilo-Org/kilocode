// kilocode_change - new file
// Unit tests for readPipedStdin — the bounded piped-stdin read used by
// `kilo run`'s loadInput(). The read is injected so the tests never touch the
// real process stdin; the never-resolving read reproduces the held-open pipe
// that hung the CLI (see script/kilocode/repro-run-stdin-hang.sh). The real
// stdin behavior of the abort is covered by run-stdin.subprocess.test.ts.
import { describe, expect, test } from "bun:test"
import { decodePipedStdin, readPipedStdin } from "@/cli/cmd/run-stdin"

function neverRead(): Promise<string> {
  return new Promise<string>(() => {})
}

// Wraps an injected read and exposes the signal the read received.
function capture(underlying: (signal: AbortSignal) => Promise<string | undefined>) {
  const state: { signal?: AbortSignal } = {}
  const read = (signal: AbortSignal) => {
    state.signal = signal
    return underlying(signal)
  }
  return { state, read }
}

describe("readPipedStdin", () => {
  test("bound read returns undefined when the silence timer wins", async () => {
    const start = Date.now()
    const value = await readPipedStdin({ bound: true, timeoutMs: 50, read: neverRead })
    expect(value).toBeUndefined()
    expect(Date.now() - start).toBeGreaterThanOrEqual(40)
  })

  test("the silence timer aborts the abandoned read", async () => {
    const { state, read } = capture(() => neverRead())
    const value = await readPipedStdin({ bound: true, timeoutMs: 50, read })
    expect(value).toBeUndefined()
    expect(state.signal!.aborted).toBe(true)
  })

  test("a read that finishes before the timer is not aborted", async () => {
    const { state, read } = capture(() => Promise.resolve("piped notes"))
    const value = await readPipedStdin({ bound: true, timeoutMs: 1000, read })
    expect(value).toBe("piped notes")
    expect(state.signal!.aborted).toBe(false)
  })

  test("bound read returns piped text when it arrives before the timer fires", async () => {
    const value = await readPipedStdin({ bound: true, timeoutMs: 1000, read: async () => "piped notes" })
    expect(value).toBe("piped notes")
  })

  test("bound read passes through a read that resolves to undefined", async () => {
    const value = await readPipedStdin({ bound: true, timeoutMs: 1000, read: async () => undefined })
    expect(value).toBeUndefined()
  })

  test("unbound read keeps waiting for EOF when the read never resolves", async () => {
    const pending = readPipedStdin({ bound: false, read: neverRead })
    const winner = await Promise.race([pending.then(() => "read"), Bun.sleep(100).then(() => "timer")])
    expect(winner).toBe("timer")
  })

  test("unbound read returns piped text on EOF", async () => {
    const value = await readPipedStdin({ bound: false, read: async () => "piped notes" })
    expect(value).toBe("piped notes")
  })

  test("a rejecting read propagates to the caller in both modes", async () => {
    const reject = (): Promise<string> => Promise.reject(new Error("stdin read failed"))
    await expect(readPipedStdin({ bound: true, timeoutMs: 1000, read: reject })).rejects.toThrow("stdin read failed")
    await expect(readPipedStdin({ bound: false, read: reject })).rejects.toThrow("stdin read failed")
  })

  test("a rejection after the timer won does not become an unhandled rejection", async () => {
    const { promise, reject } = Promise.withResolvers<string>()
    const value = await readPipedStdin({
      bound: true,
      timeoutMs: 50,
      read: () => promise,
    })
    expect(value).toBeUndefined()
    reject(new Error("late stdin failure"))
    await Bun.sleep(50)
  })
})

describe("decodePipedStdin", () => {
  const encode = (text: string, encoding: "utf-16le" | "utf-16be") => {
    const bytes = new Uint8Array(text.length * 2 + 2)
    bytes[0] = encoding === "utf-16le" ? 0xff : 0xfe
    bytes[1] = encoding === "utf-16le" ? 0xfe : 0xff
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i)
      bytes[2 + i * 2 + (encoding === "utf-16le" ? 0 : 1)] = code & 0xff
      bytes[2 + i * 2 + (encoding === "utf-16le" ? 1 : 0)] = code >> 8
    }
    return bytes
  }

  // Windows PowerShell 5.1 `>` writes UTF-16LE with a BOM.
  test("decodes UTF-16LE input with a BOM", () => {
    expect(decodePipedStdin(encode("MARKER-7 plain ascii prompt", "utf-16le"))).toBe("MARKER-7 plain ascii prompt")
  })

  test("decodes UTF-16BE input with a BOM", () => {
    expect(decodePipedStdin(encode("hello", "utf-16be"))).toBe("hello")
  })

  test("strips a UTF-8 BOM", () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode("hello")])
    expect(decodePipedStdin(bytes)).toBe("hello")
  })

  test("plain UTF-8 passes through unchanged", () => {
    expect(decodePipedStdin(new TextEncoder().encode("héllo ✓"))).toBe("héllo ✓")
  })

  test("empty and BOM-only input decode to an empty string", () => {
    expect(decodePipedStdin(new Uint8Array())).toBe("")
    expect(decodePipedStdin(new Uint8Array([0xff, 0xfe]))).toBe("")
  })
})
