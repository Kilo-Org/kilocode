// kilocode_change - new file
import { afterEach, describe, expect, test } from "bun:test"
import {
  createTeamMembershipChecker,
  excludedApprovers,
  fetchPullBundle,
  latestHeadApprovers,
  verifyTwoPersonApproval,
  type PullCommit,
  type PullReview,
  type TeamMembershipResult,
} from "./jetbrains-release-validate"

const HEAD_SHA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
const OLD_SHA = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
const MERGE_SHA = "cccccccccccccccccccccccccccccccccccccccc"

const servers: Array<{ stop: () => void }> = []
afterEach(() => {
  for (const server of servers.splice(0)) server.stop()
})

function memberOf(members: string[]): (login: string) => Promise<TeamMembershipResult> {
  const set = new Set(members.map((m) => m.toLowerCase()))
  return async (login) => (set.has(login.toLowerCase()) ? { kind: "active" } : { kind: "not_member" })
}

async function expectRejects(promise: Promise<unknown>, pattern: string): Promise<void> {
  try {
    await promise
  } catch (error) {
    expect(error instanceof Error ? error.message : String(error)).toContain(pattern)
    return
  }
  throw new Error(`Expected promise to reject with "${pattern}", but it resolved`)
}

function review(overrides: Partial<PullReview> & { login: string; state: string }): PullReview {
  return {
    id: overrides.id ?? 1,
    user: { login: overrides.login, type: overrides.user?.type ?? "User" },
    state: overrides.state,
    commit_id: overrides.commit_id === undefined ? HEAD_SHA : overrides.commit_id,
    submitted_at: overrides.submitted_at === undefined ? "2026-12-18T10:00:00Z" : overrides.submitted_at,
  }
}

