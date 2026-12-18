import { FSUtil } from "@opencode/util/fs-util"
import { constants } from "node:fs"
import { open, readdir, realpath, stat } from "node:fs/promises"
import path from "node:path"
import os from "node:os"

// Check the opened file's identity as well as its path: a parent directory can be a symlink.
export async function scopedText(root: string, file: string) {
  const resolved = await realpath(file)
  if (!FSUtil.contains(root, resolved) || /^\/proc\/.*\/environ$/.test(resolved))
    throw new RangeError("outside project")
  const before = await stat(resolved)
  if (!before.isFile()) throw new RangeError("not a regular file")
  const handle = await open(resolved, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW)
  try {
    const current = await handle.stat()
    if (current.dev !== before.dev || current.ino !== before.ino || (await realpath(file)) !== resolved)
      throw new RangeError("file changed")
    return await handle.readFile("utf8")
  } finally {
    await handle.close()
  }
}

async function substitute(root: string, file: string, text: string, references: Set<string>) {
  let content = ""
  let offset = 0
  for (const match of text.matchAll(/(?<!\$)\{(env|file):([^}]+)\}/g)) {
    const start = text.lastIndexOf("\n", match.index - 1) + 1
    if (text.slice(start, match.index).trimStart().startsWith("//")) continue
    if (match[1] === "env") throw new RangeError("environment reference in project markdown")
    const target = match[2].startsWith("~/")
      ? path.join(os.homedir(), match[2].slice(2))
      : path.resolve(path.dirname(file), match[2])
    if (!FSUtil.contains(root, target)) throw new RangeError("outside project")
    const included = await scopedText(root, target).catch((error: unknown) => {
      if (error instanceof RangeError) throw error
      return ""
    })
    references.add(target)
    content += text.slice(offset, match.index) + included.trim()
    offset = match.index + match[0].length
  }
  return content + text.slice(offset)
}

/** Direct regular Markdown files, with project-scoped substitutions. A rejected file does not discard its siblings. */
export async function projectMarkdown(project: string, folder: string, references: Set<string>, scope = project) {
  const directory = path.join(project, ".kilo", folder)
  references.add(directory)
  const root = await realpath(scope).catch(() => undefined)
  if (!root) return []
  const resolved = await realpath(directory).catch(() => undefined)
  if (!resolved || !FSUtil.contains(root, resolved)) return []
  const entries = await readdir(resolved, { withFileTypes: true }).catch(() => [])
  const files = entries.filter((entry) => entry.isFile() && entry.name.endsWith(".md")).map((entry) => entry.name)
  return (
    await Promise.all(
      files.map(async (name) => {
        const file = path.join(directory, name)
        references.add(file)
        const content = await scopedText(root, file)
          .then((text) => substitute(root, file, text, references))
          .catch(() => undefined)
        return content === undefined ? [] : [{ path: file, content }]
      }),
    )
  ).flat()
}
