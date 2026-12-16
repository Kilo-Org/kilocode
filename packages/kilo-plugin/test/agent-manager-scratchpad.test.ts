import { afterEach, expect, test } from "bun:test"
import { KiloAgentManagerRpc } from "@opencode/schema/kilocode/agent-manager"
import { SessionID } from "@opencode/schema/session-id"
import { Effect } from "effect"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { SwarmDocuments } from "../src/agent-manager/documents"
import { Scratchpad } from "../src/agent-manager/scratchpad"

const dirs: string[] = []
const owner = SessionID.make("ses_parent")

function fixture() {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "scratchpad-"))
  dirs.push(data)
  const dir = Scratchpad.directory(data, owner)!
  const lookup: Scratchpad.SessionLookup = (id) =>
    Effect.succeed(id === owner ? { id } : { id, metadata: { [KiloAgentManagerRpc.SCRATCHPAD_METADATA_KEY]: owner } })
  return { data, dir, lookup }
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

test("only explicit delegation resolves a missing scratchpad, and unsafe IDs cannot redirect it", async () => {
  const input = fixture()
  expect(Scratchpad.directory(input.data, "../outside")).toBeUndefined()
  expect(await Effect.runPromise(Scratchpad.resolve({ ...input, sessionID: owner }))).toBeUndefined()
  const sessionID = SessionID.make("ses_worker")
  expect(await Effect.runPromise(Scratchpad.resolve({ ...input, sessionID }))).toEqual({
    id: owner,
    dir: input.dir,
    owner: false,
  })
  expect(fs.existsSync(input.dir)).toBe(false)
})

test.each(["scratchpads", "session"])("rejects a linked %s root for owners and delegated workers", async (level) => {
  const input = fixture()
  const link = level === "scratchpads" ? path.dirname(input.dir) : input.dir
  const outside = path.join(input.data, "outside")
  const target = level === "scratchpads" ? path.join(outside, owner) : outside
  fs.mkdirSync(path.join(target, "skills"), { recursive: true })
  fs.writeFileSync(path.join(target, "AGENTS.md"), "outside instructions")
  fs.writeFileSync(path.join(target, "skills", "test.md"), "outside skill")
  fs.mkdirSync(path.dirname(link), { recursive: true })
  fs.symlinkSync(outside, link, "junction")

  for (const sessionID of [owner, SessionID.make("ses_worker")]) {
    expect(await Effect.runPromise(Scratchpad.resolve({ ...input, sessionID }))).toBeUndefined()
  }
  expect(Scratchpad.ensure(input.dir)).toBe(false)
  expect(Scratchpad.readAgentsFile(input.dir)).toBeUndefined()
  expect(Scratchpad.discoverSkills(input.dir)).toEqual([])
  expect(Scratchpad.remove(input.data, owner)).toBe(false)
  expect(fs.readFileSync(path.join(target, "AGENTS.md"), "utf8")).toBe("outside instructions")
})

test("reads only the first 32 KiB of AGENTS.md without splitting UTF-8 characters", async () => {
  const input = fixture()
  await Effect.runPromise(Scratchpad.ensureForStart({ ...input, sessionID: SessionID.make("ses_worker") }))
  const file = path.join(input.dir, "AGENTS.md")
  const prefix = "a".repeat(32 * 1024 - 1)
  fs.writeFileSync(file, `${prefix}€tail`)
  const text = Scratchpad.readAgentsFile(input.dir)
  expect(text).toContain(`${prefix}\n\n[Truncated at 32 KiB`)
  expect(text).not.toContain("tail")
  fs.writeFileSync(file, `${" ".repeat(32 * 1024)}hidden after leading whitespace`)
  expect(Scratchpad.readAgentsFile(input.dir)).toBeUndefined()
  expect(Scratchpad.remove(input.data, owner)).toBe(true)
})

