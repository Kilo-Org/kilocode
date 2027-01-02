import fs from "node:fs"

const limit = 1024 * 1024
let cached: string | Error | undefined

function read(source: string) {
  const match = /^\/(?:proc\/self|dev)\/fd\/([3-9]|[1-9]\d+)$/.exec(source)
  const fd = match ? Number(match[1]) : fs.openSync(source, "r")
  try {
    const buffer = Buffer.allocUnsafe(limit + 1)
    let size = 0
    while (size <= limit) {
      const count = fs.readSync(fd, buffer, size, buffer.length - size, null)
      if (!count) return new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, size))
      size += count
    }
    throw new Error("exceeds 1 MiB")
  } finally {
    fs.closeSync(fd)
  }
}

// Consume before the host starts helpers. Location reloads must reuse both success and failure.
export function configContentFile(inline = process.env.OPENCODE_CONFIG_CONTENT) {
  const source = process.env.OPENCODE_CONFIG_CONTENT_FILE
  if (source && cached === undefined) {
    try {
      cached = read(source)
    } catch (cause) {
      cached = new Error(`Cannot read OPENCODE_CONFIG_CONTENT_FILE: ${String(cause)}`, { cause })
    } finally {
      delete process.env.OPENCODE_CONFIG_CONTENT_FILE
      delete process.env.KILO_CONFIG_CONTENT_FILE
    }
  }
  if (cached instanceof Error) throw cached
  if (cached !== undefined && inline !== undefined) {
    throw new Error("OPENCODE_CONFIG_CONTENT_FILE and OPENCODE_CONFIG_CONTENT cannot both be set")
  }
  return cached
}
