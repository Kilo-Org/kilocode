import { expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdtemp, mkdir, rm, writeFile, chmod, symlink } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Effect } from "effect"
import { ghStatus, repository } from "../src/review/repository"
import { generatePrompt } from "../src/review/prompt"

test("gh preflight checks availability and the repository host without exposing output", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "review-gh-"))
  const bin = path.join(dir, "bin")
  const repo = path.join(dir, "repo")
  try {
    await mkdir(bin)
    await mkdir(repo)
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: "pipe" }).trim()
    git("init", "-b", "main")
    git("remote", "add", "origin", "git@github.enterprise.test:team/repo.git")
    await symlink(Bun.which("git")!, path.join(bin, "git"))
    expect(await Effect.runPromise(ghStatus(repo, bin))).toEqual({ status: "missing" })
    const gh = path.join(bin, "gh")
    await writeFile(gh, '#!/bin/sh\n[ "$GH_PROMPT_DISABLED" = 1 ] && [ "$1 $2 $3 $4 $5" = "auth status --hostname github.enterprise.test --active" ]\n')
    await chmod(gh, 0o755)
    expect(await Effect.runPromise(ghStatus(repo, bin))).toEqual({ status: "authenticated", host: "github.enterprise.test" })
    await writeFile(gh, "#!/bin/sh\nprintf secret >&2\nexit 1\n")
    expect(await Effect.runPromise(ghStatus(repo, bin))).toEqual({ status: "unauthenticated", host: "github.enterprise.test" })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("repository validates PR object IDs and reports Git and gh failures without inventing state", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "review-state-"))
  const bin = path.join(dir, "bin")
  const repo = path.join(dir, "repo")
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: "pipe" }).trim()
  const commit = (message: string) => git("-c", "user.name=Test", "-c", "user.email=test@example.test", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "commit", "--allow-empty", "-m", message)
  try {
    await mkdir(bin)
    await mkdir(repo)
    const env = `${bin}:${process.env.PATH}`
    git("init", "-b", "main")
    commit("base")
    expect((await Effect.runPromise(repository(repo, bin))).upstream).toBeUndefined()
    await symlink(Bun.which("git")!, path.join(bin, "git"))
    expect((await Effect.runPromise(repository(repo, bin))).upstream).toBeNull()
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
    const state = await Effect.runPromise(repository(repo, env))
    expect(state).toEqual({
      upstream: "fork/feature",
      ahead: 1,
      behind: 0,
      pullRequest: { number: 42, base: "release/2", url: response.url, head, localHead, localBase: head, baseRef: base },
    })
    const prompt = generatePrompt({ target: "staged" }, { effort: "normal", guidance: "" }, state)
    expect(prompt).toContain("target: staged")
    expect(prompt).toContain("ahead 1, behind 0")
    expect(prompt).toContain("base release/2")

    await gh({ ...response, baseRefOid: "f".repeat(40) })
    const missingBase = await Effect.runPromise(repository(repo, env))
    expect(missingBase.pullRequest?.baseRef).toBeUndefined()
    expect(missingBase.pullRequest?.localBase).toBe(head)
    await gh({ ...response, headRefOid: "e".repeat(40) })
    expect((await Effect.runPromise(repository(repo, env))).pullRequest?.localBase).toBeUndefined()
    await gh({ ...response, state: "CLOSED" })
    expect((await Effect.runPromise(repository(repo, env))).pullRequest).toBeUndefined()
    await gh({ ...response, url: "https://github.com/base/project/pull/99" })
    expect((await Effect.runPromise(repository(repo, env))).pullRequest).toBeUndefined()
    await writeFile(path.join(bin, "gh"), "#!/bin/sh\nexit 1\n")
    expect((await Effect.runPromise(repository(repo, env))).pullRequest).toBeUndefined()
    await writeFile(path.join(bin, "gh"), "#!/bin/sh\nprintf invalid\n")
    expect((await Effect.runPromise(repository(repo, env))).pullRequest).toBeUndefined()
    expect((await Effect.runPromise(repository(dir, env))).upstream).toBeUndefined()
    await writeFile(path.join(bin, "gh"), "#!/bin/sh\nexec sleep 10\n")
    expect((await Effect.runPromise(repository(repo, env))).pullRequest).toBeUndefined()

    await rm(path.join(bin, "git"))
    await writeFile(path.join(bin, "git"), `#!/bin/sh\nif [ "$1" = "for-each-ref" ]; then exit 1; fi\nexec '${Bun.which("git")}' "$@"\n`)
    await chmod(path.join(bin, "git"), 0o755)
    const failed = await Effect.runPromise(repository(repo, env))
    expect(failed.upstream).toBeUndefined()
    expect(generatePrompt({ target: "staged" }, { effort: "normal", guidance: "" }, failed)).toContain("Upstream: unknown")
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}, 20_000)
