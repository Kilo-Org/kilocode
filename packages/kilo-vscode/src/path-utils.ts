import * as path from "node:path"

/**
 * Check whether a file path is absolute.
 *
 * Handles both Unix (`/foo/bar`) and Windows (`C:\foo`, `D:/bar`) conventions.
 * UNC paths (`\\server\share`) are also treated as absolute.
 *
 * Returns false for relative paths, bare filenames, empty strings, and
 * protocol-prefixed strings like `https://…`.
 */
export function isAbsolutePath(filePath: string): boolean {
  if (!filePath) return false
  // Unix absolute
  if (filePath.charCodeAt(0) === 47 /* / */) return true
  // Windows drive letter: C:\ or C:/
  if (
    filePath.length >= 3 &&
    filePath.charCodeAt(1) === 58 /* : */ &&
    (filePath.charCodeAt(2) === 92 /* \ */ || filePath.charCodeAt(2) === 47) /* / */ &&
    ((filePath.charCodeAt(0) >= 65 && filePath.charCodeAt(0) <= 90) /* A-Z */ ||
      (filePath.charCodeAt(0) >= 97 && filePath.charCodeAt(0) <= 122)) /* a-z */
  )
    return true
  // Windows UNC path: \\server\share
  if (filePath.length >= 2 && filePath.charCodeAt(0) === 92 /* \ */ && filePath.charCodeAt(1) === 92 /* \ */)
    return true
  return false
}

/**
 * Expand a leading `~` home reference to the user's home directory.
 *
 * Chat file references often use `~/.config/...` for paths outside the
 * workspace. Without expansion that is treated as a relative path under the
 * session directory, the file is never found there, and the user is told
 * "File not found" for a file that exists. Only `~` alone or `~/` / `~\`
 * expand; `~user` forms are left unchanged.
 */
export function expandHome(filePath: string, home: string): string {
  if (filePath === "~") return home
  if (filePath.startsWith("~/") || filePath.startsWith("~\\")) return path.join(home, filePath.slice(2))
  return filePath
}

/**
 * Whether `candidate` resolves to a location inside `root`.
 *
 * Rejects UNC candidates, absolute paths outside the root, and `../` traversal
 * that escapes the root. Used to keep filesystem probes scoped to the trusted
 * session directory so model-generated paths can't reach arbitrary host files.
 */
export function contains(root: string, candidate: string): boolean {
  if (!root || !candidate) return false
  // UNC candidates can trigger outbound filesystem requests on Windows — never allow them.
  if (candidate.startsWith("\\\\") || candidate.startsWith("//")) return false
  const base = path.resolve(root)
  const rel = path.relative(base, path.resolve(base, candidate))
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel)
}

/**
 * Escape glob metacharacters so a literal filename can be embedded in a VS Code
 * glob pattern. VS Code globs do not honor backslash escapes, so each special
 * character is wrapped in a single-character bracket expression — e.g.
 * `[id].tsx` becomes `[[]id[]].tsx`.
 */
export function escapeGlob(name: string): string {
  return name.replace(/[*?{}[\]]/g, (c) => (c === "]" ? "[]]" : `[${c}]`))
}
