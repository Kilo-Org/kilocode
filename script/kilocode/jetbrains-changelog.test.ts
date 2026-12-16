import { afterEach, expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

const roots: string[] = []
const servers: { stop: () => void }[] = []

afterEach(async () => {
  for (const server of servers.splice(0)) server.stop()
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

test("creates the changelog edit with GitHub's signed commit mutation", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "jetbrains-changelog-"))
  roots.push(root)
  const file = path.join(root, "section.md")
  await writeFile(file, "## [1.2.3] - 2026-12-16\n\n### Changed\n- Reviewed release notes.\n")

  const head = "0123456789abcdef0123456789abcdef01234567"
  const oid = "89abcdef0123456789abcdef0123456789abcdef"
  const current = [
    "# Changelog",
    "",
    "## [Unreleased]",
    "",
    "## [1.2.3] - 2026-12-15",
    "",
    "### Changed",
    "- Generated notes.",
    "",
    "## [1.2.2] - 2026-12-01",
    "",
    "### Fixed",
    "- Previous fix.",
    "",
  ].join("\n")
  const calls: { method: string; url: string; body: string }[] = []
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const url = new URL(request.url)
      const body = await request.text()
      calls.push({ method: request.method, url: `${url.pathname}${url.search}`, body })
      if (url.pathname.endsWith("/git/ref/heads/jetbrains/release/v1.2.3")) {
        return Response.json({ object: { sha: head } })
      }
      if (url.pathname.endsWith("/contents/packages/kilo-jetbrains/CHANGELOG.md")) {
        return Response.json({ content: Buffer.from(current).toString("base64"), encoding: "base64" })
      }
      if (url.pathname === "/graphql") {
        return Response.json({ data: { createCommitOnBranch: { commit: { oid } } } })
      }
      return Response.json({ message: "Not Found" }, { status: 404 })
    },
  })
  servers.push(server)

  const script = path.resolve(import.meta.dir, "../../.kilo/skills/release-jetbrains/script/update-changelog.ts")
  const proc = Bun.spawn([process.execPath, script, "--version", "1.2.3", "--file", file], {
    cwd: path.resolve(import.meta.dir, "../.."),
    env: {
      ...process.env,
      GH_REPO: "Kilo-Org/kilocode",
      GH_TOKEN: "test-token",
      GITHUB_API_URL: server.url.toString().replace(/\/$/, ""),
    },
    stdout: "pipe",
    stderr: "pipe",
  })
  const [code, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ])

  expect(stderr).toBe("")
  expect(code).toBe(0)
  expect(stdout).toContain(`Committed changelog update ${oid}`)
  expect(calls.map((item) => `${item.method} ${item.url}`)).toEqual([
    "GET /repos/Kilo-Org/kilocode/git/ref/heads/jetbrains/release/v1.2.3",
    "GET /repos/Kilo-Org/kilocode/contents/packages/kilo-jetbrains/CHANGELOG.md?ref=jetbrains%2Frelease%2Fv1.2.3",
    "POST /graphql",
  ])

  const next = current.replace(
    "## [1.2.3] - 2026-12-15\n\n### Changed\n- Generated notes.",
    "## [1.2.3] - 2026-12-16\n\n### Changed\n- Reviewed release notes.",
  )
  const payload: unknown = JSON.parse(calls.at(-1)?.body ?? "")
  expect(payload).toEqual({
    query: `mutation ($input: CreateCommitOnBranchInput!) {
      createCommitOnBranch(input: $input) { commit { oid } }
    }`,
    variables: {
      input: {
        branch: {
          repositoryNameWithOwner: "Kilo-Org/kilocode",
          branchName: "refs/heads/jetbrains/release/v1.2.3",
        },
        expectedHeadOid: head,
        message: { headline: "docs(jetbrains): edit changelog for v1.2.3" },
        fileChanges: {
          additions: [
            {
              path: "packages/kilo-jetbrains/CHANGELOG.md",
              contents: Buffer.from(next).toString("base64"),
            },
          ],
        },
      },
    },
  })
})
