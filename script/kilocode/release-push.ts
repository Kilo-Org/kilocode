#!/usr/bin/env bun
// kilocode_change - new file
/**
 * Creates the release commit and its tag in the release-push job of .github/workflows/publish.yml.
 *
 * The job runs in the release-commit-push environment with a kilo-release-committer app token
 * (passed as GH_TOKEN) and installs nothing: this script imports only Node and Bun built-ins and this
 * repository's release-check.ts.
 *
 *   bun script/kilocode/release-push.ts <release.bundle>
 *
 * Environment: BUNDLE_SHA256 (the release-commit job's output), VERSION and BASE (the dispatch
 * commit, github.sha), GH_TOKEN, GITHUB_REPOSITORY and GITHUB_API_URL. Writes `commit` (the
 * release commit, which the tag names) to GITHUB_OUTPUT.
 *
 * 1. The bundle must have that sha256 and hold exactly the tag `v<version>`, naming a commit (no tag
 *    object) whose only parent is BASE and whose subject is `release: v<version>`. Its objects are
 *    fetched with fsck checks.
 * 2. release-check.ts compares the full trees of BASE and that commit.
 * 3. Only the tree comes from the bundle: GitHub creates the commit from that tree
 *    (createCommitOnBranch), so the commit carries GitHub's signature, which main requires. This
 *    script writes the tree the server will produce and refuses the run unless it is exactly the
 *    checked tree, or the checked tree applied to the main head it names; release-check.ts then
 *    compares main with that commit, so only the release lines and paths change.
 * 4. The tag on origin: naming the release commit, the run creates nothing; naming anything else, it
 *    is refused; missing, it is created once on the commit (`v*` tags are immutable).
 * 5. When main moved, the commit is created on the new head; when the create fails, both refs are
 *    read back: main already holding the commit counts as created; main unchanged retries the same
 *    create (at most twice, 3 s apart); main moved elsewhere is rebuilt (at most twice).
 */

