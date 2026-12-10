import { expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdtemp, mkdir, rm, writeFile, chmod, symlink } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Effect } from "effect"
import { auth, github } from "../src/review/github"
import { generatePrompt } from "../src/review/prompt"
import { loadLocal, loadPullRequest, loadSplit } from "../src/review/snapshot"
import type { Args } from "../src/review/args"

const args: Args = { guidance: "" }

// The fixture fakes `gh`/`git` with `#!/bin/sh` scripts on a `:`-joined PATH, which Windows cannot run.
test.skipIf(process.platform === "win32")("gh auth preflight classifies missing and usable independently of the repository remote", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "review-gh-"))
  try {
    expect(await Effect.runPromise(auth(dir, dir))).toBe("missing")
    const gh = path.join(dir, "gh")
    await writeFile(gh, `#!/bin/sh
[ "$GH_PROMPT_DISABLED" = 1 ] && [ "$*" = "auth status --active --json hosts" ] || exit 1
printf '%s\\n' '{"hosts":{"github.com":[{"state":"error"}],"github.enterprise.test":[{"state":"success"}]}}'
`)
    await chmod(gh, 0o755)
    expect(await Effect.runPromise(auth(dir, dir))).toBe("ok")
    await writeFile(gh, `#!/bin/sh\nprintf '%s\\n' '{"hosts":{"github.com":[{"state":"timeout"}]}}'\n`)
    expect(await Effect.runPromise(auth(dir, dir))).toBe("ok")
    await writeFile(gh, "#!/bin/sh\nprintf secret >&2\nexit 1\n")
    expect(await Effect.runPromise(auth(dir, dir))).toBe("ok")
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
  }
})

