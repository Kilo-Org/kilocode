// kilocode_change - new file
import fs from "node:fs"

const ENV_FILE = "KILO_CONFIG_CONTENT_FILE"
const ENV_INLINE = "KILO_CONFIG_CONTENT"
const MAX_BYTES = 1024 * 1024
const FD_PATH = /^\/(?:proc\/self|dev)\/fd\/([3-9]|[1-9]\d+)$/

export type Loaded = {
  readonly text: string
  readonly path: string
}

type Cached =
  | { readonly ok: true; readonly path: string | null; readonly value: Loaded | null }
  | { readonly ok: false; readonly path: string | null; readonly error: Error }

let cached: Cached | undefined

export class ConfigContentFileError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = "ConfigContentFileError"
  }
}

function readBounded(fd: number, label: string): string {
  const buffer = Buffer.allocUnsafe(MAX_BYTES + 1)
  let total = 0
  try {
    while (total < buffer.length) {
      let read: number
      try {
        // Read the numeric descriptor directly: opening /proc/self/fd/<N> path-wise
        // re-checks inode permissions and can fail for descriptors crossed across UIDs.
        read = fs.readSync(fd, buffer, total, buffer.length - total, null)
      } catch (error) {
        throw new ConfigContentFileError(
          `Failed to read ${ENV_FILE} from ${label}: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        )
      }
      if (read === 0) break
      total += read
    }
  } finally {
    // Never leave the descriptor open for child processes to inherit.
    try {
      fs.closeSync(fd)
    } catch {}
  }
  if (total > MAX_BYTES) {
    throw new ConfigContentFileError(`${ENV_FILE} from ${label} exceeds the 1 MiB limit`)
  }
  return buffer.toString("utf8", 0, total)
}

function readSource(source: string): string {
  const match = FD_PATH.exec(source)
  if (match) {
    return readBounded(Number(match[1]), source)
  }
  let fd: number
  try {
    fd = fs.openSync(source, "r")
  } catch (error) {
    throw new ConfigContentFileError(
      `Failed to open ${ENV_FILE} at ${source}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    )
  }
  return readBounded(fd, source)
}

/**
 * Consume KILO_CONFIG_CONTENT_FILE once per process. The loaded text is cached so
 * config state reloads never reopen the closed descriptor or re-read the deleted env var.
 */
function consume(): Loaded | null {
  if (cached) {
    if (!cached.ok) throw cached.error
    return cached.value
  }
  const source = process.env[ENV_FILE]
  const inline = process.env[ENV_INLINE]
  const path = source === undefined ? null : source
  try {
    if (source !== undefined && inline !== undefined) {
      throw new ConfigContentFileError(`${ENV_INLINE} and ${ENV_FILE} are both set; configure only one`)
    }
    if (source === "") {
      throw new ConfigContentFileError(`${ENV_FILE} is set to an empty value`)
    }
    let value: Loaded | null = null
    if (source !== undefined) {
      const text = readSource(source)
      if (text.length === 0) {
        throw new ConfigContentFileError(`${ENV_FILE} at ${source} is empty`)
      }
      value = { path: source, text }
    }
    cached = { ok: true, path, value }
    return value
  } catch (error) {
    const normalized = error instanceof Error ? error : new Error(String(error))
    cached = { ok: false, path, error: normalized }
    throw normalized
  } finally {
    delete process.env[ENV_FILE]
  }
}

/** Whether this process was configured through KILO_CONFIG_CONTENT_FILE. */
function provided(): boolean {
  if (cached) return cached.path !== null
  return process.env[ENV_FILE] !== undefined
}

/** The configured file or descriptor path, without reading its content. */
function sourcePath(): string | undefined {
  if (cached) return cached.path ?? undefined
  return process.env[ENV_FILE]
}

/** Adopt content consumed on another thread (the TUI main thread hands it to its worker). */
function seed(value: Loaded) {
  cached = { ok: true, path: value.path, value: { path: value.path, text: value.text } }
}

/** Test-only: allow a fresh process-level consume in suites that mutate process.env. */
function reset() {
  cached = undefined
}

export const ConfigContentFile = { consume, provided, sourcePath, seed, reset }
