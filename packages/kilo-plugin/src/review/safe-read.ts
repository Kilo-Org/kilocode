import { lstat, readFile, realpath } from "node:fs/promises"
import path from "node:path"

const MAX_REPO_FILE_BYTES = 2 * 1024 * 1024

function isContainedIn(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate)
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel)
}

function normalizeRelativeRepoPath(relativeFile: string): string | undefined {
  if (!relativeFile || path.isAbsolute(relativeFile)) return undefined
  const normalized = path.posix.normalize(relativeFile.replaceAll("\\", "/"))
  if (normalized === "." || normalized === ".." || normalized.startsWith("../") || path.isAbsolute(normalized)) {
    return undefined
  }
  return normalized
}

async function verifyRegularUnlinkedFile(root: string, normalized: string, maxBytes: number): Promise<string | undefined> {
  const segments = normalized.split("/").filter(Boolean)
  let current = root
  for (let i = 0; i < segments.length; i++) {
    current = path.join(current, segments[i]!)
    const stat = await lstat(current).catch(() => undefined)
    if (!stat || stat.isSymbolicLink()) return undefined
    const isLeaf = i === segments.length - 1
    if (isLeaf && (!stat.isFile() || stat.size > maxBytes)) return undefined
    if (!isLeaf && !stat.isDirectory()) return undefined
  }
  return current
}

async function resolveContainedFile(
  directory: string,
  relativeFile: string,
  canonicalRoot: string | undefined,
  maxBytes: number,
): Promise<string | undefined> {
  const normalized = normalizeRelativeRepoPath(relativeFile)
  if (!normalized) return undefined
  const root = canonicalRoot ?? (await realpath(directory).catch(() => undefined))
  if (!root) return undefined
  const checked = await verifyRegularUnlinkedFile(root, normalized, maxBytes)
  if (!checked) return undefined
  const canonicalTarget = await realpath(checked).catch(() => undefined)
  return canonicalTarget && isContainedIn(root, canonicalTarget) ? canonicalTarget : undefined
}

/**
 * Reads a regular UTF-8 file strictly inside `directory` without following symlinks at any path segment.
 * Rejects absolute paths, `..` escapes, symlinks (intermediate or leaf), non-regular files (FIFOs/sockets/dirs),
 * and files larger than `maxBytes`. Returns `undefined` when rejected or unreadable.
 */
export async function readRepoFileText(
  directory: string,
  relativeFile: string,
  options?: { readonly canonicalRoot?: string; readonly maxBytes?: number; readonly signal?: AbortSignal },
): Promise<string | undefined> {
  const signal = options?.signal
  if (signal?.aborted) return undefined
  const target = await resolveContainedFile(
    directory,
    relativeFile,
    options?.canonicalRoot,
    options?.maxBytes ?? MAX_REPO_FILE_BYTES,
  )
  if (!target || signal?.aborted) return undefined
  return readFile(target, "utf8").catch(() => undefined)
}

/** Resolves the canonical repository root once for repeated `readRepoFileText` calls. */
export async function resolveCanonicalRoot(directory: string): Promise<string | undefined> {
  return realpath(directory).catch(() => undefined)
}
