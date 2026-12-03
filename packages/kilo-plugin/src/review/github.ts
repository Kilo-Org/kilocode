import { Effect, Option, Schema } from "effect"
import { run } from "./exec"

/** A validated open GitHub pull request, before local anchors are computed. */
export const PullRequest = Schema.Struct({
  number: Schema.Int.check(Schema.isGreaterThan(0)),
  base: Schema.NonEmptyString,
  url: Schema.String.check(Schema.isPattern(/^https:\/\/[^\s/?#]+\/[^\s?#]+\/pull\/\d+$/)),
  head: Schema.String.check(Schema.isPattern(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)),
  baseRefOid: Schema.String.check(Schema.isPattern(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)),
}).check(Schema.makeFilter((pr) => pr.url.endsWith(`/pull/${pr.number}`)))
export type PullRequest = typeof PullRequest.Type

/** The registration-time auth state. Internal to resolution; never exposed as a remote value. */
export type Auth = "missing" | "unauthenticated" | "ok"

const PR_JSON = "number,baseRefName,baseRefOid,state,url,headRefOid"

const GITHUB_REMOTE_REPO = /(?:^|[@/])github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i
const GITHUB_PR_REPO = /^https:\/\/github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/\d+/i
const OWNER_REPO = /^([^/\s]+)\/([^/\s]+?)(?:\.git)?$/

/** Recognizes a GitHub remote from any of a repository's remote URLs. Only `github.com` hosts are supported for now. */
export function githubRemote(urls: ReadonlyArray<string>): { readonly kind: "github" } | undefined {
  return urls.some((url) => /(?:^|[@/])github\.com[:/]/i.test(url)) ? { kind: "github" } : undefined
}

/** Extracts normalized `owner/repo` from a github.com remote URL, or undefined if not a github.com repo URL. */
export function githubRepo(url: string): string | undefined {
  const match = GITHUB_REMOTE_REPO.exec(url.trim())
  return match ? `${match[1]}/${match[2]}`.toLowerCase() : undefined
}

/** Extracts normalized `owner/repo` from a `GH_REPO` value (`owner/repo`, `github.com/owner/repo`, or URL). */
export function githubRepoSpec(spec: string): string | undefined {
  const trimmed = spec.trim()
  const fromUrl = githubRepo(trimmed)
  if (fromUrl) return fromUrl
  const match = OWNER_REPO.exec(trimmed)
  return match ? `${match[1]}/${match[2]}`.toLowerCase() : undefined
}

/** Extracts normalized `owner/repo` from an explicit github.com pull request URL, or undefined for bare numbers. */
export function githubPullRequestRepo(ref: string): string | undefined {
  const match = GITHUB_PR_REPO.exec(ref.trim())
  return match ? `${match[1]}/${match[2]}`.toLowerCase() : undefined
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
    const decoded = Schema.decodeUnknownOption(
      Schema.fromJsonString(
        Schema.Struct({ hosts: Schema.Record(Schema.String, Schema.Array(Schema.Struct({ state: Schema.String }))) }),
      ),
    )(json)
    if (Option.isNone(decoded)) return "ok" as const
    const accounts = Object.values(decoded.value.hosts).flat()
    if (accounts.some((account) => account.state === "success")) return "ok" as const
    if (accounts.length || process.env.GH_ENTERPRISE_TOKEN || process.env.GITHUB_ENTERPRISE_TOKEN) return "ok" as const
    return "unauthenticated" as const
  })
}

/** The PR client. Fetching a PR is execution-time and only happens when inference is enabled. */
export function github(directory: string, path = process.env.PATH) {
  return {
    pullRequest: () =>
      Effect.promise(async () => {
        const binary = Bun.which("gh", { PATH: path })
        if (!binary) return undefined
        const json = await run({
          directory,
          path,
          command: binary,
          args: ["pr", "view", "--json", PR_JSON],
          timeout: 3000,
        })
        return Option.getOrUndefined(
          Option.flatMap(
            Schema.decodeUnknownOption(
              Schema.fromJsonString(
                Schema.Struct({
                  number: Schema.Number,
                  baseRefName: Schema.String,
                  baseRefOid: Schema.String,
                  headRefOid: Schema.String,
                  state: Schema.Literal("OPEN"),
                  url: Schema.String,
                }),
              ),
            )(json),
            (pr) =>
              Schema.decodeUnknownOption(PullRequest)({
                number: pr.number,
                base: pr.baseRefName,
                url: pr.url,
                head: pr.headRefOid.toLowerCase(),
                baseRefOid: pr.baseRefOid.toLowerCase(),
              }),
          ),
        )
      }),
  }
}

export type Github = ReturnType<typeof github>
