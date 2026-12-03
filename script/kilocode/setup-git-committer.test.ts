import { expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import action from "../../.github/actions/setup-git-committer/action.yml"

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