describe("jetbrains-release-validate two-person approval", () => {
  test("accepts human-authored PR approved by another active cloud-codeowners member (even if approver merged)", async () => {
    const approver = await verifyTwoPersonApproval({
      pr: "17210",
      pull: {
        author: { login: "kirillk", type: "User" },
        mergedBy: { login: "chrarnoldus", type: "User" },
        headRefOid: HEAD_SHA,
      },
      commits: [{ sha: HEAD_SHA, author: { login: "kirillk", type: "User" }, committer: { login: "web-flow", type: "User" } }],
      reviews: [review({ login: "chrarnoldus", state: "APPROVED" })],
      checkTeamMember: memberOf(["chrarnoldus", "kirillk"]),
    })
    expect(approver).toBe("chrarnoldus")
  })

  test("accepts bot-authored PR with human commit when approved by another active cloud-codeowners member", async () => {
    const approver = await verifyTwoPersonApproval({
      pr: "17303",
      pull: {
        author: { login: "kilo-maintainer[bot]", type: "Bot" },
        mergedBy: { login: "kirillk", type: "User" },
        headRefOid: HEAD_SHA,
      },
      commits: [
        { sha: OLD_SHA, author: { login: "kilo-maintainer[bot]", type: "Bot" }, committer: { login: "web-flow", type: "User" } },
        { sha: HEAD_SHA, author: { login: "kirillk", type: "User" }, committer: { login: "kirillk", type: "User" } },
      ],
      reviews: [review({ login: "chrarnoldus", state: "APPROVED" })],
      checkTeamMember: memberOf(["chrarnoldus", "kirillk"]),
    })
    expect(approver).toBe("chrarnoldus")
  })

  test("accepts pure bot-authored PR when approver and merger are two distinct humans", async () => {
    const approver = await verifyTwoPersonApproval({
      pr: "17400",
      pull: {
        author: { login: "kilo-maintainer[bot]", type: "Bot" },
        mergedBy: { login: "kirillk", type: "User" },
        headRefOid: HEAD_SHA,
      },
      commits: [{ sha: HEAD_SHA, author: { login: "kilo-maintainer[bot]", type: "Bot" }, committer: { login: "web-flow", type: "User" } }],
      reviews: [review({ login: "iscekic", state: "APPROVED" })],
      checkTeamMember: memberOf(["iscekic", "kirillk"]),
    })
    expect(approver).toBe("iscekic")
  })

  test("rejects bot-authored PR where the human commit author self-approved (PR #17264/#17221 regression)", async () => {
    await expectRejects(
      verifyTwoPersonApproval({
        pr: "17264",
        pull: {
          author: { login: "kilo-maintainer[bot]", type: "Bot" },
          mergedBy: { login: "kirillk", type: "User" },
          headRefOid: HEAD_SHA,
        },
        commits: [
          { sha: OLD_SHA, author: { login: "kilo-maintainer[bot]", type: "Bot" }, committer: { login: "web-flow", type: "User" } },
          { sha: HEAD_SHA, author: { login: "kirillk", type: "User" }, committer: { login: "kirillk", type: "User" } },
        ],
        reviews: [review({ login: "kirillk", state: "APPROVED" })],
        checkTeamMember: memberOf(["kirillk", "iscekic"]),
      }),
      "no independent approver",
    )
  })

  test("rejects pure bot-authored PR where the same human both approved and merged", async () => {
    await expectRejects(
      verifyTwoPersonApproval({
        pr: "17401",
        pull: {
          author: { login: "kilo-maintainer[bot]", type: "Bot" },
          mergedBy: { login: "kirillk", type: "User" },
          headRefOid: HEAD_SHA,
        },
        commits: [{ sha: HEAD_SHA, author: { login: "kilo-maintainer[bot]", type: "Bot" }, committer: { login: "web-flow", type: "User" } }],
        reviews: [review({ login: "kirillk", state: "APPROVED" })],
        checkTeamMember: memberOf(["kirillk"]),
      }),
      "no independent approver",
    )
  })

  test("rejects empty reviews and bot-only reviews", async () => {
    await expectRejects(
      verifyTwoPersonApproval({
        pr: "17402",
        pull: {
          author: { login: "kirillk", type: "User" },
          mergedBy: { login: "kirillk", type: "User" },
          headRefOid: HEAD_SHA,
        },
        commits: [],
        reviews: [review({ login: "kilo-code-bot", user: { login: "kilo-code-bot", type: "Bot" }, state: "APPROVED" })],
        checkTeamMember: memberOf(["iscekic"]),
      }),
      "no active APPROVED review",
    )
  })

  test("rejects stale approval on an earlier commit", async () => {
    await expectRejects(
      verifyTwoPersonApproval({
        pr: "17403",
        pull: {
          author: { login: "kirillk", type: "User" },
          mergedBy: { login: "kirillk", type: "User" },
          headRefOid: HEAD_SHA,
        },
        commits: [],
        reviews: [review({ login: "iscekic", state: "APPROVED", commit_id: OLD_SHA })],
        checkTeamMember: memberOf(["iscekic"]),
      }),
      "no active APPROVED review",
    )
  })

  test("rejects approval superseded by CHANGES_REQUESTED or DISMISSED, ignores trailing COMMENTED", () => {
    const revoked = latestHeadApprovers(
      [
        review({ id: 1, login: "iscekic", state: "APPROVED", submitted_at: "2026-12-18T10:00:00Z" }),
        review({ id: 2, login: "iscekic", state: "CHANGES_REQUESTED", submitted_at: "2026-12-18T10:05:00Z" }),
        review({ id: 3, login: "chrarnoldus", state: "APPROVED", submitted_at: "2026-12-18T10:00:00Z" }),
        review({ id: 4, login: "chrarnoldus", state: "DISMISSED", submitted_at: "2026-12-18T10:06:00Z" }),
      ],
      HEAD_SHA,
    )
    expect(revoked).toEqual([])

    const stillApproved = latestHeadApprovers(
      [
        review({ id: 1, login: "iscekic", state: "APPROVED", submitted_at: "2026-12-18T10:00:00Z" }),
        review({ id: 2, login: "iscekic", state: "COMMENTED", submitted_at: "2026-12-18T10:05:00Z" }),
      ],
      HEAD_SHA,
    )
    expect(stillApproved).toEqual(["iscekic"])
  })

  test("rejects approver who is not an active cloud-codeowners member", async () => {
    await expectRejects(
      verifyTwoPersonApproval({
        pr: "17404",
        pull: {
          author: { login: "kirillk", type: "User" },
          mergedBy: { login: "kirillk", type: "User" },
          headRefOid: HEAD_SHA,
        },
        commits: [],
        reviews: [review({ login: "outside-contributor", state: "APPROVED" })],
        checkTeamMember: async () => ({ kind: "inactive", state: "pending" }),
      }),
      "cloud-codeowners",
    )
  })

  test("does not treat GitHub web-flow committer as a human commit author", () => {
    const commits: PullCommit[] = [
      { sha: HEAD_SHA, author: { login: "kilo-maintainer[bot]", type: "Bot" }, committer: { login: "web-flow", type: "User" } },
    ]
    const res = excludedApprovers(
      { author: { login: "kilo-maintainer[bot]", type: "Bot" }, mergedBy: { login: "kirillk", type: "User" } },
      commits,
    )
    expect(res.hasHumanAuthorOrCommitter).toBe(false)
    expect([...res.excluded]).toEqual(["kirillk"])
  })
})

