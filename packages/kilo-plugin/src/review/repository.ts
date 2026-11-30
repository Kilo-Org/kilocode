import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { Effect, Option, Schema } from "effect"

const exec = promisify(execFile)
const decodePullRequest = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      baseRefName: Schema.String,
      baseRefOid: Schema.String,
      headRefOid: Schema.String,
      number: Schema.Number,
      state: Schema.String,
      url: Schema.String,
    }),
  ),
)

export type Repository = {
  readonly upstream?: string | null
  readonly ahead?: number
  readonly behind?: number
  readonly pullRequest?: {
    readonly number: number
    readonly base: string
    readonly url: string
    readonly head: string
    readonly localHead?: string
    readonly localBase?: string
    readonly baseRef?: string
  }
}

export function ghStatus(directory: string, path = process.env.PATH, ref?: string) {
  return Effect.promise(async () => {
    const binary = Bun.which("gh", { PATH: path })
    if (!binary) return { status: "missing" as const }
    const run = (command: string, args: string[]) =>
      exec(command, args, {
        cwd: directory,
        timeout: 3000,
        maxBuffer: 64 * 1024,
        env: { ...process.env, PATH: path, GH_PROMPT_DISABLED: "1", GIT_TERMINAL_PROMPT: "0" },
      }).then((result) => result.stdout.trim()).catch(() => undefined)
    const branch = await run("git", ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"])
    const remote = branch?.includes("/") ? branch.slice(0, branch.indexOf("/")) : "origin"
    const url = ref?.startsWith("https://") ? ref : await run("git", ["remote", "get-url", remote])
    const host = url?.match(/^(?:\w+:\/\/[^@/]+@|\w+:\/\/|[^@/]+@)([^/:]+)/)?.[1] ?? "github.com"
    const authenticated = await exec(binary, ["auth", "status", "--hostname", host, "--active"], {
      cwd: directory,
      timeout: 3000,
      maxBuffer: 64 * 1024,
      env: { ...process.env, PATH: path, GH_PROMPT_DISABLED: "1", GIT_TERMINAL_PROMPT: "0" },
    }).then(() => true).catch(() => false)
    return { status: authenticated ? "authenticated" as const : "unauthenticated" as const, host }
  })
}

export function repository(directory: string, path = process.env.PATH, pullRequest = true) {
  return Effect.promise(async (): Promise<Repository> => {
    const run = (command: string, args: string[], timeout = 2000) =>
      exec(command, args, {
        cwd: directory,
        timeout,
        maxBuffer: 64 * 1024,
        env: { ...process.env, PATH: path, GH_PROMPT_DISABLED: "1", GIT_TERMINAL_PROMPT: "0" },
      }).then((result) => result.stdout.trim()).catch(() => undefined)
    const [branch, json, localHead] = await Promise.all([
      run("git", ["symbolic-ref", "--quiet", "HEAD"]),
      pullRequest ? run("gh", ["pr", "view", "--json", "number,baseRefName,baseRefOid,state,url,headRefOid"], 3000) : undefined,
      pullRequest ? run("git", ["rev-parse", "--verify", "HEAD^{commit}"]) : undefined,
    ])
    const upstream = branch ? await run("git", ["for-each-ref", "--format=%(upstream:short)", branch]) : undefined
    const pr = json ? parsePullRequest(json) : undefined
    const [counts, localBase, baseMerge] = await Promise.all([
      upstream ? run("git", ["rev-list", "--left-right", "--count", "HEAD...@{upstream}"]) : undefined,
      pr ? run("git", ["merge-base", pr.head, "HEAD"]) : undefined,
      pr ? run("git", ["merge-base", pr.baseRef, "HEAD"]) : undefined,
    ])
    const match = counts?.match(/^(\d+)\s+(\d+)$/)
    return {
      upstream: upstream === "" ? null : upstream,
      ...(match ? { ahead: Number(match[1]), behind: Number(match[2]) } : {}),
      ...(pr
        ? {
            pullRequest: {
              number: pr.number,
              base: pr.base,
              url: pr.url,
              head: pr.head,
              ...(localHead ? { localHead } : {}),
              ...(localBase ? { localBase } : {}),
              ...(baseMerge ? { baseRef: pr.baseRef } : {}),
            },
          }
        : {}),
    }
  })
}

function parsePullRequest(json: string) {
  const decoded = decodePullRequest(json)
  if (Option.isNone(decoded)) return undefined
  const pr = decoded.value
  if (pr.state !== "OPEN" || !pr.baseRefName || !Number.isSafeInteger(pr.number) || pr.number <= 0) return undefined
  if (!/^https:\/\/[^\s/?#]+\/[^\s?#]+\/pull\/\d+$/.test(pr.url) || !pr.url.endsWith(`/pull/${pr.number}`)) return undefined
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(pr.headRefOid)) return undefined
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(pr.baseRefOid)) return undefined
  return { number: pr.number, base: pr.baseRefName, url: pr.url, head: pr.headRefOid.toLowerCase(), baseRef: pr.baseRefOid.toLowerCase() }
}
