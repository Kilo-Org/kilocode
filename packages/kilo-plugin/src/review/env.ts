import type { Bus } from "@opencode/core/bus"
import type { Context } from "@opencode/plugin/effect/plugin"
import { TuiEvent } from "@opencode/schema/tui-event"
import { Effect } from "effect"
import { run } from "./exec"
import { auth, github, githubRemote, githubRepo, type Github } from "./github"

/** structural pick off of a slice of `ctx.vcs`
 * open to better ways of encoding this, but short-term, this is at least typesafe, if duplicative
 */
export type VcsHandle = Pick<Context["vcs"], "get" | "status" | "base" | "diff" | "branch">

export type Env = {
  readonly location: Context["location"]
  readonly directory: string
  readonly vcs: VcsHandle
  readonly remote?: Github
  readonly githubRepos: ReadonlySet<string>
}

const NOTICE = "GitHub CLI has no authenticated accounts. Run gh auth login to enable GitHub review context."

export const initEnv = Effect.fn("KiloReview.initEnv")(function* (ctx: Context, bus: Bus.Interface) {
  const directory = ctx.location.project.directory
  const path = process.env.PATH
  const urls = yield* remotes(directory, path)
  const remote = yield* remoteFrom(directory, path, urls, bus)
  const githubRepos = new Set(urls.flatMap((url) => {
    const repo = githubRepo(url)
    return repo ? [repo] : []
  }))
  return { location: ctx.location, directory, vcs: ctx.vcs, remote, githubRepos } satisfies Env
})

const remotes = (directory: string, path: string | undefined) =>
  Effect.promise(async () => {
    const output = await run({ directory, path, command: "git", args: ["remote", "-v"] })
    if (!output) return []
    return output.split("\n").flatMap((line) => {
      const url = line.trim().split(/\s+/)[1]
      return url ? [url] : []
    })
  })

function remoteFrom(
  directory: string,
  path: string | undefined,
  urls: ReadonlyArray<string>,
  bus: Bus.Interface,
): Effect.Effect<Github | undefined> {
  return Effect.gen(function* () {
    if (!githubRemote(urls)) return
    const state = yield* auth(directory, path)
    switch (state) {
      case "missing": {
        return
      }
      case "unauthenticated": {
        yield* bus.publish(TuiEvent.ToastShow, { message: NOTICE, variant: "warning", duration: 10_000 })
        return
      }
      case "ok": {
        return github(directory, path)
      }
      default: {
        const _: never = state
        throw new Error("unhandled", _)
      }
    }
  })
}
