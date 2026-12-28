import { expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import action from "../../.github/actions/setup-git-committer/action.yml"
import tokenAction from "../../.github/actions/sts-github-app-token/action.yml"

// A local action's outputs are declared here so a reference to an output it does not
// set cannot silently resolve to an empty string: that is how an undeclared `app-slug`
// made the committer name "[bot]". Run steps are skipped because their outputs are
// written to GITHUB_OUTPUT rather than declared.
const localActionOutputs: Record<string, string[]> = {
  "./.github/actions/sts-github-app-token": Object.keys(tokenAction.outputs),
}

test("every output the action reads from a local action is declared by that action", () => {
  const steps: { id?: string; uses?: string }[] = action.runs.steps
  const reads = [...JSON.stringify(action).matchAll(/steps\.([\w-]+)\.outputs\.([\w-]+)/g)]
  expect(reads.length).toBeGreaterThan(0)

  for (const [, id, output] of reads) {
    const uses = steps.find(step => step.id === id)?.uses
    if (uses === undefined || !uses.startsWith("./")) continue
    const declared = localActionOutputs[uses]
    if (declared === undefined) throw new Error(`${uses} is not in localActionOutputs`)
    expect(declared).toContain(output)
  }
})

test("app-slug defaults to kilo-maintainer, propagates to output and git user, and rejects empty or malformed values", () => {
  expect(action.inputs["app-slug"].default).toBe("kilo-maintainer")
  expect(action.outputs["app-slug"].value).toBe("${{ inputs['app-slug'] }}")

  const userStep = action.runs.steps.find(
    (step: { name: string }) => step.name === "Configure git user",
  )
  expect(userStep?.env?.APP_SLUG).toBe("${{ inputs['app-slug'] }}")

  const scopeScript: unknown = action.runs.steps.find(
    (step: { name: string }) => step.name === "Resolve token scope",
  )?.run
  if (typeof scopeScript !== "string") throw new Error("Missing Resolve token scope step")

  const dir = mkdtempSync(join(tmpdir(), "setup-git-committer-slug-"))
  try {
    const runScope = (slug: string) =>
      Bun.spawnSync(["bash", "-e", "-c", scopeScript], {
        cwd: dir,
        env: {
          PATH: process.env.PATH,
          GITHUB_OUTPUT: join(dir, "output"),
          OWNER: "Kilo-Org",
          REPOSITORIES: "kilocode",
          PERM_CONTENTS: "write",
          PERM_PULL_REQUESTS: "",
          PERM_WORKFLOWS: "",
          APP_SLUG: slug,
        },
      })
    expect(runScope("kilo-maintainer").exitCode).toBe(0)
    expect(runScope("kilo-release-committer").exitCode).toBe(0)
    expect(runScope("").exitCode).not.toBe(0)
    expect(runScope("Bad Slug!").exitCode).not.toBe(0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("Git credentials retain the path for covered repositories without authenticating other repos", () => {
  const script: unknown = action.runs.steps.find(
    (step: { name: string }) => step.name === "Configure git credentials",
  )?.run
  if (typeof script !== "string") throw new Error("Missing Git credential setup")

  const dir = mkdtempSync(join(tmpdir(), "setup-git-committer-"))
  try {
    const token = "synthetic-app-token"
    const url = "https://github.com/Kilo-Org/kilocode"
    const opts = {
      cwd: dir,
      env: {
        PATH: process.env.PATH,
        HOME: dir,
        XDG_CONFIG_HOME: dir,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_TERMINAL_PROMPT: "0",
      },
    }
    const run = (cmd: string[], input?: string) =>
      Bun.spawnSync(cmd, { ...opts, stdin: input ? Buffer.from(input) : "ignore" })
    expect(run(["git", "init", "-q"]).exitCode).toBe(0)
    expect(run(["git", "remote", "add", "origin", url]).exitCode).toBe(0)
    const setup = Bun.spawnSync(["bash", "-e", "-c", script], {
      ...opts,
      env: {
        ...opts.env,
        RUNNER_TEMP: dir,
        TOKEN: token,
        OWNER: "Kilo-Org",
        REPO: "Kilo-Org/kilocode",
        REPOSITORIES: "kilocode",
      },
    })
    expect(setup.stderr.toString()).toBe("")
    expect(setup.exitCode).toBe(0)

    const fill = (url: string) => run(["git", "credential", "fill"], `url=${url}\n\n`)
    for (const path of ["Kilo-Org/kilocode", "Kilo-Org/kilocode.git", "Kilo-Org/kilocode.git/info/lfs"]) {
      const res = fill(`https://github.com/${path}`)
      expect(res.exitCode).toBe(0)
      const fields = res.stdout.toString().split("\n")
      expect(fields).toContain(`path=${path}`)
      expect(fields).toContain(`password=${token}`)
    }
    for (const url of ["https://github.com", "https://github.com/Kilo-Org/kilocode-other"]) {
      const res = fill(url)
      expect(res.exitCode).not.toBe(0)
      expect(res.stdout.toString()).toBe("")
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}, 30_000)
