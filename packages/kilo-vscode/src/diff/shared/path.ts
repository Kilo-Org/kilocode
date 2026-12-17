import * as path from "path"

export function resolveInside(dir: string, file: string): string | undefined {
  if (path.isAbsolute(file)) return undefined
  const full = path.resolve(dir, file)
  const base = path.resolve(dir)
  // A filesystem/drive root already ends with a separator; don't double it.
  const prefix = base.endsWith(path.sep) ? base : base + path.sep
  if (full !== base && !full.startsWith(prefix)) return undefined
  return full
}