describe("GitHub API helpers (retryable & non-retryable)", () => {
  test("fails closed when MEMBER_TOKEN is missing", () => {
    expect(() =>
      createTeamMembershipChecker({
        apiBaseUrl: "http://127.0.0.1:1",
        org: "Kilo-Org",
        team: "cloud-codeowners",
        memberToken: "",
      }),
    ).toThrow("MEMBER_TOKEN is required")
  })

  test("retries transient 503 and resolves active membership, and fails closed on 403", async () => {
    let attempts = 0
    const server = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url)
        if (url.pathname.endsWith("/memberships/iscekic")) {
          attempts++
          if (attempts === 1) return new Response("unavailable", { status: 503 })
          return Response.json({ state: "active", role: "maintainer" })
        }
        if (url.pathname.endsWith("/memberships/outsider")) {
          return new Response("not found", { status: 404 })
        }
        if (url.pathname.endsWith("/memberships/forbidden")) {
          return new Response("forbidden", { status: 403 })
        }
        return new Response("unexpected", { status: 400 })
      },
    })
    servers.push(server)

    const checker = createTeamMembershipChecker({
      apiBaseUrl: `http://127.0.0.1:${server.port}`,
      org: "Kilo-Org",
      team: "cloud-codeowners",
      memberToken: "test-member-token",
      retryBaseMs: 1,
      maxAttempts: 3,
    })

    expect(await checker("iscekic")).toEqual({ kind: "active" })
    expect(attempts).toBe(2)
    expect(await checker("outsider")).toEqual({ kind: "not_member" })
    await expectRejects(checker("forbidden"), "HTTP 403")
  })

  test("paginates PR commits and reviews via Link headers", async () => {
    const server = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url)
        const base = `http://127.0.0.1:${server.port}`
        if (url.pathname === "/repos/Kilo-Org/kilocode/pulls/99") {
          return Response.json({
            state: "closed",
            merged: true,
            merged_at: "2026-12-18T12:00:00Z",
            merge_commit_sha: MERGE_SHA,
            body: "JetBrains-Version: 7.3.0-rc.1",
            base: { ref: "main", repo: { full_name: "Kilo-Org/kilocode" } },
            head: { ref: "jetbrains/release/v7.3.0-rc.1", sha: HEAD_SHA, repo: { full_name: "Kilo-Org/kilocode" } },
            labels: [{ name: "jetbrains-release" }],
            user: { login: "kilo-maintainer[bot]", type: "Bot" },
            merged_by: { login: "kirillk", type: "User" },
          })
        }
        if (url.pathname === "/repos/Kilo-Org/kilocode/pulls/99/commits") {
          return Response.json([
            { sha: HEAD_SHA, author: { login: "kilo-maintainer[bot]", type: "Bot" }, committer: { login: "web-flow", type: "User" } },
          ])
        }
        if (url.pathname === "/repos/Kilo-Org/kilocode/pulls/99/reviews") {
          const page = url.searchParams.get("page") ?? "1"
          if (page === "1") {
            return new Response(
              JSON.stringify([{ id: 1, user: { login: "kilo-code-bot", type: "Bot" }, state: "COMMENTED", commit_id: HEAD_SHA, submitted_at: "2026-12-18T11:00:00Z" }]),
              {
                headers: {
                  "Content-Type": "application/json",
                  Link: `<${base}/repos/Kilo-Org/kilocode/pulls/99/reviews?per_page=100&page=2>; rel="next"`,
                },
              },
            )
          }
          return Response.json([
            { id: 2, user: { login: "iscekic", type: "User" }, state: "APPROVED", commit_id: HEAD_SHA, submitted_at: "2026-12-18T11:30:00Z" },
          ])
        }
        return new Response("not found", { status: 404 })
      },
    })
    servers.push(server)

    const bundle = await fetchPullBundle({
      apiBaseUrl: `http://127.0.0.1:${server.port}`,
      repo: "Kilo-Org/kilocode",
      pr: "99",
      ghToken: "test-gh-token",
      retryBaseMs: 1,
    })
    expect(bundle.pull.state).toBe("MERGED")
    expect(bundle.pull.headRefOid).toBe(HEAD_SHA)
    expect(bundle.reviews).toHaveLength(2)
    expect(bundle.reviews[1]?.user?.login).toBe("iscekic")
  })
})
