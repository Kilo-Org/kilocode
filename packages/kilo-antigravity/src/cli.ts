#!/usr/bin/env node
import { dispatchRpc, type JsonRpcRequest, type JsonRpcResponse } from "./server.ts"

const envSnapshot: Record<string, string | undefined> = { ...process.env }
let headerFraming = false
let buffer: Buffer = Buffer.alloc(0)

function writeResponse(res: JsonRpcResponse): void {
  const payload = JSON.stringify(res)
  if (headerFraming) {
    const len = Buffer.byteLength(payload, "utf8")
    process.stdout.write(`Content-Length: ${len}\r\n\r\n${payload}`)
    return
  }
  process.stdout.write(`${payload}\n`)
}

function handleRawJson(raw: string): void {
  let parsed: JsonRpcRequest
  try {
    parsed = JSON.parse(raw) as JsonRpcRequest
  } catch (err) {
    console.error("[kilo-antigravity] invalid JSON-RPC message:", err)
    return
  }
  void dispatchRpc(parsed, envSnapshot).then(
    (res) => {
      if (res) writeResponse(res)
    },
    (err: unknown) => {
      console.error("[kilo-antigravity] unhandled RPC error:", err)
    },
  )
}

function consumeHeaderFrame(): boolean {
  const sep = buffer.indexOf("\r\n\r\n")
  if (sep < 0) return false
  const header = buffer.subarray(0, sep).toString("utf8")
  const len = Number(header.match(/Content-Length:\s*(\d+)/i)?.at(1) ?? 0)
  const end = sep + 4 + len
  if (buffer.length < end) return false
  const body = buffer.subarray(sep + 4, end).toString("utf8")
  buffer = Buffer.from(buffer.subarray(end))
  handleRawJson(body)
  return true
}

function consumeLineFrame(): boolean {
  const nl = buffer.indexOf(0x0a)
  if (nl < 0) return false
  const line = buffer.subarray(0, nl).toString("utf8").trim()
  buffer = Buffer.from(buffer.subarray(nl + 1))
  if (line) handleRawJson(line)
  return true
}

function drain(): void {
  while (buffer.length > 0) {
    const head = buffer.subarray(0, Math.min(buffer.length, 32)).toString("utf8")
    if (head.startsWith("Content-Length:")) {
      headerFraming = true
      if (!consumeHeaderFrame()) return
      continue
    }
    if (!consumeLineFrame()) return
  }
}

process.stdin.on("data", (chunk: Buffer) => {
  buffer = Buffer.concat([buffer, chunk])
  drain()
})
