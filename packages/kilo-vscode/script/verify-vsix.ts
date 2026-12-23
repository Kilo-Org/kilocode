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

export async function extract(input: { file: string; entry: string }) {
  const entry = input.entry.toLowerCase()
  const files = await read(input.file, (name) => name === entry)
  const embedded = files.get(entry)
  if (!embedded) throw new Error(`${basename(input.file)} does not contain ${input.entry}`)
  return embedded
}

export async function digestEntry(input: { file: string; entry: string }) {
  const embedded = await extract(input)
  return createHash("sha256").update(embedded).digest("hex")
}

export type VsixIdentity = {
  file: string
  entry: string
  version: string
  vsixSha256: string
  coreSha256: string
}

export async function inspect(input: { file: string; entry: string; manifest?: string }): Promise<VsixIdentity> {
  const manifest = input.manifest ?? "extension/package.json"
  const count = (await list(input.file)).filter((name) => name === input.entry).length
  if (count !== 1) {
    throw new Error(`${basename(input.file)} must contain exactly one ${input.entry}; found ${count}`)
  }

  const entry = input.entry.toLowerCase()
  const manifestEntry = manifest.toLowerCase()
  const files = await read(input.file, (name) => name === entry || name === manifestEntry)
  const embedded = files.get(entry)
  if (!embedded) throw new Error(`${basename(input.file)} does not contain ${input.entry}`)
  const raw = files.get(manifestEntry)
  if (!raw) throw new Error(`${basename(input.file)} does not contain ${manifest}`)
  let version: unknown
  try {
    version = (JSON.parse(raw.toString("utf8")) as { version?: unknown }).version
  } catch {
    throw new Error(`${basename(input.file)} has an invalid ${manifest}`)
  }
  if (typeof version !== "string" || !version) {
    throw new Error(`${basename(input.file)} ${manifest} has no version`)
  }
  const [vsixSha256, coreSha256] = await Promise.all([
    Artifact.digest(input.file),
    Promise.resolve(createHash("sha256").update(embedded).digest("hex")),
  ])
  return { file: input.file, entry: input.entry, version, vsixSha256, coreSha256 }
}

export async function verify(input: { file: string; binary: string; entry: string }) {
  const count = (await list(input.file)).filter((name) => name === input.entry).length
  if (count !== 1) {
    throw new Error(`${basename(input.file)} must contain exactly one ${input.entry}; found ${count}`)
  }

  const entry = input.entry.toLowerCase()
  const files = await read(input.file, (name) => name === entry)
  const embedded = files.get(entry)
  if (!embedded) throw new Error(`${basename(input.file)} does not contain ${input.entry}`)
  const [expected, actual] = await Promise.all([
    Artifact.digest(input.binary),
    Promise.resolve(createHash("sha256").update(embedded).digest("hex")),
  ])
  if (actual !== expected) {
    throw new Error(`${basename(input.file)} embeds ${input.entry} with SHA-256 ${actual}; expected ${expected}`)
  }
  return actual
}
