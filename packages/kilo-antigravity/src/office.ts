import fs from "node:fs"
import path from "node:path"
import zlib from "node:zlib"

const MAX_BYTES = 50 * 1024 * 1024
const ROW_LIMIT = 5000

type ZipEntries = Map<string, () => Buffer>

export function extractDocument(input: { path?: string }): string {
  const raw = String(input.path ?? "").trim()
  if (!raw) throw new Error("path is required")
  const full = path.resolve(raw)
  const info = fs.statSync(full, { throwIfNoEntry: false })
  if (!info?.isFile()) throw new Error(`File not found: ${full}`)
  if (info.size > MAX_BYTES) throw new Error(`File exceeds 50 MB limit: ${full}`)

  const ext = path.extname(full).toLowerCase()
  const archive = readZip(fs.readFileSync(full))
  if (ext === ".docx") return parseDocx(archive)
  if (ext === ".xlsx") return parseXlsx(archive)
  if (ext === ".ods") return parseOds(archive)
  throw new Error(`Unsupported document extension "${ext}" (expected .xlsx, .ods, or .docx)`)
}

function readZip(buf: Buffer): ZipEntries {
  if (buf.byteLength < 22 || buf[0] !== 0x50 || buf[1] !== 0x4b) {
    throw new Error("Not a valid ZIP/Office archive")
  }
  const eocd = findEocd(buf)
  if (eocd < 0) throw new Error("Corrupted ZIP archive (missing EOCD)")

  const count = buf.readUInt16LE(eocd + 10)
  let offset = buf.readUInt32LE(eocd + 16)
  const files: ZipEntries = new Map()

  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(offset) !== 0x02014b50) break
    const entry = readZipHeader(buf, offset)
    files.set(entry.name, entry.open)
    offset = entry.nextOffset
  }
  return files
}

function findEocd(buf: Buffer): number {
  const min = Math.max(0, buf.byteLength - 65557)
  for (let i = buf.byteLength - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) return i
  }
  return -1
}

function readZipHeader(buf: Buffer, offset: number): { name: string; nextOffset: number; open: () => Buffer } {
  const method = buf.readUInt16LE(offset + 10)
  const compSize = buf.readUInt32LE(offset + 20)
  const nameLen = buf.readUInt16LE(offset + 28)
  const extraLen = buf.readUInt16LE(offset + 30)
  const commentLen = buf.readUInt16LE(offset + 32)
  const localOff = buf.readUInt32LE(offset + 42)
  const name = buf.subarray(offset + 46, offset + 46 + nameLen).toString("utf8")

  const localNameLen = buf.readUInt16LE(localOff + 26)
  const localExtraLen = buf.readUInt16LE(localOff + 28)
  const start = localOff + 30 + localNameLen + localExtraLen
  const slice = buf.subarray(start, start + compSize)

  return {
    name,
    nextOffset: offset + 46 + nameLen + extraLen + commentLen,
    open: () => decompressSlice(slice, method),
  }
}

function decompressSlice(slice: Buffer, method: number): Buffer {
  if (method === 0) return slice
  if (method === 8) return zlib.inflateRawSync(slice)
  throw new Error(`Unsupported ZIP compression method: ${method}`)
}

function unescapeXml(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
}

function xmlAttr(tag: string, name: string): string | undefined {
  const rx = new RegExp(`(?:^|\\s)(?:[\\w.-]+:)?${name}\\s*=\\s*(["'])(.*?)\\1`)
  return tag.match(rx)?.at(2)
}

function colIndex(ref: string): number {
  const letters = ref.match(/^[A-Z]+/i)?.at(0) ?? "A"
  let col = 0
  for (const ch of letters.toUpperCase()) {
    col = col * 26 + (ch.charCodeAt(0) - 64)
  }
  return col - 1
}

function parseDocx(files: ZipEntries): string {
  const entry = files.get("word/document.xml")
  if (!entry) throw new Error("Missing word/document.xml in DOCX archive")
  const xml = entry().toString("utf8")
  const paragraphs = [...xml.matchAll(/<w:p(?=[\s>])[\s\S]*?<\/w:p>/g)].map((match) => {
    const normalized = match[0]
      .replace(/<w:tab\b[^>]*\/>/g, "\t")
      .replace(/<w:(?:br|cr)\b[^>]*\/>/g, "\n")
    return [...normalized.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)].map((m) => unescapeXml(m[1] ?? "")).join("")
  })
  return paragraphs.join("\n").replace(/\n{3,}/g, "\n\n").trim()
}

function parseXlsx(files: ZipEntries): string {
  const shared = readSharedStrings(files)
  const rels = readWorkbookRels(files)
  const wbEntry = files.get("xl/workbook.xml")
  if (!wbEntry) throw new Error("Missing xl/workbook.xml in XLSX archive")
  const wbXml = wbEntry().toString("utf8")
  const out: string[] = []

  for (const sheet of wbXml.matchAll(/<sheet\b([^>]*)\/?>/g)) {
    const attrs = sheet[1] ?? ""
    const state = xmlAttr(attrs, "state")
    if (state === "hidden" || state === "veryHidden") continue
    const sheetEntry = resolveSheetEntry(files, rels, xmlAttr(attrs, "id"))
    if (!sheetEntry) continue
    out.push(`--- Sheet: ${unescapeXml(xmlAttr(attrs, "name") ?? "Sheet")} ---`)
    out.push(...extractXlsxRows(sheetEntry().toString("utf8"), shared))
    out.push("")
  }
  return out.join("\n").trim()
}

