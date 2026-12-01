import { Effect, Option, Schema } from "effect"
import { run } from "./exec"

/** A validated open GitHub pull request, before local anchors are computed. */
export type PullRequest = {
  readonly number: number
  readonly base: string
  readonly url: string
  readonly head: string
  readonly baseRefOid: string
}

/** A usable GitHub remote. Constructed only when `gh` exists and is authenticated enough to use. */
export type Github = {
  readonly pullRequest: () => Effect.Effect<PullRequest | undefined>
}

/** The registration-time auth state. Internal to resolution; never exposed as a remote value. */
export type Auth = "missing" | "unauthenticated" | "ok"

const PR_JSON = "number,baseRefName,baseRefOid,state,url,headRefOid"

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

const decodeAuth = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ hosts: Schema.Record(Schema.String, Schema.Array(Schema.Struct({ state: Schema.String }))) }),
  ),
)

/** Recognizes a GitHub remote from any of a repository's remote URLs. Only `github.com` hosts are supported for now. */
export function githubRemote(urls: ReadonlyArray<string>): { readonly kind: "github" } | undefined {
  return urls.some((url) => /(?:^|[@/])github\.com[:/]/i.test(url)) ? { kind: "github" } : undefined
}

/**
 * Classifies the GitHub CLI at registration. `missing` when the binary is absent, `unauthenticated` when no active
 * account exists, and `ok` for authenticated or `unverified` (a failed/decode-less probe counts as usable, as before).
 */
export function auth(directory: string, path = process.env.PATH): Effect.Effect<Auth> {
  return Effect.promise(async () => {
    const binary = Bun.which("gh", { PATH: path })
    if (!binary) return "missing" as const
    const json = await run({
      directory,
      path,
      command: binary,
      args: ["auth", "status", "--active", "--json", "hosts"],
      timeout: 3000,
    })
    const decoded = decodeAuth(json)
    if (Option.isNone(decoded)) return "ok" as const
    const accounts = Object.values(decoded.value.hosts).flat()
    if (accounts.some((account) => account.state === "success")) return "ok" as const
    if (accounts.length || process.env.GH_ENTERPRISE_TOKEN || process.env.GITHUB_ENTERPRISE_TOKEN) return "ok" as const
    return "unauthenticated" as const
  })
}

/** The PR client. Fetching a PR is execution-time and only happens when inference is enabled. */
export function github(directory: string, path = process.env.PATH): Github {
  return {
    pullRequest: () =>
      Effect.promise(async () => {
        const binary = Bun.which("gh", { PATH: path })
        if (!binary) return undefined
        const json = await run({ directory, path, command: binary, args: ["pr", "view", "--json", PR_JSON], timeout: 3000 })
        return json ? parsePullRequest(json) : undefined
      }),
  }
}

function parsePullRequest(json: string): PullRequest | undefined {
  const decoded = decodePullRequest(json)
  if (Option.isNone(decoded)) return undefined
  const pr = decoded.value
  if (pr.state !== "OPEN" || !pr.baseRefName || !Number.isSafeInteger(pr.number) || pr.number <= 0) return undefined
  if (!/^https:\/\/[^\s/?#]+\/[^\s?#]+\/pull\/\d+$/.test(pr.url) || !pr.url.endsWith(`/pull/${pr.number}`)) return undefined
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(pr.headRefOid)) return undefined
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(pr.baseRefOid)) return undefined
  return {
    number: pr.number,
    base: pr.baseRefName,
    url: pr.url,
    head: pr.headRefOid.toLowerCase(),
    baseRefOid: pr.baseRefOid.toLowerCase(),
  }
}
