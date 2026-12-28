#!/usr/bin/env bun

import { $ } from "bun"
import { parseArgs } from "util"

const repo = process.env.GH_REPO ?? process.env.GITHUB_REPOSITORY ?? "Kilo-Org/kilocode"
const path = "packages/kilo-jetbrains/CHANGELOG.md"
const api = (process.env.GITHUB_API_URL ?? "https://api.github.com").replace(/\/$/, "")
const { values } = parseArgs({
  args: Bun.argv.slice(2),
  options: {
    version: { type: "string" },
    file: { type: "string" },
    help: { type: "boolean", short: "h", default: false },
  },
})

if (values.help) {
  console.log(
    `Usage: bun .kilo/skills/release-jetbrains/script/update-changelog.ts --version <version> --file <section.md>`,
  )
  process.exit(0)
}

const ver = values.version
const file = values.file
if (!ver) throw new Error("--version is required")
if (!file) throw new Error("--file is required")

const branch = `jetbrains/release/v${ver}`
const section = strip((await Bun.file(file).text()).trim())
validate(section, ver)
const token = process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN ?? (await $`gh auth token`.text()).trim()

const ref = await call(`/repos/${repo}/git/ref/heads/${branch}`)
if (ref.status === 404) throw new Error(`Release branch ${branch} does not exist: ${detail(ref.body) || ref.text}`)
if (ref.status !== 200) throw new Error(`Could not read ${branch}: ${detail(ref.body) || ref.text}`)
const head = field(field(ref.body, "object"), "sha")
if (typeof head !== "string" || !/^[0-9a-f]{40}$/.test(head)) {
  throw new Error(`Malformed response reading ${branch}: expected a 40-character head OID`)
}

const current = await call(`/repos/${repo}/contents/${path}?ref=${encodeURIComponent(head)}`)
if (current.status !== 200) {
  throw new Error(`Could not read ${path} at ${head} from ${branch}: ${detail(current.body) || current.text}`)
}
const encoding = field(current.body, "encoding")
const content = field(current.body, "content")
if (encoding !== "base64" || typeof content !== "string") {
  throw new Error(`Malformed response reading ${path} at ${head}: expected base64 content`)
}
const text = Buffer.from(content.replace(/\s/g, ""), "base64").toString("utf8")
const pattern = regex(ver)
if (!pattern.test(text)) throw new Error(`${path} is missing a section for ${ver} on ${branch}`)

const next =
  text
    .replace(pattern, `\n${section}\n`)
    .replace(/\n{3,}/g, "\n\n")
    .trimEnd() + "\n"
if (next === text) {
  console.log("CHANGELOG.md already contains the provided section")
  process.exit(0)
}

const message = `docs(jetbrains): edit changelog for v${ver}`
const commit = await call("/graphql", {
  method: "POST",
  body: {
    query: `mutation ($input: CreateCommitOnBranchInput!) {
      createCommitOnBranch(input: $input) { commit { oid } }
    }`,
    variables: {
      input: {
        branch: { repositoryNameWithOwner: repo, branchName: `refs/heads/${branch}` },
        expectedHeadOid: head,
        message: { headline: message },
        fileChanges: { additions: [{ path, contents: Buffer.from(next).toString("base64") }] },
      },
    },
  },
})
const oid = field(field(field(field(commit.body, "data"), "createCommitOnBranch"), "commit"), "oid")
if (commit.status !== 200 || typeof oid !== "string" || !/^[0-9a-f]{40}$/.test(oid)) {
  const details = field(commit.body, "errors")
  const errors = Array.isArray(details)
    ? details
        .flatMap((item) => {
          const text = detail(item)
          return text ? [text] : []
        })
        .join("; ")
    : ""
  const reason =
    errors ||
    detail(commit.body) ||
    (commit.status === 200 ? "malformed GraphQL response: expected a 40-character commit OID" : commit.text)
  throw new Error(`Could not commit changelog to ${branch}: ${reason}`)
}
console.log(`Committed changelog update ${oid} to ${branch}`)

function strip(text: string) {
  return text.replace(/<!--\s*CONTEXT[\s\S]*?-->/g, "").trim()
}

function validate(section: string, ver: string) {
  if (!section.startsWith(`## [${ver}]`)) throw new Error(`Section must start with ## [${ver}]`)
  if (!/^### (Added|Fixed|Changed)$/m.test(section)) {
    throw new Error("Section must contain at least one Added, Fixed, or Changed heading")
  }
}

function regex(ver: string) {
  const safe = ver.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  return new RegExp(`\n?## \\[${safe}\\][\\s\\S]*?(?=\n## \\[|$)`)
}

async function call(route: string, init: { method?: string; body?: unknown } = {}) {
  const res = await fetch(`${api}${route}`, {
    method: init.method ?? "GET",
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "content-type": "application/json",
      "user-agent": "kilo-jetbrains-release",
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  })
  const text = await res.text()
  const body: unknown = (() => {
    if (!text) return undefined
    try {
      return JSON.parse(text)
    } catch (err) {
      if (err instanceof SyntaxError) return undefined
      throw err
    }
  })()
  return { status: res.status, text, body }
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

function field(value: unknown, key: string) {
  return record(value) ? value[key] : undefined
}

function detail(value: unknown) {
  const text = field(value, "message")
  return typeof text === "string" ? text : ""
}
