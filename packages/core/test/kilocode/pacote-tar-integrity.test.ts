import { describe, expect, test } from "bun:test"
import crypto from "node:crypto"
import fs from "node:fs/promises"
import http from "node:http"
import { createRequire } from "node:module"
import os from "node:os"
import path from "node:path"

interface PacoteModule {
  extract(
    spec: string,
    dest: string,
    opts: { integrity?: string; cache: string; fetchRetries?: number },
  ): Promise<{ resolved: string; integrity?: string }>
}

interface TarModule {
  c(opts: { gzip: boolean; file: string; cwd: string }, files: string[]): Promise<void>
}

const coreReq = createRequire(import.meta.url)
const arboristReq = createRequire(coreReq.resolve("@npmcli/arborist"))
const pacote = arboristReq("pacote") as PacoteModule
const tar = createRequire(arboristReq.resolve("pacote"))("tar") as TarModule

async function createMultiChunkTarball(dir: string) {
  const src = path.join(dir, "src")
  await fs.mkdir(path.join(src, "package"), { recursive: true })
  await fs.writeFile(
    path.join(src, "package", "package.json"),
    JSON.stringify({ name: "pacote-integrity-fixture", version: "1.0.0" }),
  )
  // > 256 KB incompressible payload so the tarball spans multiple stream chunks.
  await fs.writeFile(path.join(src, "package", "blob.bin"), crypto.randomBytes(300_000))
  const tgz = path.join(dir, "pkg.tgz")
  await tar.c({ gzip: true, file: tgz, cwd: src }, ["package"])
  const bytes = await fs.readFile(tgz)
  const integrity = `sha512-${crypto.createHash("sha512").update(bytes).digest("base64")}`
  return { tgz, bytes, integrity }
}

describe("pacote tar@8 extraction integrity and error handling", () => {
  test("drains the tarball stream so wrong integrity on a multi-chunk archive rejects with EINTEGRITY", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "pacote-integrity-"))
    const uncaught: unknown[] = []
    const onUncaught = (err: unknown) => uncaught.push(err)
    process.on("uncaughtException", onUncaught)
    process.on("unhandledRejection", onUncaught)
    try {
      const { tgz, integrity } = await createMultiChunkTarball(tmp)
      const validOut = path.join(tmp, "valid")
      await pacote.extract(`file:${tgz}`, validOut, { integrity, cache: path.join(tmp, "c-valid") })
      expect(await fs.stat(path.join(validOut, "blob.bin"))).toBeTruthy()

      const badIntegrity = `sha512-${crypto.createHash("sha512").update("wrong").digest("base64")}`
      let caught: unknown
      try {
        await pacote.extract(`file:${tgz}`, path.join(tmp, "bad"), {
          integrity: badIntegrity,
          cache: path.join(tmp, "c-bad"),
        })
      } catch (err) {
        caught = err
      }
      expect(caught).toBeInstanceOf(Error)
      expect((caught as { code?: string }).code).toBe("EINTEGRITY")
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(uncaught).toHaveLength(0)
    } finally {
      process.off("uncaughtException", onUncaught)
      process.off("unhandledRejection", onUncaught)
      await fs.rm(tmp, { recursive: true, force: true })
    }
  })

  test("attaches a permanent error listener so mid-response connection resets reject without uncaught exceptions", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "pacote-reset-"))
    const uncaught: unknown[] = []
    const onUncaught = (err: unknown) => uncaught.push(err)
    process.on("uncaughtException", onUncaught)
    process.on("unhandledRejection", onUncaught)
    let server: http.Server | undefined
    try {
      const { bytes } = await createMultiChunkTarball(tmp)
      server = http.createServer((req, res) => {
        res.writeHead(200, { "content-type": "application/gzip", "content-length": String(bytes.length) })
        res.write(bytes.subarray(0, 16_384))
        setTimeout(() => req.socket.destroy(), 5)
      })
      await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", () => resolve()))
      const address = server.address()
      if (!address || typeof address === "string") throw new Error("expected TCP server address")

      for (let i = 0; i < 5; i++) {
        let rejected = false
        try {
          await pacote.extract(`http://127.0.0.1:${address.port}/pkg-${i}.tgz`, path.join(tmp, `out-${i}`), {
            cache: path.join(tmp, `cache-${i}`),
            fetchRetries: 0,
          })
        } catch {
          rejected = true
        }
        expect(rejected).toBe(true)
      }
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(uncaught).toHaveLength(0)
    } finally {
      server?.close()
      process.off("uncaughtException", onUncaught)
      process.off("unhandledRejection", onUncaught)
      await fs.rm(tmp, { recursive: true, force: true })
    }
  })
})
