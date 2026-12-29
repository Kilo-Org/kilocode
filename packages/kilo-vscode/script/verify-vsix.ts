import { createHash } from "node:crypto"
import { createRequire } from "node:module"
import { basename } from "node:path"
import { Artifact } from "../../../script/kilocode/sbom/index"

interface Entry {
  fileName: string
}

interface Zip {
  on(event: "entry", listener: (entry: Entry) => void): Zip
  on(event: "end", listener: () => void): Zip
  on(event: "error", listener: (error: Error) => void): Zip
}

const require = createRequire(import.meta.url)
const load = createRequire(require.resolve("@vscode/vsce"))
const yauzl = load("yauzl") as {
  open(file: string, opts: { lazyEntries: false }, callback: (error: Error | null, zip?: Zip) => void): void
}
const read = (
  load("./zip") as {
    readZip(file: string, filter: (entry: string) => boolean): Promise<Map<string, Buffer>>
  }
).readZip

async function list(file: string) {
  const result = Promise.withResolvers<string[]>()
  yauzl.open(file, { lazyEntries: false }, (error, zip) => {
    if (error) return result.reject(error)
    if (!zip) return result.reject(new Error(`Could not open ${basename(file)}`))
    const entries: string[] = []
    zip.on("entry", (entry) => entries.push(entry.fileName))
    zip.on("error", result.reject)
    zip.on("end", () => result.resolve(entries))
  })
  return result.promise
}

export async function verifyEntry(input: { file: string; entry: string }): Promise<string> {
  const count = (await list(input.file)).filter((name) => name === input.entry).length
  if (count !== 1) {
    throw new Error(`${basename(input.file)} must contain exactly one ${input.entry}; found ${count}`)
  }

  const entry = input.entry.toLowerCase()
  const files = await read(input.file, (name) => name === entry)
  const embedded = files.get(entry)
  if (!embedded) throw new Error(`${basename(input.file)} does not contain ${input.entry}`)
  return createHash("sha256").update(embedded).digest("hex")
}

export async function verify(input: { file: string; binary: string; entry: string }) {
  const [expected, actual] = await Promise.all([Artifact.digest(input.binary), verifyEntry(input)])
  if (actual !== expected) {
    throw new Error(`${basename(input.file)} embeds ${input.entry} with SHA-256 ${actual}; expected ${expected}`)
  }
  return actual
}
