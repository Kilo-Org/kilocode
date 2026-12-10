import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

export function slug(input: string, fallback = "project"): string {
  const clean = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32)
  return clean || fallback
}

export function projectId(root: string): string {
  const resolved = canonicalRoot(root)
  const hash = crypto.createHash("sha1").update(resolved).digest("hex").slice(0, 12)
  return `${slug(path.basename(resolved))}-${hash}`
}

export function canonicalRoot(dir?: string): string {
  const start = path.resolve(dir && dir.trim() ? dir.trim() : process.cwd())
  const found = walkGitRoot(start)
  return realpath(found)
}

function walkGitRoot(start: string): string {
  let cur = start
  while (true) {
    const dot = path.join(cur, ".git")
    const info = fs.statSync(dot, { throwIfNoEntry: false })
    if (info?.isDirectory()) return cur
    if (info?.isFile()) return worktreeMainRoot(cur, dot)
    const parent = path.dirname(cur)
    if (parent === cur) return start
    cur = parent
  }
}

function worktreeMainRoot(cur: string, dot: string): string {
  const text = fs.readFileSync(dot, "utf8").trim()
  const match = text.match(/^gitdir:\s*(.+)$/m)
  const rel = match?.at(1)
  if (!rel) return cur
  const gitdir = path.resolve(cur, rel)
  const commonFile = path.join(gitdir, "commondir")
  if (!fs.statSync(commonFile, { throwIfNoEntry: false })?.isFile()) return cur
  const common = path.resolve(gitdir, fs.readFileSync(commonFile, "utf8").trim())
  return path.basename(common) === ".git" ? path.dirname(common) : cur
}

function realpath(target: string): string {
  try {
    return fs.realpathSync(target)
  } catch {
    return target
  }
}

export function storageRoot(env: Record<string, string | undefined>, project: string): string {
  const custom = env.KILO_ANTIGRAVITY_DATA_DIR?.trim()
  if (custom) {
    fs.mkdirSync(custom, { recursive: true })
    return custom
  }
  const home = path.join(os.homedir(), ".kilo-antigravity")
  try {
    fs.mkdirSync(home, { recursive: true })
    return home
  } catch {
    const fallback = path.join(os.tmpdir(), "kilo-antigravity", projectId(project))
    fs.mkdirSync(fallback, { recursive: true })
    return fallback
  }
}

export function tokenize(text: string): string[] {
  const camel = text.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase()
  const parts = camel.match(/[a-z0-9]{2,}|[\u4e00-\u9fff]+/g) ?? []
  const tokens: string[] = []
  for (const part of parts) {
    appendToken(tokens, part)
  }
  return [...new Set(tokens)]
}

function appendToken(out: string[], part: string): void {
  if (/^[\u4e00-\u9fff]+$/.test(part) && part.length > 1) {
    for (let i = 0; i < part.length - 1; i++) out.push(part.slice(i, i + 2))
    out.push(part)
    return
  }
  out.push(part)
  if (part.length > 4 && part.endsWith("s")) out.push(part.slice(0, -1))
}