test("indexes skill prefixes and bounds both frontmatter and body summaries", () => {
  const skills = path.join(fixture().dir, "skills")
  fs.mkdirSync(path.join(skills, "check"), { recursive: true })
  fs.writeFileSync(
    path.join(skills, "check", "SKILL.md"),
    `---\nname: ${"n".repeat(100)}\ndescription: ${"d".repeat(500)}\n---\nBody`,
  )
  fs.writeFileSync(path.join(skills, "flat.md"), "f".repeat(500))
  fs.writeFileSync(path.join(skills, "large.md"), `${"# heading\n".repeat(5000)}hidden summary`)
  fs.writeFileSync(path.join(skills, "long.md"), `---\ndescription: ${"d".repeat(9000)}\n---\nBody`)
  const index = Scratchpad.discoverSkills(path.dirname(skills))
  expect(index).toMatchObject([
    { name: `${"n".repeat(63)}…`, description: `${"d".repeat(199)}…` },
    { name: "flat", description: `${"f".repeat(199)}…` },
    { name: "large", description: "Epic-specific skill." },
    { name: "long", description: "Epic-specific skill." },
  ])
})

test("document discovery lists references without reading note contents or indexing working artifacts", () => {
  const { dir, data } = fixture()
  fs.mkdirSync(dir, { recursive: true })
  for (const name of [
    "AGENTS.md", "skills/check/SKILL.md", "demo.png", "work.log", "logs/check.md", "draft-pr.md",
    "pr-body.md", "worker-pr42.md", "pull-request.md", "screenshots/notes.md", "test.ts", "notes/contract.md",
  ]) {
    const file = path.join(dir, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, "private body")
  }
  fs.writeFileSync(path.join(data, "outside.md"), "outside")
  fs.symlinkSync(data, path.join(dir, "escape"), "junction")
  expect(SwarmDocuments.index(dir)).toEqual([
    { ref: "swarm:notes/notes/contract.md", path: path.join(dir, "notes", "contract.md") },
  ])
})

test("the plan leads a byte- and count-bounded index without truncating file references", () => {
  const { dir } = fixture()
  fs.mkdirSync(dir, { recursive: true })
  for (let i = 0; i < 30; i++) fs.writeFileSync(path.join(dir, `${i}-${"界".repeat(55)}.md`), "body")
  const plan = path.join(dir, "..", "plan.md")
  const docs = SwarmDocuments.index(dir, plan)
  expect(docs[0]).toEqual({ ref: "swarm:plan", path: plan })
  expect(docs.length).toBeGreaterThan(1)
  expect(docs.length).toBeLessThanOrEqual(12)
  expect(Buffer.byteLength(JSON.stringify(docs))).toBeLessThanOrEqual(4096)
  expect(docs.slice(1).every((doc) => fs.existsSync(doc.path))).toBe(true)
})

test.each([
  ["broken.md", "---\nname: [broken\n---\nBody", "broken", "Epic-specific skill."],
  ["colon.md", "---\ndescription: Runs checks: fast and safe\n---\nBody", "colon", "Runs checks: fast and safe"],
  ["empty.md", '---\nname: " "\ndescription: ""\n---', "empty", "Epic-specific skill."],
  ["folded.md", "---\ndescription: >-\n  Folded: value\n  text\n---\nBody", "folded", "Folded: value text"],
  ["named.md", "---\nname: Named\n---\n# Heading\nSummary after frontmatter", "Named", "Summary after frontmatter"],
  ["quoted.md", "---\nname: \"Q: Skill\"\ndescription: 'Quoted: value'\n---\nBody", "Q: Skill", "Quoted: value"],
  ["summary/SKILL.md", "# Heading\n\nFirst summary line\nSecond line", "summary", "First summary line"],
])("parses %s skill metadata with fallbacks", (file, content, name, description) => {
  const skills = path.join(fixture().dir, "skills")
  const target = path.join(skills, file)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, content)
  expect(Scratchpad.discoverSkills(path.dirname(skills))).toMatchObject([{ name, description }])
})
