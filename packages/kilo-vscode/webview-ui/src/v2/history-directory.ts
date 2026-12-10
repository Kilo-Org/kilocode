import type { OpenCodeClient, SessionInfo } from "@opencode/client"

const drive = /^[a-z]:[/\\]/i

// The session store normalizes separators but keeps the drive case it was given, while VS Code's fsPath lowercases
// the drive letter of a Windows workspace. A single exact query would therefore miss a TUI session created in the
// same folder, so both spellings are read and merged.
export async function listDirectorySessions(api: OpenCodeClient, directory: string) {
  const list = (dir: string) => api.session.list({ directory: dir, parentID: null, order: "desc", limit: 50 })
  if (!drive.test(directory)) return (await list(directory)).data
  const suffix = directory.slice(1).replaceAll("\\", "/")
  const pages = await Promise.all([
    list(directory[0].toLowerCase() + suffix),
    list(directory[0].toUpperCase() + suffix),
  ])
  return pages.flatMap((page) => page.data).sort((a, b) => b.time.updated - a.time.updated).slice(0, 50)
}

function key(directory: string) {
  return drive.test(directory) ? directory[0].toLowerCase() + directory.slice(1).replaceAll("\\", "/") : directory
}

export function historyRoots(sessions: SessionInfo[], directory: string) {
  const root = key(directory)
  return sessions.filter((item) => !item.parentID && key(item.location.directory) === root)
}
