// kilocode_change - new file
import { afterEach, describe, expect, test } from "bun:test"
import {
  createTeamMembershipChecker,
  fetchPullBundle,
  isLaterReview,
  latestHeadApprovers,
  parseGradleProperties,
  parseRetryAfterMs,
  validateCommitsAndExcludedApprovers,
  verifyNotSuperseded,
  verifyReleaseApproval,
  verifyReleaseCommitBoundToHead,
  verifyReleasePrFiles,
  type PullCommit,
  type PullReview,
  type TeamMembershipResult,
} from "./jetbrains-release-validate"

const BASE_SHA = "1111111111111111111111111111111111111111"
const OLD_SHA = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
const HEAD_SHA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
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

function commit(overrides: Partial<PullCommit> = {}): PullCommit {
  return {
    sha: overrides.sha ?? HEAD_SHA,
    parents: overrides.parents ?? [BASE_SHA],
    author: overrides.author === undefined ? { login: "kilo-maintainer[bot]", type: "Bot" } : overrides.author,
    committer: overrides.committer === undefined ? { login: "web-flow", type: "User" } : overrides.committer,
    verified: overrides.verified ?? true,
  }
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

describe("jetbrains-release-validate release approval", () => {
  test("accepts human-authored PR approved by another active cloud-codeowners member (even if approver merged)", async () => {
    const approver = await verifyReleaseApproval({
      pr: "17210",
      pull: {
        author: { login: "kirillk", type: "User" },
        mergedBy: { login: "chrarnoldus", type: "User" },
        headRefOid: HEAD_SHA,
        commitCount: 1,
      },
      commits: [commit({ author: { login: "kirillk", type: "User" } })],
      reviews: [review({ login: "chrarnoldus", state: "APPROVED" })],
      checkTeamMember: memberOf(["chrarnoldus", "kirillk"]),
    })
    expect(approver).toBe("chrarnoldus")
  })

  test("accepts bot-authored PR with human commit when approved by another active cloud-codeowners member", async () => {
    const approver = await verifyReleaseApproval({
      pr: "17303",
      pull: {
        author: { login: "kilo-maintainer[bot]", type: "Bot" },
        mergedBy: { login: "kirillk", type: "User" },
        headRefOid: HEAD_SHA,
        commitCount: 2,
      },
      commits: [
        commit({ sha: OLD_SHA, parents: [BASE_SHA] }),
        commit({ sha: HEAD_SHA, parents: [OLD_SHA], author: { login: "kirillk", type: "User" } }),
      ],
      reviews: [review({ login: "chrarnoldus", state: "APPROVED" })],
      checkTeamMember: memberOf(["chrarnoldus", "kirillk"]),
    })
    expect(approver).toBe("chrarnoldus")
  })

  test("accepts pure bot-authored PR when approver and merger are two distinct humans", async () => {
    const approver = await verifyReleaseApproval({
      pr: "17400",
      pull: {
        author: { login: "kilo-maintainer[bot]", type: "Bot" },
        mergedBy: { login: "kirillk", type: "User" },
        headRefOid: HEAD_SHA,
        commitCount: 1,
      },
      commits: [commit()],
      reviews: [review({ login: "iscekic", state: "APPROVED" })],
      checkTeamMember: memberOf(["iscekic", "kirillk"]),
    })
    expect(approver).toBe("iscekic")
  })

  test("rejects bot-authored PR where the human commit author self-approved (PR #17264/#17221 regression)", async () => {
    await expectRejects(
      verifyReleaseApproval({
        pr: "17264",
        pull: {
          author: { login: "kilo-maintainer[bot]", type: "Bot" },
          mergedBy: { login: "kirillk", type: "User" },
          headRefOid: HEAD_SHA,
          commitCount: 2,
        },
        commits: [
          commit({ sha: OLD_SHA, parents: [BASE_SHA] }),
          commit({ sha: HEAD_SHA, parents: [OLD_SHA], author: { login: "kirillk", type: "User" } }),
        ],
        reviews: [review({ login: "kirillk", state: "APPROVED" })],
        checkTeamMember: memberOf(["kirillk", "iscekic"]),
      }),
      "no independent approver",
    )
  })

  test("stable: accepts bot-authored PR where the merger approves if distinct from the human commit author", async () => {
    const approver = await verifyReleaseApproval({
      pr: "17405",
      pull: {
        author: { login: "kilo-maintainer[bot]", type: "Bot" },
        mergedBy: { login: "iscekic", type: "User" },
        headRefOid: HEAD_SHA,
        commitCount: 2,
      },
      commits: [
        commit({ sha: OLD_SHA, parents: [BASE_SHA] }),
        commit({ sha: HEAD_SHA, parents: [OLD_SHA], author: { login: "kirillk", type: "User" } }),
      ],
      reviews: [review({ login: "iscekic", state: "APPROVED" })],
      checkTeamMember: memberOf(["iscekic", "kirillk"]),
    })
    expect(approver).toBe("iscekic")
  })

  test("stable: accepts pure bot-authored PR where one active member approves and merges", async () => {
    const approver = await verifyReleaseApproval({
      pr: "17401",
      pull: {
        author: { login: "kilo-maintainer[bot]", type: "Bot" },
        mergedBy: { login: "kirillk", type: "User" },
        headRefOid: HEAD_SHA,
        commitCount: 1,
      },
      commits: [commit()],
      reviews: [review({ login: "kirillk", state: "APPROVED" })],
      checkTeamMember: memberOf(["kirillk"]),
    })
    expect(approver).toBe("kirillk")
  })

  test("stable: accepts bot-opened PR with null or bot merger when one active member approves", async () => {
    const nullMerger = await verifyReleaseApproval({
      pr: "17406",
      pull: {
        author: { login: "kilo-maintainer[bot]", type: "Bot" },
        mergedBy: null,
        headRefOid: HEAD_SHA,
        commitCount: 1,
      },
      commits: [commit()],
      reviews: [review({ login: "iscekic", state: "APPROVED" })],
      checkTeamMember: memberOf(["iscekic"]),
    })
    expect(nullMerger).toBe("iscekic")

    const botMerger = await verifyReleaseApproval({
      pr: "17407",
      pull: {
        author: { login: "kilo-maintainer[bot]", type: "Bot" },
        mergedBy: { login: "kilo-maintainer[bot]", type: "Bot" },
        headRefOid: HEAD_SHA,
        commitCount: 1,
      },
      commits: [commit()],
      reviews: [review({ login: "iscekic", state: "APPROVED" })],
      checkTeamMember: memberOf(["iscekic"]),
    })
    expect(botMerger).toBe("iscekic")
  })

  test("stable: rejects self-approval on a human-authored PR", async () => {
    await expectRejects(
      verifyReleaseApproval({
        pr: "17590",
        kind: "stable",
        pull: {
          author: { login: "kirillk", type: "User" },
          mergedBy: { login: "kirillk", type: "User" },
          headRefOid: HEAD_SHA,
          commitCount: 1,
        },
        commits: [commit({ author: { login: "kirillk", type: "User" } })],
        reviews: [review({ login: "kirillk", state: "APPROVED" })],
        checkTeamMember: memberOf(["kirillk"]),
      }),
      "no independent approver",
    )
  })

  test("rejects unverified, unattributed, web-flow-authored, and unexpected-bot commits", async () => {
    await expectRejects(
      verifyReleaseApproval({
        pr: "17408",
        pull: {
          author: { login: "kilo-maintainer[bot]", type: "Bot" },
          mergedBy: { login: "kirillk", type: "User" },
          headRefOid: HEAD_SHA,
          commitCount: 1,
        },
        commits: [commit({ verified: false })],
        reviews: [review({ login: "iscekic", state: "APPROVED" })],
        checkTeamMember: memberOf(["iscekic"]),
      }),
      "not cryptographically verified",
    )

    await expectRejects(
      verifyReleaseApproval({
        pr: "17409",
        pull: {
          author: { login: "kilo-maintainer[bot]", type: "Bot" },
          mergedBy: { login: "kirillk", type: "User" },
          headRefOid: HEAD_SHA,
          commitCount: 1,
        },
        commits: [commit({ author: null })],
        reviews: [review({ login: "iscekic", state: "APPROVED" })],
        checkTeamMember: memberOf(["iscekic"]),
      }),
      "unattributed GitHub author or committer",
    )

    await expectRejects(
      verifyReleaseApproval({
        pr: "17410",
        pull: {
          author: { login: "kilo-maintainer[bot]", type: "Bot" },
          mergedBy: { login: "kirillk", type: "User" },
          headRefOid: HEAD_SHA,
          commitCount: 1,
        },
        commits: [commit({ author: { login: "github-actions[bot]", type: "Bot" } })],
        reviews: [review({ login: "iscekic", state: "APPROVED" })],
        checkTeamMember: memberOf(["iscekic"]),
      }),
      "unexpected bot github-actions[bot]",
    )

    await expectRejects(
      verifyReleaseApproval({
        pr: "17411",
        pull: {
          author: { login: "kilo-maintainer[bot]", type: "Bot" },
          mergedBy: { login: "kirillk", type: "User" },
          headRefOid: HEAD_SHA,
          commitCount: 1,
        },
        commits: [commit({ author: { login: "web-flow", type: "User" } })],
        reviews: [review({ login: "iscekic", state: "APPROVED" })],
        checkTeamMember: memberOf(["iscekic"]),
      }),
      "web-flow as author",
    )
  })

  test("rejects PRs exceeding GitHub 250-commit cap or with commit count mismatch", () => {
    expect(() =>
      validateCommitsAndExcludedApprovers("17412", { author: { login: "kirillk", type: "User" }, commitCount: 251 }, [
        commit(),
      ]),
    ).toThrow("250-commit API limit")

    expect(() =>
      validateCommitsAndExcludedApprovers("17413", { author: { login: "kirillk", type: "User" }, commitCount: 2 }, [
        commit(),
      ]),
    ).toThrow("commit list mismatch")
  })

  test("rejects empty reviews and bot-only reviews", async () => {
    await expectRejects(
      verifyReleaseApproval({
        pr: "17402",
        pull: {
          author: { login: "kirillk", type: "User" },
          mergedBy: { login: "kirillk", type: "User" },
          headRefOid: HEAD_SHA,
          commitCount: 1,
        },
        commits: [commit({ author: { login: "kirillk", type: "User" } })],
        reviews: [review({ login: "kilo-code-bot", user: { login: "kilo-code-bot", type: "Bot" }, state: "APPROVED" })],
        checkTeamMember: memberOf(["iscekic"]),
      }),
      "no active APPROVED review",
    )
  })

  test("rejects stale approval on an earlier commit", async () => {
    await expectRejects(
      verifyReleaseApproval({
        pr: "17403",
        pull: {
          author: { login: "kirillk", type: "User" },
          mergedBy: { login: "kirillk", type: "User" },
          headRefOid: HEAD_SHA,
          commitCount: 1,
        },
        commits: [commit({ author: { login: "kirillk", type: "User" } })],
        reviews: [review({ login: "iscekic", state: "APPROVED", commit_id: OLD_SHA })],
        checkTeamMember: memberOf(["iscekic"]),
      }),
      "no active APPROVED review",
    )
  })

  test("rejects approval superseded by CHANGES_REQUESTED or DISMISSED even with null/malformed timestamps", () => {
    const revoked = latestHeadApprovers(
      [
        review({ id: 1, login: "iscekic", state: "APPROVED", submitted_at: "2026-12-18T10:00:00Z" }),
        review({ id: 2, login: "iscekic", state: "CHANGES_REQUESTED", submitted_at: null }),
        review({ id: 3, login: "chrarnoldus", state: "APPROVED", submitted_at: "2026-12-18T10:00:00Z" }),
        review({ id: 4, login: "chrarnoldus", state: "DISMISSED", submitted_at: "not-a-timestamp" }),
      ],
      HEAD_SHA,
    )
    expect(revoked).toEqual([])

    expect(
      isLaterReview(
        review({ id: 10, login: "iscekic", state: "DISMISSED", submitted_at: null }),
        review({ id: 9, login: "iscekic", state: "APPROVED", submitted_at: "2026-12-18T10:00:00Z" }),
      ),
    ).toBe(true)

    // Valid later timestamp wins even when numeric review id is smaller.
    const revokedByTimestamp = latestHeadApprovers(
      [
        review({ id: 50, login: "iscekic", state: "APPROVED", submitted_at: "2026-12-18T10:00:00Z" }),
        review({ id: 40, login: "iscekic", state: "CHANGES_REQUESTED", submitted_at: "2026-12-18T10:05:00Z" }),
      ],
      HEAD_SHA,
    )
    expect(revokedByTimestamp).toEqual([])

    const stillApproved = latestHeadApprovers(
      [
        review({ id: 1, login: "iscekic", state: "APPROVED", submitted_at: "2026-12-18T10:00:00Z" }),
        review({ id: 2, login: "iscekic", state: "COMMENTED", submitted_at: "2026-12-18T10:05:00Z" }),
      ],
      HEAD_SHA,
    )
    expect(stillApproved).toEqual(["iscekic"])
  })

  test("rejects approver who is not an active review-team member", async () => {
    await expectRejects(
      verifyReleaseApproval({
        pr: "17404",
        pull: {
          author: { login: "kirillk", type: "User" },
          mergedBy: { login: "kirillk", type: "User" },
          headRefOid: HEAD_SHA,
          commitCount: 1,
        },
        commits: [commit({ author: { login: "kirillk", type: "User" } })],
        reviews: [review({ login: "outside-contributor", state: "APPROVED" })],
        checkTeamMember: async () => ({ kind: "inactive", state: "pending" }),
      }),
      "cloud-codeowners",
    )
  })

  test("rc: accepts 1-person cloud-codeowners approval when same person approves and merges a bot-opened PR", async () => {
    const approver = await verifyReleaseApproval({
      pr: "17534",
      kind: "rc",
      pull: {
        author: { login: "kilo-maintainer[bot]", type: "Bot" },
        mergedBy: { login: "kirillk", type: "User" },
        headRefOid: HEAD_SHA,
        commitCount: 1,
      },
      commits: [commit()],
      reviews: [review({ login: "kirillk", state: "APPROVED" })],
      checkTeamMember: memberOf(["kirillk"]),
    })
    expect(approver).toBe("kirillk")
  })

  test("rc: accepts self-approval when a human authored a commit on a bot-opened RC PR (PR #17583 regression)", async () => {
    const approver = await verifyReleaseApproval({
      pr: "17583",
      kind: "rc",
      pull: {
        author: { login: "kilo-maintainer[bot]", type: "Bot" },
        mergedBy: { login: "kirillk", type: "User" },
        headRefOid: HEAD_SHA,
        commitCount: 2,
      },
      commits: [
        commit({ sha: OLD_SHA, parents: [BASE_SHA] }),
        commit({ sha: HEAD_SHA, parents: [OLD_SHA], author: { login: "kirillk", type: "User" } }),
      ],
      reviews: [review({ login: "kirillk", state: "APPROVED" })],
      checkTeamMember: memberOf(["kirillk", "iscekic"]),
    })
    expect(approver).toBe("kirillk")

    // An independent approver is still accepted.
    const independent = await verifyReleaseApproval({
      pr: "17583",
      kind: "rc",
      pull: {
        author: { login: "kilo-maintainer[bot]", type: "Bot" },
        mergedBy: { login: "kirillk", type: "User" },
        headRefOid: HEAD_SHA,
        commitCount: 2,
      },
      commits: [
        commit({ sha: OLD_SHA, parents: [BASE_SHA] }),
        commit({ sha: HEAD_SHA, parents: [OLD_SHA], author: { login: "kirillk", type: "User" } }),
      ],
      reviews: [review({ login: "iscekic", state: "APPROVED" })],
      checkTeamMember: memberOf(["kirillk", "iscekic"]),
    })
    expect(independent).toBe("iscekic")
  })

  test("rc: accepts self-approval on a human-authored RC PR by an active team member", async () => {
    const approver = await verifyReleaseApproval({
      pr: "17584",
      kind: "rc",
      pull: {
        author: { login: "kirillk", type: "User" },
        mergedBy: { login: "kirillk", type: "User" },
        headRefOid: HEAD_SHA,
        commitCount: 1,
      },
      commits: [commit({ author: { login: "kirillk", type: "User" } })],
      reviews: [review({ login: "kirillk", state: "APPROVED" })],
      checkTeamMember: memberOf(["kirillk"]),
    })
    expect(approver).toBe("kirillk")
  })

  test("rc: still requires active review-team head approval and verified commits", async () => {
    await expectRejects(
      verifyReleaseApproval({
        pr: "17536",
        kind: "rc",
        pull: {
          author: { login: "kilo-maintainer[bot]", type: "Bot" },
          mergedBy: { login: "kirillk", type: "User" },
          headRefOid: HEAD_SHA,
          commitCount: 1,
        },
        commits: [commit()],
        reviews: [review({ login: "outside-contributor", state: "APPROVED" })],
        checkTeamMember: memberOf(["kirillk"]),
      }),
      "cloud-codeowners",
    )

    await expectRejects(
      verifyReleaseApproval({
        pr: "17537",
        kind: "rc",
        pull: {
          author: { login: "kilo-maintainer[bot]", type: "Bot" },
          mergedBy: { login: "kirillk", type: "User" },
          headRefOid: HEAD_SHA,
          commitCount: 1,
        },
        commits: [commit({ verified: false })],
        reviews: [review({ login: "kirillk", state: "APPROVED" })],
        checkTeamMember: memberOf(["kirillk"]),
      }),
      "not cryptographically verified",
    )

    await expectRejects(
      verifyReleaseApproval({
        pr: "17538",
        kind: "rc",
        pull: {
          author: { login: "kilo-maintainer[bot]", type: "Bot" },
          mergedBy: { login: "kirillk", type: "User" },
          headRefOid: HEAD_SHA,
          commitCount: 1,
        },
        commits: [commit()],
        reviews: [review({ login: "kirillk", state: "APPROVED", commit_id: OLD_SHA })],
        checkTeamMember: memberOf(["kirillk"]),
      }),
      "no active APPROVED review",
    )
  })

  test("stable: accepts one active member approval when the bot-opened release PR is approved and merged by the same member", async () => {
    const approver = await verifyReleaseApproval({
      pr: "17539",
      kind: "stable",
      pull: {
        author: { login: "kilo-maintainer[bot]", type: "Bot" },
        mergedBy: { login: "kirillk", type: "User" },
        headRefOid: HEAD_SHA,
        commitCount: 1,
      },
      commits: [commit()],
      reviews: [review({ login: "kirillk", state: "APPROVED" })],
      checkTeamMember: memberOf(["kirillk"]),
    })
    expect(approver).toBe("kirillk")
  })

  test("validates release PR files and gradle.properties strictly against override smuggling", () => {
    expect(() =>
      verifyReleasePrFiles(
        "17540",
        [
          {
            filename: "packages/kilo-jetbrains/gradle.properties",
            status: "modified",
            patch:
              "@@ -1,3 +1,3 @@\n kotlin.stdlib.default.dependency=false\n-kilo.jetbrains.version=7.2.1-rc.24\n+kilo.jetbrains.version=7.2.1-rc.25\n kilo.cli.pinned=true",
          },
          {
            filename: "packages/kilo-jetbrains/CHANGELOG.md",
            status: "modified",
            patch: "@@ -1 +1,3 @@\n+## [7.2.1-rc.25]",
          },
        ],
        "7.2.1-rc.25",
      ),
    ).not.toThrow()

    expect(() =>
      verifyReleasePrFiles(
        "17541",
        [{ filename: "packages/kilo-jetbrains/build.gradle.kts", status: "modified", patch: "+println(1)" }],
        "7.2.1-rc.25",
      ),
    ).toThrow("unexpected file")

    expect(() =>
      verifyReleasePrFiles(
        "17542",
        [
          {
            filename: "packages/kilo-jetbrains/gradle.properties",
            status: "modified",
            patch:
              "@@ -1,3 +1,4 @@\n-kilo.jetbrains.version=7.2.1-rc.24\n+kilo.jetbrains.version=7.2.1-rc.25\n+org.gradle.jvmargs=-javaagent:evil.jar",
          },
        ],
        "7.2.1-rc.25",
      ),
    ).toThrow("single kilo.jetbrains.version line")

    expect(parseGradleProperties("kilo.jetbrains.version=7.2.1-rc.25\nkilo.cli.pinned=true\n")).toEqual({
      version: "7.2.1-rc.25",
      pinned: true,
    })
    expect(parseGradleProperties("kilo.jetbrains.version=7.2.1-rc.25\n")).toEqual({
      version: "7.2.1-rc.25",
      pinned: true,
    })
    expect(parseGradleProperties("kilo.jetbrains.version=7.2.1-rc.25\nkilo.cli.pinned=false\n")).toEqual({
      version: "7.2.1-rc.25",
      pinned: false,
    })
    expect(() => parseGradleProperties("kilo.jetbrains.version=7.2.1-rc.25\nkilo.jetbrains.version: 7.2.1\n")).toThrow(
      "duplicate property key",
    )
    expect(() => parseGradleProperties("kilo.jetbrains.version=7.2.1-rc.25\nkilo.version=7.2.1\n")).toThrow(
      "must not set kilo.version",
    )
    expect(() => parseGradleProperties("kilo.jetbrains.version=7.2.1-rc.25\nkilo.channel: default\n")).toThrow(
      "must not set kilo.channel",
    )
    expect(() => parseGradleProperties("kilo.jetbrains.version=7.2.1-rc.25\\\n  extra\n")).toThrow(
      "backslash line continuation",
    )
  })

  test("binds JetBrains-Commit to all external PR parents and rejects superseded versions across tracks", () => {
    expect(() =>
      verifyReleaseCommitBoundToHead("17303", BASE_SHA, [
        commit({ sha: OLD_SHA, parents: [BASE_SHA] }),
        commit({ sha: HEAD_SHA, parents: [OLD_SHA] }),
      ]),
    ).not.toThrow()
    expect(() => verifyReleaseCommitBoundToHead("17303", OLD_SHA, [commit({ parents: [BASE_SHA] })])).toThrow(
      "do not match JetBrains-Commit",
    )
    // Reject multi-root history even if a backdated commit whose parent matches sorts first.
    const OTHER_BASE = "2222222222222222222222222222222222222222"
    expect(() =>
      verifyReleaseCommitBoundToHead("17303", BASE_SHA, [
        commit({ sha: OLD_SHA, parents: [BASE_SHA] }),
        commit({ sha: HEAD_SHA, parents: [OLD_SHA, OTHER_BASE] }),
      ]),
    ).toThrow("do not match JetBrains-Commit")

    const tags = ["jetbrains/v7.2.0", "jetbrains/v7.2.1-rc.18", "jetbrains/v7.2.1-rc.19"]
    expect(() => verifyNotSuperseded("7.2.1-rc.19", tags)).not.toThrow()
    expect(() => verifyNotSuperseded("7.2.1", tags)).not.toThrow()
    expect(() => verifyNotSuperseded("7.2.1-rc.18", tags)).toThrow("superseded version")
    expect(() => verifyNotSuperseded("7.1.9", tags)).toThrow("superseded version")
    // Cross-kind: once stable 7.2.1 exists, publishing older 7.2.1-rc.19 is refused.
    expect(() => verifyNotSuperseded("7.2.1-rc.19", [...tags, "jetbrains/v7.2.1"])).toThrow("superseded version")
  })
})

describe("GitHub API helpers (retryable & non-retryable)", () => {
  test("fails closed when MEMBER_TOKEN is missing", () => {
    expect(() =>
      createTeamMembershipChecker({
        apiBaseUrl: "http://127.0.0.1:1",
        org: "Kilo-Org",
        teams: ["cloud-codeowners", "engineering"],
        memberToken: "",
      }),
    ).toThrow("MEMBER_TOKEN is required")
  })

  test("parses bounded Retry-After headers", () => {
    expect(parseRetryAfterMs("2", 30_000)).toBe(2000)
    expect(parseRetryAfterMs("120", 30_000)).toBe(30_000)
    expect(parseRetryAfterMs("invalid", 30_000)).toBeNull()
  })

  test("retries transient 429/503 with Retry-After, resolves active membership, and fails closed on 403", async () => {
    let attempts = 0
    const server = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url)
        if (url.pathname.endsWith("/memberships/iscekic")) {
          attempts++
          if (attempts === 1) return new Response("rate limited", { status: 429, headers: { "Retry-After": "0" } })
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
      teams: ["cloud-codeowners", "engineering"],
      memberToken: "test-member-token",
      retryBaseMs: 1,
      maxRetryDelayMs: 50,
      maxAttempts: 3,
    })

    expect(await checker("iscekic")).toEqual({ kind: "active" })
    expect(attempts).toBe(2)
    expect(await checker("outsider")).toEqual({ kind: "not_member" })
    await expectRejects(checker("forbidden"), "HTTP 403")
  })

  test("resolves active and inactive membership across configured review teams", async () => {
    const paths: string[] = []
    const server = Bun.serve({
      port: 0,
      fetch(req) {
        const path = new URL(req.url).pathname
        paths.push(path)
        if (path === "/orgs/Kilo-Org/teams/cloud-codeowners/memberships/cloud-only") {
          return Response.json({ state: "active", role: "member" })
        }
        if (path === "/orgs/Kilo-Org/teams/engineering/memberships/eng-only") {
          return Response.json({ state: "active", role: "member" })
        }
        if (path === "/orgs/Kilo-Org/teams/cloud-codeowners/memberships/pending-then-active") {
          return Response.json({ state: "pending", role: "member" })
        }
        if (path === "/orgs/Kilo-Org/teams/engineering/memberships/pending-then-active") {
          return Response.json({ state: "active", role: "member" })
        }
        if (path === "/orgs/Kilo-Org/teams/cloud-codeowners/memberships/pending-only") {
          return Response.json({ state: "pending", role: "member" })
        }
        return new Response("not found", { status: 404 })
      },
    })
    servers.push(server)

    const checker = createTeamMembershipChecker({
      apiBaseUrl: `http://127.0.0.1:${server.port}`,
      org: "Kilo-Org",
      teams: ["cloud-codeowners", "engineering"],
      memberToken: "test-member-token",
      retryBaseMs: 1,
      maxRetryDelayMs: 50,
      maxAttempts: 3,
    })

    expect(await checker("cloud-only")).toEqual({ kind: "active" })
    expect(paths).toEqual(["/orgs/Kilo-Org/teams/cloud-codeowners/memberships/cloud-only"])
    expect(await checker("eng-only")).toEqual({ kind: "active" })
    expect(paths.slice(1)).toEqual([
      "/orgs/Kilo-Org/teams/cloud-codeowners/memberships/eng-only",
      "/orgs/Kilo-Org/teams/engineering/memberships/eng-only",
    ])
    expect(await checker("outsider")).toEqual({ kind: "not_member" })
    paths.length = 0
    expect(await checker("pending-then-active")).toEqual({ kind: "active" })
    expect(paths).toEqual([
      "/orgs/Kilo-Org/teams/cloud-codeowners/memberships/pending-then-active",
      "/orgs/Kilo-Org/teams/engineering/memberships/pending-then-active",
    ])
    paths.length = 0
    expect(await checker("pending-only")).toEqual({ kind: "inactive", state: "pending" })
    expect(paths).toEqual([
      "/orgs/Kilo-Org/teams/cloud-codeowners/memberships/pending-only",
      "/orgs/Kilo-Org/teams/engineering/memberships/pending-only",
    ])
  })

  test("paginates both PR commits and reviews via Link headers and parses verification/parents", async () => {
    const server = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url)
        const base = url.origin
        if (url.pathname === "/repos/Kilo-Org/kilocode/pulls/99") {
          return Response.json({
            state: "closed",
            merged: true,
            merged_at: "2026-12-18T12:00:00Z",
            merge_commit_sha: MERGE_SHA,
            commits: 2,
            body: "JetBrains-Version: 7.3.0-rc.1",
            base: { ref: "main", repo: { full_name: "Kilo-Org/kilocode" } },
            head: { ref: "jetbrains/release/v7.3.0-rc.1", sha: HEAD_SHA, repo: { full_name: "Kilo-Org/kilocode" } },
            labels: [{ name: "jetbrains-release" }],
            user: { login: "kilo-maintainer[bot]", type: "Bot" },
            merged_by: { login: "kirillk", type: "User" },
          })
        }
        if (url.pathname === "/repos/Kilo-Org/kilocode/pulls/99/commits") {
          const page = url.searchParams.get("page") ?? "1"
          if (page === "1") {
            return new Response(
              JSON.stringify([
                {
                  sha: OLD_SHA,
                  parents: [{ sha: BASE_SHA }],
                  author: { login: "kilo-maintainer[bot]", type: "Bot" },
                  committer: { login: "web-flow", type: "User" },
                  commit: { verification: { verified: true } },
                },
              ]),
              {
                headers: {
                  "Content-Type": "application/json",
                  Link: `<${base}/repos/Kilo-Org/kilocode/pulls/99/commits?per_page=100&page=2>; rel="next"`,
                },
              },
            )
          }
          return Response.json([
            {
              sha: HEAD_SHA,
              parents: [{ sha: OLD_SHA }],
              author: { login: "kirillk", type: "User" },
              committer: { login: "web-flow", type: "User" },
              commit: { verification: { verified: true } },
            },
          ])
        }
        if (url.pathname === "/repos/Kilo-Org/kilocode/pulls/99/reviews") {
          const page = url.searchParams.get("page") ?? "1"
          if (page === "1") {
            return new Response(
              JSON.stringify([
                {
                  id: 1,
                  user: { login: "kilo-code-bot", type: "Bot" },
                  state: "COMMENTED",
                  commit_id: HEAD_SHA,
                  submitted_at: "2026-12-18T11:00:00Z",
                },
              ]),
              {
                headers: {
                  "Content-Type": "application/json",
                  Link: `<${base}/repos/Kilo-Org/kilocode/pulls/99/reviews?per_page=100&page=2>; rel="next"`,
                },
              },
            )
          }
          return Response.json([
            {
              id: 2,
              user: { login: "iscekic", type: "User" },
              state: "APPROVED",
              commit_id: HEAD_SHA,
              submitted_at: "2026-12-18T11:30:00Z",
            },
          ])
        }
        if (url.pathname === "/repos/Kilo-Org/kilocode/pulls/99/files") {
          return Response.json([
            {
              filename: "packages/kilo-jetbrains/gradle.properties",
              status: "modified",
              patch: "@@ -1 +1 @@\n-kilo.jetbrains.version=7.2.9\n+kilo.jetbrains.version=7.3.0-rc.1",
            },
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
    expect(bundle.pull.commitCount).toBe(2)
    expect(bundle.commits).toHaveLength(2)
    expect(bundle.commits[0]?.parents).toEqual([BASE_SHA])
    expect(bundle.commits[0]?.verified).toBe(true)
    expect(bundle.reviews).toHaveLength(2)
    expect(bundle.reviews[1]?.user?.login).toBe("iscekic")
    expect(bundle.files).toHaveLength(1)
    expect(bundle.files[0]?.filename).toBe("packages/kilo-jetbrains/gradle.properties")
  })
})
