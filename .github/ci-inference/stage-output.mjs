// kilocode_change - new file
import fs from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"

function outputDirectory(dir) {
  const root = path.resolve(dir)
  if (fs.realpathSync(root) !== root) throw new Error("Output directory must not contain symlinks")
  return root
}

export function readOutput(dir, name, limit) {
  if (name !== path.basename(name) || name === "." || name === "..") throw new Error("Invalid output name")
  const root = outputDirectory(dir)
  const fd = fs.openSync(path.join(root, name), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
  try {
    const stat = fs.fstatSync(fd)
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit) throw new Error(`Not a bounded regular output: ${name}`)
    const bytes = Buffer.allocUnsafe(stat.size)
    let offset = 0
    while (offset < bytes.length) {
      const count = fs.readSync(fd, bytes, offset, bytes.length - offset, null)
      if (count === 0) throw new Error(`Output changed while reading: ${name}`)
      offset += count
    }
    if (fs.fstatSync(fd).size !== bytes.length) throw new Error(`Output changed while reading: ${name}`)
    return bytes
  } finally {
    fs.closeSync(fd)
  }
}

const LOG_NAME = /^(?:verify2?\.log|edit-log\.txt|kilo-stderr-[\w.-]+\.log)$/

function stage(mode, source, destination) {
  const root = outputDirectory(source)
  const files = mode === "logs"
    ? fs.readdirSync(root).filter((name) => LOG_NAME.test(name))
    : fs.lstatSync(path.join(root, "skip.txt"), { throwIfNoEntry: false })
      ? ["skip.txt"]
      : ["title.txt", "body.md"]
  const limit = mode === "logs" ? 32 * 1024 * 1024 : 262144
  fs.mkdirSync(destination, { mode: 0o700 })
  for (const name of files) {
    fs.writeFileSync(path.join(destination, name), readOutput(root, name, limit), { flag: "wx", mode: 0o600 })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mode, source, destination] = process.argv.slice(2)
  if ((mode !== "logs" && mode !== "draft") || !source || !destination) {
    throw new Error("Usage: stage-output.mjs logs|draft <source> <destination>")
  }
  stage(mode, source, destination)
}