function readSharedStrings(files: ZipEntries): string[] {
  const entry = files.get("xl/sharedStrings.xml")
  if (!entry) return []
  const xml = entry().toString("utf8")
  return [...xml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map((si) =>
    [...(si[1] ?? "").matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => unescapeXml(m[1] ?? "")).join(""),
  )
}

function readWorkbookRels(files: ZipEntries): Map<string, string> {
  const rels = new Map<string, string>()
  const entry = files.get("xl/_rels/workbook.xml.rels")
  if (!entry) return rels
  for (const m of entry().toString("utf8").matchAll(/<Relationship\b([^>]*)\/?>/g)) {
    const attrs = m[1] ?? ""
    const id = xmlAttr(attrs, "Id")
    const target = xmlAttr(attrs, "Target")
    if (id && target) rels.set(id, target.replace(/^\/+/, ""))
  }
  return rels
}

function resolveSheetEntry(files: ZipEntries, rels: Map<string, string>, rid?: string): (() => Buffer) | undefined {
  const rel = rid ? rels.get(rid) : undefined
  if (!rel) return undefined
  return files.get(rel.startsWith("xl/") ? rel : `xl/${rel}`)
}

function extractXlsxRows(xml: string, shared: string[]): string[] {
  const rows: string[] = []
  for (const r of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    if (rows.length >= ROW_LIMIT) {
      rows.push(`[... truncated at row ${ROW_LIMIT} ...]`)
      break
    }
    const rendered = renderXlsxRow(r[1] ?? "", shared)
    if (rendered) rows.push(rendered)
  }
  return rows
}

function renderXlsxRow(rowXml: string, shared: string[]): string | undefined {
  const cells = new Map<number, string>()
  let maxCol = -1
  for (const c of rowXml.matchAll(/<c\b([^>]*)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const attrs = c[1] ?? ""
    const val = parseXlsxCell(xmlAttr(attrs, "t"), c[2] ?? "", shared)
    if (!val.trim()) continue
    const idx = colIndex(xmlAttr(attrs, "r") ?? "A1")
    cells.set(idx, val)
    if (idx > maxCol) maxCol = idx
  }
  if (maxCol < 0) return undefined
  return Array.from({ length: maxCol + 1 }, (_, col) => cells.get(col) ?? "").join("\t")
}

function parseXlsxCell(kind: string | undefined, inner: string, shared: string[]): string {
  if (kind === "inlineStr") {
    return [...inner.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => unescapeXml(m[1] ?? "")).join("")
  }
  const raw = inner.match(/<v\b[^>]*>([\s\S]*?)<\/v>/)?.at(1)
  const formula = inner.match(/<f\b[^>]*>([\s\S]*?)<\/f>/)?.at(1)
  if (raw == null) return formula ? `[Formula: ${unescapeXml(formula)}]` : ""
  const decoded = unescapeXml(raw)
  if (kind === "s") return shared.at(Number(decoded)) ?? decoded
  if (kind === "b") return decoded === "1" ? "TRUE" : "FALSE"
  if (kind === "e") return `[Error: ${decoded}]`
  return decoded
}

function parseOds(files: ZipEntries): string {
  const entry = files.get("content.xml")
  if (!entry) throw new Error("Missing content.xml in ODS archive")
  const xml = entry().toString("utf8")
  const hidden = findHiddenOdsStyles(xml)
  const out: string[] = []

  for (const tbl of xml.matchAll(/<table:table(?=[\s>])([^>]*)>([\s\S]*?)<\/table:table>/g)) {
    const attrs = tbl[1] ?? ""
    const style = xmlAttr(attrs, "style-name")
    if (style && hidden.has(style)) continue
    out.push(`--- Sheet: ${unescapeXml(xmlAttr(attrs, "name") ?? "Sheet")} ---`)
    out.push(...extractOdsRows(tbl[2] ?? ""))
    out.push("")
  }
  return out.join("\n").trim()
}

function findHiddenOdsStyles(xml: string): Set<string> {
  const hidden = new Set<string>()
  for (const st of xml.matchAll(/<style:style(?=[\s>])([^>]*)>([\s\S]*?)<\/style:style\s*>/g)) {
    const attrs = st[1] ?? ""
    if (xmlAttr(attrs, "family") !== "table") continue
    const isHidden = /<style:table-properties(?=[\s>])[^>]*\btable:display\s*=\s*(["'])false\1/.test(st[2] ?? "")
    const name = xmlAttr(attrs, "name")
    if (isHidden && name) hidden.add(name)
  }
  return hidden
}

function extractOdsRows(tableXml: string): string[] {
  const rows: string[] = []
  for (const row of tableXml.matchAll(/<table:table-row\b[^>]*>([\s\S]*?)<\/table:table-row>/g)) {
    if (rows.length >= ROW_LIMIT) {
      rows.push(`[... truncated at row ${ROW_LIMIT} ...]`)
      break
    }
    const rendered = renderOdsRow(row[1] ?? "")
    if (rendered) rows.push(rendered)
  }
  return rows
}

function renderOdsRow(rowXml: string): string | undefined {
  const vals: string[] = []
  for (const cell of rowXml.matchAll(/<table:table-cell\b([^>]*)(?:\/>|>([\s\S]*?)<\/table:table-cell>)/g)) {
    const rep = Math.min(Number(xmlAttr(cell[1] ?? "", "number-columns-repeated") ?? 1), 64)
    const text = [...(cell[2] ?? "").matchAll(/<text:p\b[^>]*>([\s\S]*?)<\/text:p>/g)]
      .map((p) => unescapeXml((p[1] ?? "").replace(/<[^>]+>/g, "")))
      .join(" ")
      .trim()
    for (let r = 0; r < rep; r++) vals.push(text)
  }
  while (vals.length > 0 && !vals.at(-1)) vals.pop()
  return vals.some(Boolean) ? vals.join("\t") : undefined
}
