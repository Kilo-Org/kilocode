# v2-port tracker

Files a `[v2-port]` tracking issue for every merged PR that carries a Kilo-specific change to
`packages/opencode/`, so the behavior can be re-implemented or verified in the opencode v2 rewrite. It is
the automated form of the `pr-track-v1` skill.

## What triggers a run

`.github/workflows/v2-port-tracker.yml` runs on every push to `main` that touches `packages/opencode/**`. A
merged PR lands as such a push. `prs.mjs` maps each commit the push introduced that touches
`packages/opencode/` (plus the head commit) to the merged PR behind it
(`GET /repos/{repo}/commits/{sha}/pulls`) and deduplicates the numbers, so a rebase merge with several
commits, or a merge queue push with several PRs, gives each PR one `track` job and one issue:

- The head commit is looked up first, then at most 49 more, newest first. A warning and the run summary give
  the number skipped.
- A failed lookup is logged and skipped. The job fails only when every lookup failed. Each request is aborted
  after 20 seconds, a rate limit is waited out for at most 30 seconds per wait, up to two waits per request,
  and no lookup starts after five minutes.
- An in-scope commit with no associated PR is tried by the `(#N)` or `Merge pull request #N` in its subject.
  The number counts only if that PR merged into `main` as a commit of the same push, so an upstream `(#N)` is
  ignored. If the whole push resolves nothing, the subjects of its other in-scope commits are tried too. A
  warning names every in-scope commit that still resolves to no PR.
- In each of these cases, replay a missed PR with `workflow_dispatch` (`pr_number`) from `main`.

`gate.mjs` then decides whether each PR actually qualifies:

| Outcome | Condition |
|---|---|
| Skipped | Not merged, bot author, `no-v2-port` label, or already carries `core-v1-changes-port` |
| Qualifies | Diff touches a `packages/opencode/` path with `kilocode` in a segment or filename, or adds a `kilocode_change` marker line in a `packages/opencode/` file |
| Skipped | Anything else — pure upstream merges, formatting, dependency bumps, unmarked shared-code edits |

The gate is deterministic and costs nothing, so most merged PRs never reach the model.

## Where the code lives

| File | Role |
|---|---|
| `prs.mjs` | Maps a push to its merged PRs (or takes the `pr_number` input) and deduplicates them. `prs.test.mjs` covers it. |
| `gate.mjs` | Qualification + writes `v2-port-out/pr.json` and `pr.diff`. `gate.test.mjs` covers it. |
| `prompt.md` | The agent's instructions. Loads the vendored `.kilo/skills/pr-track-v1/SKILL.md` and applies the CI-only deltas. |
| `issue.mjs` | Draft validation, dedup, label ensure, issue create, assignee resolution, PR back-link. `issue.test.mjs` covers it. |

The skill itself lives at `.kilo/skills/pr-track-v1/SKILL.md` so the interactive `/pr-track-v1` command and
CI share one source of truth. CI-only differences (author assignment, no `gh`, no interaction) live in
`prompt.md`, never in the skill.

## Security posture

The agent is steered by untrusted PR text — titles, bodies, diffs, and review comments from any
contributor. So:

- The workflow runs on `push` to `main` and checks out the pushed `main` commit, never the PR head ref.
  No contributor code is ever executed, and checkout uses `persist-credentials: false` so the workflow
  token is not written into the agent's workspace.
- The agent step receives **no `GH_TOKEN`**. `KILO_CONFIG_CONTENT` denies `bash`, `webfetch`, `websearch`,
  `task`, `external_directory`, and the memory/recall tools, and scopes writes to `v2-port-out/**`. The PR
  metadata is pre-fetched and attached, so the agent needs no network and no shell.
- Permissions are explicit **denies**, not `--auto`. An inherited `ask` default is auto-rejected headlessly,
  which aborts the whole run (`packages/opencode/src/cli/cmd/run.ts:1032-1039`); an explicit `deny` returns a
  tool error the agent can recover from. That is why the deny list is spelled out rather than relying on
  defaults, and why the agent never gets `--auto`: a missing allow fails loudly instead of silently
  widening access.
- Every GitHub mutation happens in a separate trusted writer job, with a repository-scoped GitHub App token obtained through STS. The writer accepts draft text, not authoritative PR metadata.
- Runs triggered by a `pull_request` (only when someone edits this directory or the workflow) execute in a
  read-only, secretless `selftest` job that never calls an LLM.

Worst case for a crafted PR is a misleading issue body, which a human reviews. That is the intended
trade-off, and it is why the agent never gets `--auto` — a missing allow entry fails loudly instead of
silently widening access.

## Setup

After the Cloud CI bot authorities are deployed and the payer bot is enrolled, `CI_INFERENCE_SOURCE=org-bot` selects short-lived inference grants from the main-only `agent` environment. The broker renews them without passing GitHub OIDC or the inference token to the model process. The `automation` writer uses the scoped maintainer App grant and `KILO_MAINTAINER_APP_ID`. Unset leaves the existing credentials selected.

Optional repository variables:

| Variable | Default | Purpose |
|---|---|---|
| `V2_PORT_MODEL` | `kilo/anthropic/claude-sonnet-4.6` | Model that writes the issue. |
| `V2_PORT_VARIANT` | `high` | Reasoning effort. |

## Operating it

Dry run against a merged PR, no issue created:

```bash
gh workflow run v2-port-tracker.yml -f pr_number=<N> -f dry_run=true
```

Real run:

```bash
gh workflow run v2-port-tracker.yml -f pr_number=<N>
```

Re-running is safe. An existing tracking issue is detected by the `<!-- v2-port:pr-<N> -->` marker in its
body, and the PR back-link is upserted rather than duplicated.

## Conventions

- Add `no-v2-port` to a PR to stop it being tracked. Use it for Kilo-specific changes that intentionally do
  not need a v2 counterpart.
- Add `core-v1-changes-port` to a PR that is already tracked by hand; the gate then skips it.
- Every filed issue carries `core-v1-changes-port` and is assigned to the PR author. If the author has no
  repo access (external contributors, bots), the issue is created **unassigned** and the run logs a
  `::warning::`.

## Failure handling

| Situation | Result |
|---|---|
| Gate skip, or the agent writes `skip.txt` | Green run with a summary line |
| Agent fails both attempts | Red run; `workflow_dispatch` replays it |
| Draft fails validation (missing section, unresolved placeholder, bad title) | Red run, **nothing created** |
| API error mid-way | Red run; re-run dedups and upserts |

Only the validated draft or skip reason is handed to the issue writer. The writer reads the
source PR metadata directly from GitHub; diffs and agent logs are not included in the handoff.

## Tests

```bash
node .github/v2-port/prs.test.mjs
node .github/v2-port/gate.test.mjs
node .github/v2-port/issue.test.mjs
```

`prs.test.mjs` and `issue.test.mjs` drive the real scripts against a local stub of the GitHub API via the
`DOCS_SYNC_API_BASE` hook, so push-to-PR mapping, dedup, assignee resolution, and comment idempotency are
exercised as real code. The workflow's `selftest` job runs every `*.test.mjs` in this directory.
