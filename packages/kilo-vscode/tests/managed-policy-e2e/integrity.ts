import { createHash } from "node:crypto"
import { lstatSync, readdirSync, readFileSync } from "node:fs"
import { join, relative } from "node:path"
import { SetupError } from "./errors"

export const DRIVER_FILES = [
  "driver.js",
  "seed-needs-organization.js",
  "mcp-lifecycle-stdio.js",
  "node_modules/playwright-core/package.json",
] as const

export function sha256File(file: string): string {
  return createHash("sha256").update(readFileSync(file)).digest("hex")
}

export function missingDriverFiles(dir: string): string[] {
  const stat = lstatSync(dir, { throwIfNoEntry: false })
  if (!stat || !stat.isDirectory() || stat.isSymbolicLink()) return [...DRIVER_FILES]
  return DRIVER_FILES.filter((file) => {
    const path = join(dir, ...file.split("/"))
    const info = lstatSync(path, { throwIfNoEntry: false })
    return !info || !info.isFile()
  })
}

export function sha256Directory(root: string): string {
  const stat = lstatSync(root, { throwIfNoEntry: false })
  if (!stat) throw new SetupError(`Driver bundle directory not found: ${root}`)
  if (stat.isSymbolicLink()) throw new SetupError(`Driver bundle directory must not be a symlink: ${root}`)
  if (!stat.isDirectory()) throw new SetupError(`Driver bundle path is not a directory: ${root}`)
  const files: { path: string; digest: string }[] = []
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      const file = join(dir, name)
      const info = lstatSync(file)
      if (info.isSymbolicLink()) {
        throw new SetupError(`Driver bundle must not contain a symlink: ${relative(root, file)}`)
      }
      if (info.isDirectory()) {
        walk(file)
        continue
      }
      if (!info.isFile()) {
        throw new SetupError(`Driver bundle contains a non-regular file: ${relative(root, file)}`)
      }
      files.push({ path: relative(root, file).replaceAll("\\", "/"), digest: sha256File(file) })
    }
  }
  walk(root)
  const hash = createHash("sha256")
  const sorted = files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  for (const file of sorted) {
    hash.update(`${file.path}\0${file.digest}\n`)
  }
  return hash.digest("hex")
}

export function assertDriverBundle(dir: string, expected: string): void {
  const stat = lstatSync(dir, { throwIfNoEntry: false })
  if (!stat || !stat.isDirectory() || stat.isSymbolicLink()) {
    throw new SetupError(`Driver bundle directory is missing or invalid: ${dir}`)
  }
  const missing = missingDriverFiles(dir)
  if (missing.length) throw new SetupError(`Driver bundle at ${dir} is missing ${missing.join(", ")}`)
  const actual = sha256Directory(dir)
  if (actual !== expected) {
    throw new SetupError(`Driver bundle digest ${actual} at ${dir} does not match expected ${expected}`)
  }
}
