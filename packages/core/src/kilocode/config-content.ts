import fs from "node:fs"
import path from "node:path"

const limit = 1024 * 1024
const descriptor = /^\/(?:proc\/self|dev)\/fd\/([3-9]|[1-9]\d+)$/
let cached: string | Error | undefined

function read(source: string, inline: string | undefined) {
  const match = descriptor.exec(source)
  let fd = match ? Number(match[1]) : undefined
  try {
    validate(source, inline)
    fd ??= fs.openSync(source, "r")
    const buffer = Buffer.allocUnsafe(limit + 1)
    let size = 0
    while (size <= limit) {
      const count = fs.readSync(fd, buffer, size, buffer.length - size, null)
      if (!count) return new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, size))
      size += count
    }
    throw new Error("exceeds 1 MiB")
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
}

function validate(source: string, inline: string | undefined) {
  if (inline !== undefined) {
    throw new Error("OPENCODE_CONFIG_CONTENT_FILE and OPENCODE_CONFIG_CONTENT cannot both be set")
  }
  if (!source) throw new Error("OPENCODE_CONFIG_CONTENT_FILE cannot be empty")
}

export function validateClientConfig() {
  const source = process.env.OPENCODE_CONFIG_CONTENT_FILE
  if (source === undefined) return
  validate(source, process.env.OPENCODE_CONFIG_CONTENT)
  const file = path.resolve(source)
  if (descriptor.test(source) || descriptor.test(file)) {
    throw new Error("OPENCODE_CONFIG_CONTENT_FILE descriptors require direct `kilo serve`; use a file path for clients")
  }
  process.env.OPENCODE_CONFIG_CONTENT_FILE = file
  delete process.env.KILO_CONFIG_CONTENT_FILE
}

// Consume before the host starts helpers. Location reloads must reuse both success and failure.
export function configContentFile(inline = process.env.OPENCODE_CONFIG_CONTENT) {
  const source = process.env.OPENCODE_CONFIG_CONTENT_FILE
  try {
    if (source !== undefined && cached === undefined) cached = read(source, inline)
  } catch (cause) {
    cached = new Error(`Cannot load OPENCODE_CONFIG_CONTENT_FILE: ${String(cause)}`, { cause })
  } finally {
    delete process.env.OPENCODE_CONFIG_CONTENT_FILE
    delete process.env.KILO_CONFIG_CONTENT_FILE
  }
  if (cached instanceof Error) throw cached
  if (cached !== undefined && inline !== undefined) {
    throw new Error("OPENCODE_CONFIG_CONTENT_FILE and OPENCODE_CONFIG_CONTENT cannot both be set")
  }
  return cached
}
