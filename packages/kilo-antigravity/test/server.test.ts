import { describe, expect, test } from "bun:test"
import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import zlib from "node:zlib"
import { DASHBOARD_URI, dispatchRpc } from "../src/index.ts"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PKG_ROOT = path.resolve(HERE, "..")
const REPO_ROOT = path.resolve(PKG_ROOT, "../..")
const LAUNCHER = path.join(PKG_ROOT, "bin/kilo-antigravity-mcp")

function buildZip(entries: Array<{ name: string; content: string }>): Buffer {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0

  for (const item of entries) {
    const nameBuf = Buffer.from(item.name, "utf8")
    const raw = Buffer.from(item.content, "utf8")
    const comp = zlib.deflateRawSync(raw)

    const local = Buffer.alloc(30 + nameBuf.length)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(8, 8)
    local.writeUInt32LE(comp.length, 18)
    local.writeUInt32LE(raw.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    nameBuf.copy(local, 30)

    const central = Buffer.alloc(46 + nameBuf.length)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(8, 10)
    central.writeUInt32LE(comp.length, 20)
    central.writeUInt32LE(raw.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt32LE(offset, 42)
    nameBuf.copy(central, 46)

    locals.push(local, comp)
    centrals.push(central)
    offset += local.length + comp.length
  }

  const centralBuf = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)

  return Buffer.concat([...locals, centralBuf, eocd])
}

describe("kilo-antigravity MCP server", () => {
  test("handles initialize, resources, overview, search, redacted memory, and documents", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kilo-agy-unit-"))
    const env = { KILO_ANTIGRAVITY_DATA_DIR: tmp }

    try {
      const init = await dispatchRpc(
        { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } },
        env,
      )
      expect(init?.result).toMatchObject({
        protocolVersion: "2025-03-26",
        serverInfo: { name: "kilo-antigravity" },
      })

      const resList = await dispatchRpc({ jsonrpc: "2.0", id: 2, method: "resources/list" }, env)
      const resources = (resList?.result as { resources: Array<{ uri: string }> }).resources
      expect(resources.map((r) => r.uri)).toEqual([DASHBOARD_URI])

      const resRead = await dispatchRpc(
        { jsonrpc: "2.0", id: 3, method: "resources/read", params: { uri: DASHBOARD_URI } },
        env,
      )
      const html = (resRead?.result as { contents: Array<{ text: string }> }).contents.at(0)?.text ?? ""
      expect(html).toContain("Kilo Code · Antigravity Bridge")

      const srch = await dispatchRpc(
        {
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: {
            name: "kilo_code_search",
            arguments: {
              workspace: REPO_ROOT,
              path: "packages/kilo-antigravity",
              query: "redactSecrets extractUserinfo",
              limit: 4,
            },
          },
        },
        env,
      )
      const srchText = ((srch?.result as { content: Array<{ text: string }> }).content.at(0)?.text) ?? ""
      expect(srchText).toContain("packages/kilo-antigravity/src/memory.ts")

      const saved = await dispatchRpc(
        {
          jsonrpc: "2.0",
          id: 5,
          method: "tools/call",
          params: {
            name: "kilo_memory_save",
            arguments: {
              action: "remember",
              workspace: REPO_ROOT,
              category: "project",
              key: "v2_architecture_rule",
              text: "Target origin/v2 for PRs and scrub tokens like api_key=sk-abcdefghijklmnopqrstuvwxyz123456",
            },
          },
        },
        env,
      )
      const saveText = ((saved?.result as { content: Array<{ text: string }> }).content.at(0)?.text) ?? ""
      expect(saveText).toContain("[redacted]")
      expect(saveText).not.toContain("sk-abcdef")

      const recalled = await dispatchRpc(
        {
          jsonrpc: "2.0",
          id: 6,
          method: "tools/call",
          params: {
            name: "kilo_memory_recall",
            arguments: { mode: "typed", workspace: REPO_ROOT, query: "architecture v2" },
          },
        },
        env,
      )
      const recallText = ((recalled?.result as { content: Array<{ text: string }> }).content.at(0)?.text) ?? ""
      expect(recallText).toContain("v2_architecture_rule")

      const xlsxPath = path.join(tmp, "metrics.xlsx")
      fs.writeFileSync(
        xlsxPath,
        buildZip([
          { name: "xl/sharedStrings.xml", content: "<sst><si><t>Suite</t></si><si><t>Private</t></si></sst>" },
          {
            name: "xl/_rels/workbook.xml.rels",
            content:
              '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>',
          },
          {
            name: "xl/workbook.xml",
            content:
              '<workbook><sheets><sheet name="Public" r:id="rId1"/><sheet name="HiddenTab" state="hidden" r:id="rId2"/></sheets></workbook>',
          },
          {
            name: "xl/worksheets/sheet1.xml",
            content:
              '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>99</v></c></row></sheetData></worksheet>',
          },
          {
            name: "xl/worksheets/sheet2.xml",
            content: '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>1</v></c></row></sheetData></worksheet>',
          },
        ]),
      )

      const doc = await dispatchRpc(
        {
          jsonrpc: "2.0",
          id: 7,
          method: "tools/call",
          params: { name: "kilo_read_document", arguments: { path: xlsxPath } },
        },
        env,
      )
      const docText = ((doc?.result as { content: Array<{ text: string }> }).content.at(0)?.text) ?? ""
      expect(docText).toContain("--- Sheet: Public ---\nSuite\t99")
      expect(docText).not.toContain("HiddenTab")
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  test("spawns stdio binary launcher and serves tools/list over newline JSON-RPC", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kilo-agy-stdio-"))
    const child = spawn("/bin/sh", [LAUNCHER], {
      env: { ...process.env, KILO_ANTIGRAVITY_DATA_DIR: tmp },
      stdio: ["pipe", "pipe", "pipe"],
    })

    try {
      const deferred = Promise.withResolvers<{ id: number; result: { tools: Array<{ name: string }> } }>()
      let buf = ""
      child.stdout.setEncoding("utf8")
      child.stdout.on("data", (chunk: string) => {
        buf += chunk
        const nl = buf.indexOf("\n")
        if (nl >= 0) {
          deferred.resolve(JSON.parse(buf.slice(0, nl)) as { id: number; result: { tools: Array<{ name: string }> } })
        }
      })
      child.on("error", deferred.reject)
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) + "\n")
      const reply = await deferred.promise

      expect(reply.result.tools.some((t) => t.name === "kilo_dashboard")).toBe(true)
      expect(reply.result.tools.some((t) => t.name === "kilo_code_search")).toBe(true)
    } finally {
      child.stdin.end()
      child.kill()
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