// The fixture fakes `gh`/`git` with `#!/bin/sh` scripts on a `:`-joined PATH, which Windows cannot run.
test.skipIf(process.platform === "win32")("repository validates PR object IDs and reports Git and gh failures without inventing state", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "review-state-"))
  const bin = path.join(dir, "bin")
  const repo = path.join(dir, "repo")
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: "pipe" }).trim()
  const commit = (message: string) => git("-c", "user.name=Test", "-c", "user.email=test@example.test", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "commit", "--allow-empty", "-m", message)
  try {
    await mkdir(bin)
    await mkdir(repo)
    const env = `${bin}${path.delimiter}${process.env.PATH}`
    git("init", "-b", "main")
    commit("base")
    expect((await Effect.runPromise(loadLocal(repo, bin))).upstream).toBeUndefined()
    await symlink(Bun.which("git")!, path.join(bin, "git"))
    expect((await Effect.runPromise(loadLocal(repo, bin))).upstream).toBeNull()
    git("checkout", "-b", "release/2")
    commit("release")
    const base = git("rev-parse", "HEAD")
    git("checkout", "-b", "feature")
    commit("published")
    const head = git("rev-parse", "HEAD")
    git("remote", "add", "fork", "https://github.com/fork/project.git")
    git("update-ref", "refs/remotes/fork/feature", head)
    git("branch", "--set-upstream-to=fork/feature")
    commit("local")
    const localHead = git("rev-parse", "HEAD")
    const response = { number: 42, baseRefName: "release/2", baseRefOid: base, headRefOid: head, state: "OPEN", url: "https://github.com/base/project/pull/42" }
    const gh = async (value: unknown) => {
      await writeFile(path.join(bin, "gh"), `#!/bin/sh\nprintf '%s\\n' '${JSON.stringify(value)}'\n`)
      await chmod(path.join(bin, "gh"), 0o755)
    }
    await gh(response)
    const pullRequest = await Effect.runPromise(loadPullRequest(github(repo, env), repo, env))
    expect(pullRequest).toEqual({
      number: 42,
      base: "release/2",
      url: response.url,
      head,
      localHead,
      localBase: head,
      baseRef: base,
    })
    const local = await Effect.runPromise(loadLocal(repo, env))
    expect(local).toEqual({ upstream: "fork/feature", ahead: 1, behind: 0 })
    const prompt = generatePrompt(args, { target: "staged", context: { ...local, pullRequest } })
    expect(prompt).toContain("target: staged")
    expect(prompt).toContain("ahead 1, behind 0")
    expect(prompt).toContain("base release/2")

    await gh({ ...response, baseRefOid: "f".repeat(40) })
    const missingBase = await Effect.runPromise(loadPullRequest(github(repo, env), repo, env))
    expect(missingBase?.baseRef).toBeUndefined()
    expect(missingBase?.localBase).toBe(head)
    await gh({ ...response, headRefOid: "e".repeat(40) })
    expect((await Effect.runPromise(loadPullRequest(github(repo, env), repo, env)))?.localBase).toBeUndefined()
    await gh({ ...response, state: "CLOSED" })
    expect(await Effect.runPromise(loadPullRequest(github(repo, env), repo, env))).toBeUndefined()
    await gh({ ...response, url: "https://github.com/base/project/pull/99" })
    expect(await Effect.runPromise(loadPullRequest(github(repo, env), repo, env))).toBeUndefined()
    await writeFile(path.join(bin, "gh"), "#!/bin/sh\nexit 1\n")
    expect(await Effect.runPromise(loadPullRequest(github(repo, env), repo, env))).toBeUndefined()
    await writeFile(path.join(bin, "gh"), "#!/bin/sh\nprintf invalid\n")
    expect(await Effect.runPromise(loadPullRequest(github(repo, env), repo, env))).toBeUndefined()
    expect((await Effect.runPromise(loadLocal(dir, env))).upstream).toBeUndefined()
    await writeFile(path.join(bin, "gh"), "#!/bin/sh\nexec sleep 10\n")
    expect(await Effect.runPromise(loadPullRequest(github(repo, env), repo, env))).toBeUndefined()

    await rm(path.join(bin, "git"))
    await writeFile(path.join(bin, "git"), `#!/bin/sh\nif [ "$1" = "for-each-ref" ]; then exit 1; fi\nexec '${Bun.which("git")}' "$@"\n`)
    await chmod(path.join(bin, "git"), 0o755)
    const failed = await Effect.runPromise(loadLocal(repo, env))
    expect(failed.upstream).toBeUndefined()
    expect(generatePrompt(args, { target: "staged", context: failed })).toContain("Upstream: unknown")
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
  }
}, 20_000)

test("a staged edit undone in the working tree is split, before and after the first commit", async () => {
  const repo = await mkdtemp(path.join(os.tmpdir(), "review-split-"))
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: "pipe" })
  try {
    git("init", "-b", "main")
    git("config", "core.autocrlf", "false")
    await writeFile(path.join(repo, "f.txt"), "a\n")
    // Unborn HEAD: staged and then edited, with no commit to diff against.
    git("add", "f.txt")
    await writeFile(path.join(repo, "f.txt"), "b\n")
    expect(await Effect.runPromise(loadSplit(repo))).toEqual(["f.txt"])
    git("add", "f.txt")
    expect(await Effect.runPromise(loadSplit(repo))).toEqual([])
    git("-c", "user.name=Test", "-c", "user.email=test@example.test", "-c", "commit.gpgsign=false", "commit", "-m", "base")
    // The staged edit is undone in the working tree, so `git diff HEAD` is empty but the index still changes.
    await writeFile(path.join(repo, "f.txt"), "c\n")
    git("add", "f.txt")
    await writeFile(path.join(repo, "f.txt"), "b\n")
    expect(git("diff", "HEAD")).toBe("")
    expect(await Effect.runPromise(loadSplit(repo))).toEqual(["f.txt"])
    expect(await Effect.runPromise(loadSplit(path.join(repo, "missing")))).toBeUndefined()
  } finally {
    await rm(repo, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
  }
})
