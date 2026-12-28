import { afterEach, expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

const roots: string[] = []
const servers: { stop: () => void }[] = []
const version = "1.2.3"
const branch = `jetbrains/release/v${version}`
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
const section = "## [1.2.3] - 2026-12-16\n\n### Changed\n- Reviewed release notes.\n"
const unchanged = "## [1.2.3] - 2026-12-15\n\n### Changed\n- Generated notes.\n"

afterEach(async () => {
  for (const server of servers.splice(0)) server.stop()
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

test("creates the changelog edit with GitHub's signed commit mutation", async () => {
  const calls: { method: string; url: string; body: string }[] = []
  const result = await run(async (request) => {
    const url = new URL(request.url)
    calls.push({ method: request.method, url: `${url.pathname}${url.search}`, body: await request.text() })
    return api(request, Response.json({ data: { createCommitOnBranch: { commit: { oid } } } }))
  })

  expect(result.stderr).toBe("")
  expect(result.code).toBe(0)
  expect(result.stdout).toContain(`Committed changelog update ${oid}`)
  expect(calls.map((item) => `${item.method} ${item.url}`)).toEqual([
    "GET /repos/Kilo-Org/kilocode/git/ref/heads/jetbrains/release/v1.2.3",
    `GET /repos/Kilo-Org/kilocode/contents/packages/kilo-jetbrains/CHANGELOG.md?ref=${head}`,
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

test("does not create a commit when the changelog section is unchanged", async () => {
  const calls: string[] = []
  const result = await run(async (request) => {
    const url = new URL(request.url)
    calls.push(`${request.method} ${url.pathname}${url.search}`)
    return api(request, Response.json({ data: { createCommitOnBranch: { commit: { oid } } } }))
  }, unchanged)

  expect(result.stderr).toBe("")
  expect(result.code).toBe(0)
  expect(result.stdout).toContain("CHANGELOG.md already contains the provided section")
  expect(calls).toEqual([
    "GET /repos/Kilo-Org/kilocode/git/ref/heads/jetbrains/release/v1.2.3",
    `GET /repos/Kilo-Org/kilocode/contents/packages/kilo-jetbrains/CHANGELOG.md?ref=${head}`,
  ])
})

test("removes CONTEXT comments from the committed changelog", async () => {
  const calls: string[] = []
  const draft = `${section.trim()}\n\n<!-- CONTEXT - deleted automatically on commit.\n- #1234 source context\n-->\n`
  const result = await run(async (request) => {
    if (new URL(request.url).pathname === "/graphql") calls.push(await request.text())
    return api(request, Response.json({ data: { createCommitOnBranch: { commit: { oid } } } }))
  }, draft)

  expect(result.stderr).toBe("")
  expect(result.code).toBe(0)
  const payload: unknown = JSON.parse(calls.at(0) ?? "")
  const variables = field(payload, "variables")
  const input = field(variables, "input")
  const changes = field(input, "fileChanges")
  const additions = field(changes, "additions")
  const first = Array.isArray(additions) ? additions.at(0) : undefined
  const encoded = field(first, "contents")
  const content = Buffer.from(typeof encoded === "string" ? encoded : "", "base64").toString()
  expect(content).toContain("- Reviewed release notes.")
  expect(content).not.toContain("CONTEXT")
  expect(content).not.toContain("#1234")
})

test("reports a missing release branch", async () => {
  const result = await run(() => Response.json({ message: "Not Found" }, { status: 404 }))

  expect(result.code).not.toBe(0)
  expect(result.stderr).toContain(`Release branch ${branch} does not exist: Not Found`)
})

test("reports a non-JSON GitHub error response", async () => {
  const result = await run((request) => {
    const url = new URL(request.url)
    if (url.pathname.endsWith(`/git/ref/heads/${branch}`)) {
      return new Response("<html>Bad Gateway</html>", { status: 502 })
    }
    return Response.json({ message: "Not Found" }, { status: 404 })
  })

  expect(result.code).not.toBe(0)
  expect(result.stderr).toContain(`Could not read ${branch}: <html>Bad Gateway</html>`)
  expect(result.stderr).not.toContain("SyntaxError")
})

test("reports stale branch heads returned by GraphQL", async () => {
  const result = await run((request) =>
    api(request, Response.json({ errors: [{ message: "Expected branch head did not match" }] })),
  )

  expect(result.code).not.toBe(0)
  expect(result.stderr).toContain(`Could not commit changelog to ${branch}: Expected branch head did not match`)
})

test("reports a changelog with no requested version section", async () => {
  const text = current.replace(/\n## \[1\.2\.3\][\s\S]*?(?=\n## \[1\.2\.2\])/, "")
  const result = await run((request) =>
    api(request, Response.json({ data: { createCommitOnBranch: { commit: { oid } } } }), text),
  )

  expect(result.code).not.toBe(0)
  expect(result.stderr).toContain(`CHANGELOG.md is missing a section for ${version} on ${branch}`)
})

test("reports malformed changelog and GraphQL responses", async () => {
  const content = await run((request) => {
    const url = new URL(request.url)
    if (url.pathname.endsWith(`/git/ref/heads/${branch}`)) return Response.json({ object: { sha: head } })
    return Response.json({ encoding: "base64" })
  })
  expect(content.code).not.toBe(0)
  expect(content.stderr).toContain(`Malformed response reading packages/kilo-jetbrains/CHANGELOG.md at ${head}`)

  const graph = await run((request) => api(request, Response.json({ data: { createCommitOnBranch: {} } })))
  expect(graph.code).not.toBe(0)
  expect(graph.stderr).toContain("malformed GraphQL response: expected a 40-character commit OID")
})

function api(request: Request, graph: Response, text = current) {
  const url = new URL(request.url)
  if (url.pathname.endsWith(`/git/ref/heads/${branch}`)) return Response.json({ object: { sha: head } })
  if (url.pathname.endsWith("/contents/packages/kilo-jetbrains/CHANGELOG.md")) {
    return Response.json({ content: Buffer.from(text).toString("base64"), encoding: "base64" })
  }
  if (url.pathname === "/graphql") return graph
  return Response.json({ message: "Not Found" }, { status: 404 })
}

function field(value: unknown, key: string) {
  return typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined
}

async function run(fetch: (request: Request) => Response | Promise<Response>, input = section) {
  const root = await mkdtemp(path.join(os.tmpdir(), "jetbrains-changelog-"))
  roots.push(root)
  const file = path.join(root, "section.md")
  await writeFile(file, input)

  const server = Bun.serve({ port: 0, fetch })
  servers.push(server)
  const script = path.resolve(import.meta.dir, "../../.kilo/skills/release-jetbrains/script/update-changelog.ts")
  const proc = Bun.spawn([process.execPath, script, "--version", version, "--file", file], {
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
  return { code, stdout, stderr }
}