import { $ } from "bun"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { appendFile, readFile } from "node:fs/promises"
import { mkdtempSync, rmSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { check, shape } from "./release-check"

/** The GitHub API the commit and the tag are created through. */
export type Api = {
  /** GITHUB_API_URL; a stand-in in tests. */
  url: string
  /** GH_TOKEN, an installation token of the kilo-release-committer app. */
  token: string
  /** GITHUB_REPOSITORY, owner/name. */
  repository: string
}

export type Input = {
  /** The repository whose `origin` is read. */
  cwd: string
  bundle: string
  sha256: string
  version: string
  base: string
  /** The API to create the commit and the tag with; defaults to the job's environment. */
  api?: Partial<Api>
  /** Called before each create attempt; tests move main here. */
  before?: (attempt: number, refs: { head: string }) => Promise<void>
  /** Milliseconds between two attempts on an unchanged main (default 3000). */
  wait?: number
}

type Reply = { status: number; text: string; body: unknown }

const CREATE = `mutation ($input: CreateCommitOnBranchInput!) {
  createCommitOnBranch(input: $input) { commit { oid } }
}`

const at = (value: unknown, ...keys: string[]): unknown =>
  keys.reduce<unknown>(
    (level, key) => (typeof level === "object" && level !== null ? (level as Record<string, unknown>)[key] : undefined),
    value,
  )

const detail = (reply: Reply) => {
  const errors = at(reply.body, "errors")
  if (Array.isArray(errors)) {
    const listed = errors
      .map((item) => at(item, "message"))
      .filter((item): item is string => typeof item === "string")
    if (listed.length > 0) return listed.join("; ")
  }
  const message = at(reply.body, "message")
  return typeof message === "string" ? message : reply.text
}

async function call(api: Api, route: string, init: { method?: string; body?: unknown } = {}): Promise<Reply> {
  const res = await fetch(`${api.url}${route}`, {
    method: init.method ?? "GET",
    headers: {
      authorization: `Bearer ${api.token}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "content-type": "application/json",
      "user-agent": "kilo-release-push",
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  })
  const text = await res.text()
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    body = undefined
  }
  return { status: res.status, text, body }
}

/** One path whose blob or mode differs between the dispatch commit and the release commit. */
type Change = { status: string; mode: string; sha: string; path: string }

const changes = (cwd: string, from: string, to: string): Change[] => {
  const out = execFileSync("git", ["diff", "--raw", "-z", "--no-renames", "--no-abbrev", from, to], {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
  const parts = out.split("\0")
  const found: Change[] = []
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const meta = (parts[i] ?? "").replace(/^:/, "").split(" ")
    found.push({ mode: meta[1] ?? "", sha: meta[3] ?? "", status: meta[4] ?? "", path: parts[i + 1] ?? "" })
  }
  return found
}

/** The tree GitHub produces from `head` and these changes: the index built in a scratch file. */
const rebuild = (cwd: string, head: string, list: Change[]): string => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "release-tree-"))
  try {
    const index = path.join(dir, "index")
    const run = (...args: string[]) =>
      execFileSync("git", args, {
        cwd,
        env: { ...process.env, GIT_INDEX_FILE: index },
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      }).trim()
    run("read-tree", head)
    for (const item of list) {
      if (item.status === "D") run("update-index", "--force-remove", "--", item.path)
      else run("update-index", "--add", "--cacheinfo", `${item.mode},${item.sha},${item.path}`)
    }
    return run("write-tree")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export async function push(input: Input) {
  const { cwd, bundle, version, base } = input
  const tag = `v${version}`
  const target: Api = {
    url: (input.api?.url ?? process.env.GITHUB_API_URL ?? "https://api.github.com").replace(/\/$/, ""),
    token: input.api?.token ?? process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN ?? "",
    repository: input.api?.repository ?? process.env.GITHUB_REPOSITORY ?? "",
  }
  if (!target.token) throw new Error("GH_TOKEN is not set. Nothing was pushed.")
  if (!/^[^/]+\/[^/]+$/.test(target.repository)) {
    throw new Error(`GITHUB_REPOSITORY is not owner/name: ${JSON.stringify(target.repository)}`)
  }
  // A shell of its own, so the default working directory of other Bun shell users stays as it is.
  const git = new $.Shell().cwd(cwd)
  if (!/^[0-9a-f]{64}$/.test(input.sha256)) throw new Error("BUNDLE_SHA256 is not a sha256 digest")
  const actual = createHash("sha256")
    .update(await readFile(bundle))
    .digest("hex")
  if (actual !== input.sha256) {
    throw new Error(
      `The bundle has sha256 ${actual}; the release-commit job recorded ${input.sha256}. Nothing was pushed.`,
    )
  }
  await git`git bundle verify --quiet ${bundle}`.quiet()
  const heads = (await git`git bundle list-heads ${bundle}`.text()).trim().split("\n")
  const [listed, ref] = heads[0]?.split(" ") ?? []
  if (heads.length !== 1 || ref !== `refs/tags/${tag}` || !listed) {
    throw new Error(`The bundle must hold exactly refs/tags/${tag}; it holds: ${heads.join(", ")}. Nothing was pushed.`)
  }
  await git`git -c fetch.fsckObjects=true fetch --quiet --no-tags ${bundle} ${`+refs/tags/${tag}:refs/kilo-release/bundle`}`
  // The changelog check needs the commit history of the dispatch commit (commits only, no trees or
  // blobs). The workflow fetches it before the job reads its keys; this only covers a shallow clone.
  if ((await git`git rev-parse --is-shallow-repository`.text()).trim() === "true") {
    await git`git fetch --quiet --no-tags --filter=tree:0 --unshallow origin ${base}`
  }
  const fetched = (await git`git rev-parse refs/kilo-release/bundle`.text()).trim()
  const problems = [
    ...shape({ cwd, commit: listed, parents: [base], subject: `release: ${tag}` }),
    ...(fetched === listed ? check({ cwd, from: base, to: fetched, version }) : [`the tag does not name ${fetched}`]),
  ]
  if (problems.length > 0) throw new Error(`The release commit is refused. Nothing was pushed.\n${problems.join("\n")}`)

  // Only the tree of the bundle commit is used: GitHub writes the commit from it, and GitHub signs
  // the commits it writes, which main requires. The changes below are what turns the dispatch
  // commit's tree into the checked tree.
  const tree = (await git`git rev-parse ${`${fetched}^{tree}`}`.text()).trim()
  const list = changes(cwd, base, fetched)
  const additions = list
    .filter((item) => item.status !== "D")
    .map((item) => ({
      path: item.path,
      contents: execFileSync("git", ["cat-file", "blob", item.sha], { cwd, maxBuffer: 64 * 1024 * 1024 }).toString(
        "base64",
      ),
    }))
  const deletions = list.filter((item) => item.status === "D").map((item) => item.path)

  const remote = async (name: string) =>
    (await git`git ls-remote origin ${name}`.nothrow().text()).trim().split(/\s+/)[0] ?? ""

  /** The commit an origin ref names, fetched here: its tree, subject and parents. */
  const peek = async (name: string) => {
    const got = await git`git fetch --quiet --no-tags origin ${`+${name}:refs/kilo-release/peek`}`.quiet().nothrow()
    if (got.exitCode !== 0) {
      console.warn(`Could not read ${name} on origin: ${got.stderr.toString().trim()}`)
      return undefined
    }
    const log = await git`git log -1 --format=${"%T%x00%s%x00%P"} refs/kilo-release/peek`.nothrow()
    if (log.exitCode !== 0) {
      console.warn(`Could not read the commit of ${name}: ${log.stderr.toString().trim()}`)
      return undefined
    }
    const [found, subject, parents = ""] = log.text().trim().split("\0")
    return { tree: found ?? "", subject: subject ?? "", parents: parents.split(" ").filter(Boolean) }
  }

  /** Creates the tag once on `sha`; a tag already naming it counts as created. */
  const tagOn = async (sha: string) => {
    const reply = await call(target, `/repos/${target.repository}/git/refs`, {
      method: "POST",
      body: { ref: `refs/tags/${tag}`, sha },
    })
    if (reply.status === 201) return
    if ((await remote(`refs/tags/${tag}`)) === sha) return
    throw new Error(`Tag ${tag} could not be created on ${sha}. Nothing else was changed.\n${detail(reply)}`)
  }

  let head = await remote("refs/heads/main")
  if (!/^[0-9a-f]{40}$/.test(head)) throw new Error("Could not read main on origin. Nothing was pushed.")

  const existing = await remote(`refs/tags/${tag}`)
  if (existing !== "") {
    const found = await peek(`refs/tags/${tag}`)
    if (!found || found.tree !== tree || found.subject !== `release: ${tag}`) {
      throw new Error(`Tag ${tag} on origin names ${existing}, not the release commit. Nothing was pushed.`)
    }
    console.log(`Tag ${tag} on origin already names the release commit ${existing}; nothing to push.`)
    return { commit: existing, main: "", skipped: true }
  }

  let attempts = 0
  let retries = 0
  let moves = 0
  for (;;) {
    if (head === "") {
      head = await remote("refs/heads/main")
      if (!/^[0-9a-f]{40}$/.test(head)) throw new Error("Could not read main on origin. Nothing was pushed.")
      if (head !== base) console.log(`main moved from ${base} to ${head}; the release commit goes on top of it`)
    }
    if ((await git`git cat-file -e ${`${head}^{commit}`}`.quiet().nothrow()).exitCode !== 0) {
      // An explicit filter, so that the tree:0 filter of the history fetch does not apply here.
      await git`git fetch --quiet --no-tags --depth=1 --filter=blob:none origin ${head}`
    }

    // A conflict is main having changed a path the release changes: GitHub would take the release
    // content and drop that change, so the run is refused before anything is created.
    if (head !== base) {
      const release = new Set(list.map((item) => item.path))
      const overlap = changes(cwd, base, head).filter((item) => release.has(item.path))
      if (overlap.length > 0) {
        throw new Error(
          `The release commit conflicts with main at ${head}: main changed ${overlap.map((item) => item.path).join(", ")}. Nothing was pushed.`,
        )
      }
    }

    // The tree GitHub writes for the head it applies the release changes to, checked as a commit of
    // its own before anything is created: only the release lines and paths may change.
    const written = rebuild(cwd, head, list)
    const proof = execFileSync("git", ["commit-tree", written, "-p", head, "-m", `release: ${tag}`], {
      cwd,
      encoding: "utf8",
    }).trim()
    const found = [
      ...shape({ cwd, commit: proof, parents: [head], subject: `release: ${tag}` }),
      ...check({ cwd, from: head, to: proof, version, base }),
    ]
    if (found.length > 0) {
      throw new Error(
        `The release commit does not apply to main at ${head}. Nothing was pushed.\n${found.join("\n")}`,
      )
    }
    if (head === base && written !== tree) {
      throw new Error(`The tree GitHub would write (${written}) is not the checked tree (${tree}). Nothing was pushed.`)
    }
    const headTree = (await git`git rev-parse ${`${head}^{tree}`}`.text()).trim()
    if (written === headTree) {
      // main already holds every change of the release commit: only a lost tag can be left to do.
      const subject = (await git`git log -1 --format=%s ${head}`.text()).trim()
      if (subject !== `release: ${tag}`) {
        throw new Error(`main at ${head} already holds every change of the release commit. Nothing was pushed.`)
      }
      await tagOn(head)
      console.log(`main already holds the release commit ${head}; created tag ${tag}`)
      return { commit: head, main: head, skipped: false }
    }

    await input.before?.(attempts, { head })
    attempts++
    const reply = await call(target, "/graphql", {
      method: "POST",
      body: {
        query: CREATE,
        variables: {
          input: {
            branch: { repositoryNameWithOwner: target.repository, branchName: "refs/heads/main" },
            expectedHeadOid: head,
            message: { headline: `release: ${tag}` },
            fileChanges: { additions, deletions: deletions.map((item) => ({ path: item })) },
          },
        },
      },
    })
    const oid = at(reply.body, "data", "createCommitOnBranch", "commit", "oid")
    if (reply.status === 200 && typeof oid === "string" && /^[0-9a-f]{40}$/.test(oid)) {
      await tagOn(oid)
      console.log(`Created main ${oid} and tag ${tag} (release: ${tag})`)
      return { commit: oid, main: oid, skipped: false }
    }

    const now = await remote("refs/heads/main")
    if (now !== head) {
      const landed = await peek("refs/heads/main")
      if (landed && landed.tree === written && landed.subject === `release: ${tag}` && landed.parents[0] === head) {
        await tagOn(now)
        console.log(`The create reported a failure, but main is ${now} with the release tree; created tag ${tag}`)
        return { commit: now, main: now, skipped: false }
      }
      if (moves < 2) {
        moves++
        console.log(`main moved to ${now} while the commit was created; rebuilding (${moves}/2)`)
        head = ""
        continue
      }
      throw new Error(
        `The release commit was not created and main kept moving. Nothing was pushed.\n${detail(reply)}`,
      )
    }
    if (retries < 2) {
      retries++
      console.log(`The commit was not created with main unchanged; trying again (${retries}/2):\n${detail(reply)}`)
      await sleep(input.wait ?? 3_000)
      continue
    }
    throw new Error(`The release commit was not created. Nothing was pushed.\n${detail(reply)}`)
  }
}

if (import.meta.main) {
  const bundle = process.argv[2]
  const { BUNDLE_SHA256, VERSION, BASE } = process.env
  if (!bundle || !BUNDLE_SHA256 || !VERSION || !BASE) {
    throw new Error("Usage: BUNDLE_SHA256=… VERSION=… BASE=… release-push.ts <release.bundle>")
  }
  const result = await push({
    cwd: process.cwd(),
    bundle: path.resolve(bundle),
    sha256: BUNDLE_SHA256,
    version: VERSION,
    base: BASE,
  })
  if (process.env.GITHUB_OUTPUT) {
    await appendFile(process.env.GITHUB_OUTPUT, `commit=${result.commit}\nskipped=${result.skipped}\n`)
  }
}
