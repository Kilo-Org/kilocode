import { randomUUID } from "node:crypto"
import type { BigIntStats } from "node:fs"
import fs from "node:fs/promises"
import path from "node:path"
import { setTimeout } from "node:timers/promises"
import { Flock } from "../../flock.js"
import { KiloConfigFiles } from "./files.js"

type ConfigFile = { file: string; text: string }
type Document = ConfigFile & { revision: BigIntStats; enabled?: boolean }
const parseOptions = { allowTrailingComma: true, allowEmptyContent: true }
const attempts = 8

export function retryableReplacement(error: unknown) {
  const code = (error as NodeJS.ErrnoException)?.code
  return code === "EPERM" || code === "EBUSY" || code === "EACCES"
}

// Each host supplies its jsonc-parser entry point; VS Code bundles the ESM entry for Node.
export function sessionSyncFiles<ParseError>(
  parse: (text: string, errors: ParseError[], options: typeof parseOptions) => unknown,
) {
  async function documents(directory: string) {
    const result: Document[] = []
    for (const name of KiloConfigFiles.names) {
      const file = path.join(directory, name)
      const handle = await fs.open(file, "r").catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined
        throw error
      })
      if (!handle) continue
      try {
        const revision = await handle.stat({ bigint: true })
        const text = await handle.readFile("utf8")
        const errors: ParseError[] = []
        const value = parse(text, errors, parseOptions)
        if (
          errors.length ||
          (value !== undefined && (value === null || typeof value !== "object" || Array.isArray(value)))
        )
          throw new Error("Invalid global configuration")
        const enabled = (value as Record<string, unknown> | undefined)?.session_sync
        if (enabled !== undefined && typeof enabled !== "boolean") throw new Error("session_sync must be a boolean")
        result.push({ file, text, revision, enabled })
      } finally {
        await handle.close()
      }
    }
    return result
  }

  function target(directory: string, files: Document[]): ConfigFile {
    return files.at(-1) ?? { file: path.join(directory, KiloConfigFiles.names.at(-1)!), text: "" }
  }

  return {
    async read(directory: string) {
      const files = await documents(directory)
      const { file, text } = target(directory, files)
      return { file, text, enabled: files.findLast((doc) => doc.enabled !== undefined)?.enabled ?? true }
    },
    async write(
      directory: string,
      edit: (target: ConfigFile) => ConfigFile | Promise<ConfigFile>,
      signal?: AbortSignal,
    ) {
      // One lock for both candidate filenames, including when neither exists yet.
      const lock = await Flock.acquire("session-sync-settings", { dir: path.join(directory, ".locks"), signal })
      try {
        for (let attempt = 1; attempt <= attempts; attempt++) {
          signal?.throwIfAborted()
          const files = await documents(directory)
          const updated = await edit(target(directory, files))
          const unchanged = async () => sameDocuments(files, await documents(directory))
          if (await replace(updated, unchanged, attempt, signal)) return updated
        }
        throw new Error("Global configuration kept changing")
      } finally {
        await lock.release()
      }
    },
  }
}

function sameDocuments(files: Document[], current: Document[]) {
  return (
    files.length === current.length &&
    files.every((file, index) => {
      const next = current[index]!
      return (
        file.file === next.file &&
        file.text === next.text &&
        file.revision.dev === next.revision.dev &&
        file.revision.ino === next.revision.ino &&
        file.revision.size === next.revision.size &&
        file.revision.mtimeNs === next.revision.mtimeNs &&
        file.revision.ctimeNs === next.revision.ctimeNs
      )
    })
  )
}

async function replace(updated: ConfigFile, unchanged: () => Promise<boolean>, attempt: number, signal?: AbortSignal) {
  const temporary = `${updated.file}.${randomUUID()}.tmp`
  const output = await fs.open(temporary, "wx", 0o600)
  try {
    try {
      await output.writeFile(updated.text)
    } finally {
      await output.close()
    }
    // Detect external edits and newly created higher-precedence files. A non-cooperating
    // writer can still race the final check; cooperating CLI and extension writers cannot.
    if (!(await unchanged())) return false
    signal?.throwIfAborted()
    try {
      await fs.rename(temporary, updated.file)
      return true
    } catch (error) {
      if (!retryableReplacement(error) || attempt === attempts) throw error
      // Windows readers can temporarily deny replacement. Never unlink the destination;
      // re-read and rebase on the next attempt.
      await setTimeout(25 * attempt, undefined, { signal })
      return false
    }
  } finally {
    await fs.rm(temporary, { force: true })
  }
}
