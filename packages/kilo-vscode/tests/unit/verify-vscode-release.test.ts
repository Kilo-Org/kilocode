import { afterEach, describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { createWriteStream } from "node:fs"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import type { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"

const dirs: string[] = []
const require = createRequire(import.meta.url)
const load = createRequire(require.resolve("@vscode/vsce"))
const Yazl = (
  load("yazl") as {
    ZipFile: new () => {
      outputStream: Readable
      addBuffer(data: Buffer, path: string): void
      end(): void
    }
  }
).ZipFile

const packageRoot = resolve(import.meta.dir, "../..")
const script = join(packageRoot, "script/verify-vscode-release.ts")
const version = "7.11.3"
const target = "win32-x64"
const commit = "d".repeat(40)
const artifact = `kilo-vscode-${target}.vsix`

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

function sha(data: Uint8Array | string) {
  return createHash("sha256").update(data).digest("hex")
}

async function zip(file: string, entries: Array<{ path: string; content: Buffer | string }>) {
  const archive = new Yazl()
  for (const entry of entries) {
    archive.addBuffer(typeof entry.content === "string" ? Buffer.from(entry.content) : entry.content, entry.path)
  }
  const output = pipeline(archive.outputStream, createWriteStream(file))
  archive.end()
  await output
}

type Fixture = {
  sidecar: {
    metadata: {
      component: { name: string; version: string; hashes: Array<{ alg: string; content: string }> }
      properties: Array<{ name: string; value: string }>
    }
  }
  evidence: {
    version: string
    product: string
    generated: string
    expected: number
    entries: Array<Record<string, unknown>>
  }
  core: Buffer
}

async function fixture(mutate?: (state: Fixture) => void) {
  const dir = await mkdtemp(join(tmpdir(), "kilo-vscode-release-"))
  dirs.push(dir)
  const core = Buffer.from("embedded-core")
  const vsix = join(dir, artifact)
  await zip(vsix, [
    { path: "extension/package.json", content: JSON.stringify({ name: "kilo-code", publisher: "kilocode", version }) },
    { path: "extension/bin/kilo.exe", content: core },
  ])
  const bytes = await Bun.file(vsix).bytes()
  const vsixSha = sha(bytes)
  const state: Fixture = {
    sidecar: {
      metadata: {
        component: {
          name: "kilo-code",
          version,
          hashes: [{ alg: "SHA-256", content: vsixSha }],
        },
        properties: [
          { name: "kilocode:subject:name", value: artifact },
          { name: "kilocode:subject:sha256", value: vsixSha },
          { name: "kilocode:subject:size", value: String(bytes.length) },
          { name: "kilocode:target:platform", value: target },
          { name: "kilocode:embedded:cli", value: "windows-x64" },
          { name: "kilocode:release:version", value: version },
          { name: "kilocode:release:channel", value: "latest" },
          { name: "kilocode:build:commit", value: commit },
          { name: "kilocode:build:run", value: "123456" },
          { name: "kilocode:build:workflow", value: "publish" },
        ],
      },
    },
    evidence: {
      version,
      product: "vscode",
      generated: "2026-12-23T00:00:00.000Z",
      expected: 1,
      entries: [
        {
          artifact,
          sha256: vsixSha,
          size: bytes.length,
          sbom: `${artifact}.cdx.json`,
          sbomSha256: "",
          target,
        },
      ],
    },
    core,
  }
  mutate?.(state)
  const sidecar = join(dir, `${artifact}.cdx.json`)
  await writeFile(sidecar, `${JSON.stringify(state.sidecar, null, 2)}\n`)
  const sidecarSha = sha(await Bun.file(sidecar).bytes())
  const entry = state.evidence.entries[0]!
  if (entry.sbomSha256 === "") entry.sbomSha256 = sidecarSha
  const evidence = join(dir, "vscode-sbom-evidence.json")
  await writeFile(evidence, `${JSON.stringify(state.evidence, null, 2)}\n`)
  const cli = join(dir, "kilo-windows-x64.zip")
  await zip(cli, [{ path: "kilo.exe", content: state.core }])
  const out = join(dir, "out")
  await mkdir(out, { recursive: true })
  return { dir, vsix, sidecar, evidence, cli, out, vsixSha, coreSha: sha(state.core), vsixCoreSha: sha(core) }
}

async function verify(input: Awaited<ReturnType<typeof fixture>>) {
  const child = Bun.spawn(
    [
      process.execPath,
      script,
      "--verify-only",
      "--profile",
      "customer-pilot",
      "--vsix",
      input.vsix,
      "--evidence",
      input.evidence,
      "--sidecar",
      input.sidecar,
      "--core-archive",
      input.cli,
      "--version",
      version,
      "--target",
      target,
      "--source-commit",
      commit,
      "--out",
      input.out,
    ],
    { cwd: packageRoot, stdout: "pipe", stderr: "pipe" },
  )
  const [exit, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ])
  const identity = await Bun.file(join(input.out, "identity.json"))
    .json()
    .catch(() => undefined)
  const text = await Bun.file(join(input.out, "summary.md"))
    .text()
    .catch(() => "")
  return { exit, stdout, stderr, identity, text }
}

describe("verify-vscode-release identity verification", () => {
  test("verifies a packaged VSIX against its published evidence, sidecar and CLI archive", async () => {
    const input = await fixture()
    const result = await verify(input)
    expect(result.exit).toBe(0)
    expect(result.stderr).toBe("")
    expect(result.identity).toMatchObject({
      ok: true,
      sourceRevision: commit,
      expectedSourceCommit: commit,
      artifact: {
        file: artifact,
        size: expect.any(Number),
        sha256: input.vsixSha,
        extensionVersion: version,
        embeddedCore: {
          entry: "extension/bin/kilo.exe",
          sha256: input.coreSha,
          archive: "kilo-windows-x64.zip",
          archiveSha256: input.coreSha,
        },
      },
      sidecar: { file: `${artifact}.cdx.json` },
      profile: {
        id: "customer-pilot",
        selectors: [
          "BIN-04-ask",
          "BIN-24-org-manual-approval",
          "BIN-03-local-ask-org-allow",
          "CUS-01-git-allow",
          "CUS-02-get-content-strictest-ask",
        ],
      },
      problems: [],
    })
    expect(result.text).toContain("Status: VERIFIED (identity verified only)")
    expect(result.text).toContain(input.vsixSha)
    expect(result.text).toContain(input.coreSha)
    expect(await Bun.file(join(input.out, "report.json")).exists()).toBe(false)
  })

  test("fails on a release version mismatch in the evidence manifest", async () => {
    const input = await fixture((state) => {
      state.evidence.version = "7.11.2"
    })
    const result = await verify(input)
    expect(result.exit).toBe(1)
    expect(result.identity).toMatchObject({ ok: false })
    expect(result.identity.problems).toContain("evidence version 7.11.2 does not match release 7.11.3")
    expect(result.text).toContain("Status: FAILED (identity failure)")
  })

  test("fails on VSIX digest drift from the evidence manifest", async () => {
    const input = await fixture((state) => {
      state.evidence.entries[0]!.sha256 = "e".repeat(64)
    })
    const result = await verify(input)
    expect(result.exit).toBe(1)
    expect(result.identity.problems).toContain(
      `VSIX SHA-256 ${input.vsixSha} does not match evidence ${"e".repeat(64)}`,
    )
  })

  test("fails when the embedded Core differs from the released CLI archive", async () => {
    const input = await fixture((state) => {
      state.core = Buffer.from("different-core")
    })
    const result = await verify(input)
    expect(result.exit).toBe(1)
    expect(result.identity.problems).toContain(
      `embedded Core SHA-256 ${input.vsixCoreSha} does not match released CLI archive ${input.coreSha}`,
    )
  })

  test("fails when the sidecar source revision differs from the expected commit", async () => {
    const input = await fixture((state) => {
      const property = state.sidecar.metadata.properties.find((item) => item.name === "kilocode:build:commit")
      if (property) property.value = "f".repeat(40)
    })
    const result = await verify(input)
    expect(result.exit).toBe(1)
    expect(result.identity.problems).toContain(
      `sidecar build commit ${"f".repeat(40)} does not match expected source ${commit}`,
    )
  })
})
