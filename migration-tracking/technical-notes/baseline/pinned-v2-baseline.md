# Pinned upstream v2 baseline

Status: living. The latest capture is for the `v2.4.4` sync. Re-measure after each sync. Earlier captures are below; the 2026-08-13 capture at `76dbaf20` survives in git history only.

This file records the upstream release `origin/v2` is synced to, the validation commands that this tree defines, and the result of running them. Compare any failing check against this file, and against `origin/v2` before your change, before you attribute it to a change.

## Current capture: `v2.4.4` (2026-12-16)

The sync merged upstream release parent `00599646774` into `3ccba7bfdaf` (previous pin `45b0c952cf3`) in `5f582e74446`. The table compares the pre-sync base with the adapted tree on macOS, Bun 1.4.4. Core, CLI, server and TUI ran through each package's `bun run test` with fresh home, temp and XDG directories and no inherited Kilo or OpenCode settings. No tests were newly skipped.

| Suite | Pre-sync pass / fail | Sync pass / fail | Comparison |
|---|---|---|---|
| Core | 8,379 / 29 | 8,641 / 29 | Identical failing names. |
| CLI | 481 / 2 | 510 / 2 | Same two port-owner PID failures. Both also failed alone on pristine v2.4.4. |
| Server | 229 / 4 | 239 / 4 | Same artifact and three Git project initialization/provider failures. |
| TUI | 2,168 / 25 | 2,172 / 27 | Two additional usage-limit cases hit `NativeSession is closing or disposed` during mouse setup. Both passed alone, and all 43 tests in `test/app-lifecycle.test.tsx` passed on both the sync and pristine v2.4.4. |
| Gateway core / upstream plugin | 179 / 0; 38 / 0 | 179 / 0; 38 / 0 | Both suites passed. |

After integrating `v2` at `bc8fe358578`, `bun run check` passed 34/34 tasks and `bun run typecheck:tsc` passed 30/30. The workflow, annotation, shared-patch, mirror and metrics checks passed. Gateway coverage includes authoritative zero charges, BYOK, missing-cost fallback, context sizing, compaction and persistence across restart.

The first request grew from 6,616 to 7,176 tokens locally (7,189 in CI). `dd36a8183c1` shortened the built-in personal workspace reference and todo instructions. The integrated capture measured 6,553 tokens with the same eight direct tools and a 6,700-token ceiling. The startup check measured 0 ms median activation for `kilocode.home-memory` across 25 boots.

The signed-out TUI listed Kilo Gateway and Auto Free and answered `ok` at `$0.00`. Cold standalone model listings returned zero `kilo/` rows on both refs, and initial runs timed out waiting for Auto Free. A fresh standalone retry on the sync returned `ok` and persisted zero cost. VS Code Auto Free retried with `Provider returned error`; selecting the free Nemotron 3.5 Super VL model in the same chat returned `green`.

## Previous capture: `v2.4.2` and `v2.4.3` (2026-12-01)

Release parents `55b3550c77d` and `45b0c952cf3` were merged separately. The intermediate v2.4.2 tree passed lint and all 33 workspace typechecks, 86 core conflict-area tests and 60 Solid history tests. The table compares full package suites on the v2.4.1 stack base (`8cf117e26db1`) and the first integrated v2.4.3 tree (`a2eb1a8aaa0c`), using Bun 1.4.4 on macOS with clean per-suite home, tmp and XDG directories. These are measurements, not skips.

| Suite | v2.4.1 pass / fail | v2.4.3 pass / fail | Comparison |
|---|---|---|---|
| Core | 8,244 / 25 | 8,352 / 24 | One new failure: the unhosted inbox projection exposed the stored payload. Fixed in `9ecbd4c18995`. Rerunning all 14 affected files gave **identical 23 failing names** on the fixed sync and pristine v2.4.3 (957 and 950 passed, respectively). |
| CLI | 460 / 3 | 482 / 1 | No sync-only failure name. |
| Server | 159 / 8 | 224 / 4 | All four also failed on base: artifact location isolation and three Git project initialization/provider cases. |
| TUI | 2,076 / 22 | 2,123 / 23 | The 22 base failures remained; the new session Find highlighting test failed alone on both sync and pristine v2.4.3 (7 pass / 1 fail each). |
| Gateway core / upstream plugin | 140 / 0; 38 / 0 | 140 / 0; 38 / 0 | Same results. |

Focused validation found an additional Agent Manager exact-approval regression under a wildcard. After its fix, 158 Kilo permission, browser, notebook and Code Mode tests passed, as did 143 native permission tests. Final lint and both typecheck paths passed (34/34 and 30/30). The first-request capture grew past the 6,700-token ceiling with upstream's inlined Code Mode agent guide. The Kilo plugin now points to the existing skill for workflow details; the same eight direct tools remained and the local capture fell from 6,944 to 6,619 tokens (parent: 6,447; counts vary slightly with temporary paths).

Signed-out probes exercised Gateway CLI, notebook extraction through Code Mode, TUI model search and connect, and managed service startup. A real queued prompt submitted with `resume:false` stayed parked, switched to steer, ran, and left an empty inbox on both refs. PR #16726 records the release-specific resolutions, cross-PR impact and CI status.

## Previous capture: `v2.4.1` (2026-12-01)

Compared `sync-v2-4-1` (upstream release commit `698800f59cf`) with its first-parent stack base `9a878941be5` (upstream `609e4bb6aed`), not with the older pin on `origin/v2`. Both checkouts used Bun 1.4.4 on macOS arm64, frozen installs, per-suite temporary home and XDG directories, and the package `bun run test` scripts.

| Suite | v2.4.0 stack base (pass / fail) | v2.4.1 sync (pass / fail) | Comparison |
|---|---|---|---|
| Core | 8,257 / 4 | 8,265 / 4 | Same failures: Bash conditional process substitution (`once`, `always`), Bash compound syntax, unresolved MCP working-directory pool key. |
| CLI | 463 / 0 | 462 / 1 | Unresponsive managed-port occupancy did not identify the owner PID in the full run. Passed alone on the sync and pristine release. |
| Server | 166 / 1 | 167 / 0 | The paired-machine add/invite/list/remove case timed out on base only and passed alone there. |
| TUI | 2,061 / 24 | 2,074 / 24 | Identical failing test names: caffeine, browser commands, auto-approval, privacy commands, connect/auth, profile/teams, and remote. |
| Gateway core / upstream plugin | 140 / 0; 38 / 0 | 140 / 0; 38 / 0 | Both suites passed. |
| Kilo CLI branding | 180 / 1 | 180 / 1 | Source and compiled TSX and OAuth controls passed on the sync. The missing-model-API case returned 404 instead of 422 on both refs. |

Workspace lint and all 33 typecheck tasks passed on both refs. Workflow, annotations, shared-patch limits, mirror drift, branding audit, generated protocol/client, migration progress and metrics checks passed on the sync. No new skips. In fresh signed-out profiles the standalone CLI returned `ok` and listed the same 12 `kilo/` model IDs on both refs. On the sync the TUI answered `ok`, listed Kilo models, and showed Kilo Gateway under `/connect`, with no error log entries.

## Previous capture: `v2.3.2` (2026-11-20)

`v2.3.1` moved Kilo Flows onto upstream Automations and replaced the exact-match branding adapter with the rule engine plus its audit. `v2.3.2` is a small release on top of it: four commits, 42 files, mostly `packages/ai` Responses protocol code and recorded fixtures, plus a Code Mode extension `modules` option and a `webfetch` output change (no `url` or `format`).

### Refs and method

| Ref | SHA | Note |
|---|---|---|
| Pre-sync Kilo base | `252b4435af` | `origin/v2` when the sync started |
| Previous upstream base | `bd115fdac83` | Parent of `v2.3.1` |
| New upstream base | `de291ab7b1c` | Parent of `v2.3.2` |

Local runs used Bun 1.4.4 (`packageManager`) on macOS arm64. The merge used `bun script/upstream/merge.ts --base-branch HEAD --version v2.3.2` in a scratch worktree. It merged cleanly: no conflicts, no new workflow, no shared file and no mirror touched. Tests ran through the package wrappers (`bun run test`), which set a temporary `HOME`, `OPENCODE_TEST_HOME`, `XDG_*`, `TMPDIR` and `OPENCODE_CONFIG_DIR` as CI does. A raw `bun test` with a hand-set `OPENCODE_TEST_HOME` fails `Core test environment > isolates global home and XDG roots`; that is a harness gap, not an effect of the sync.

### Results

| Check | Result | Detail |
|---|---|---|
| `bun install` | pass | One postinstall blocked by the Bun trust prompt (`bun pm untrusted`); the merge tool regenerated `bun.lock` with no drift |
| `bun run check` | pass | 32/32 turbo typecheck tasks; oxlint emits warnings only, 0 errors |
| `core` tests | **3 fail, host** | 7,858 pass, 39 skip. The three are the recorded macOS bash 3.2 cases: `ShellTool conditional process substitution` (`once`, `always`) and `real-shell compound syntax > bash`. Those test files are unchanged by the sync |
| `ai` tests | pass | 2,266 pass, 29 upstream skips |
| `codemode` tests | pass | 1,692 pass |
| Changed-area focused tests | pass | ai provider and recorded tests 296, core `tool-webfetch` and `model-resolver` 139, codemode `extensions` 52 |
| Kilo package tests | pass | `kilo-plugin` `flow` 35; `kilo-cli` branding (`branding`, `branding-epilogue`, `branding-logo`) 129 |
| Sync tooling tests | pass | 119, after `bun install` in `script/upstream` because the codemods need `ts-morph` |
| Branding audit | pass | `bun run branding:audit` in `packages/kilo-cli`: 1,267 files, 34 allowlisted, no finding |
| Workflow allowlist, annotations, shared patches, mirrors | pass | Workflows 4; annotations 185 shared files against `de291ab7b1c`; shared patches 167 files, 3,020 marked and 560 unmarked lines; 9 mirrors |
| CLI self-test | pass, local | `bun dev --help` prints "Kilo command line interface" and `kilo2`; `bun dev run --standalone` answered `ok`; a webfetch prompt ran the tool and returned the page text |
| TUI self-test | pass, local | `vscode-self-test` `a273fb2`, `--mode dev --build false --surface terminal --headless true`, fresh profile and `--standalone`: branded home (`KILO v2`, `Code · Auto Free Kilo Gateway`), prompt answered `ok` in 2.0s, no `level=ERROR` in `opencode-local.log` |
| Lag after | 0 releases | `list-versions.ts` reports no release newer than `v2.3.2` on `upstream/dev` |

## Previous capture: `v2.2.5` (2026-11-02)

### Refs and method

| Ref | SHA | Note |
|---|---|---|
| Pre-sync Kilo base | `f6363dc897c` | `origin/v2` when the sync started; `origin/v2` `32761461b17` was merged in later (VS Code settings PRs only) |
| Previous upstream base | `74f8d4860f49c563909e6b039b0cc8b454ebce72` | Parent of `v2.1.4` |
| New upstream base | `958f965d35ed44d32b018fd55b02a5357a7748fd` | Parent of `v2.2.5`; one sync for `v2.2.0` to `v2.2.5` (`--allow-skip`) |

Local runs used Bun 1.4.4 (`packageManager`) on macOS arm64 with isolated `OPENCODE_TEST_HOME`, `XDG_*` and `SHELL=/bin/zsh`. The same commands ran on a detached `origin/v2` worktree (`f6f6b25b86f`, upstream `v2.1.4`) for comparison. Type checks ran in a detached worktree outside the repository. The full `v2-baseline.ts --checks` script was not rerun.

### Results

| Check | Result | Detail |
|---|---|---|
| `bun run check` | pass | 30 turbo tasks; oxlint 181 warnings, 0 errors |
| `bun run typecheck:tsc` | pass | 28 tasks |
| `core` tests | pass | 7,205 pass, 35 skip (`origin/v2`: 6,816 pass, 43 skip) |
| `tui` tests | pass | 1,718 pass, 3 skip, after the `/usage` fix (`origin/v2`: 1,669 pass, 2 skip). One new upstream test skipped, see below |
| `cli` tests | **3 fail** | 355 pass, 10 skip. `debug-paths` fails as on `origin/v2` (`OPENCODE_TEST_HOME`). Two new or changed `service.test.ts` port-owner tests fail on this host: `lsof` takes 0.8 to 1.1 s here and `PortOwner.describe` allows 1 s. One new upstream test skipped, see below |
| `ai`, `codemode`, `util`, `schema`, `client`, `protocol`, `server`, `plugin` tests | pass | ai 1,990 (28 upstream skips), codemode 1,498, util 140, schema 90, client 257, protocol 10, server 115, plugin 37 |
| Kilo package tests | pass | gateway-core 124, kilo-plugin 320, kilo-cli 318, kilo-vscode 300 |
| Sync tooling tests | pass | 100 |
| `client`, `protocol` `check:generated` | pass | No drift. Upstream removed `services/www` `check:generated` |
| VS Code extension build | pass | `bun run build` in `packages/kilo-vscode` |
| Native Kilo build | pass, local | `--single --skip-install`; the compiled `kilo2` answered a Gateway prompt with and without an image attachment |
| CLI and TUI self-test | pass, local | `bun dev run --standalone`, TUI prompt, model picker, `/connect` and Kilo `/usage` |
| Workflow allowlist, annotations, shared patches, progress map | pass | Shared patches: 68 files, 534 marked and 76 unmarked lines against `958f965d35e` |

### Skipped upstream tests

Both are new in `v2.2` and fail only because of existing Kilo patches. Each skip is marked and listed in `script/upstream/shared-patches.json`; remove it when the patch moves.

1. `packages/cli/test/server-connection.test.ts`, `local config commands do not start or require a server`: `mcp add` writes `kilo2.json` through the Kilo patch in `handlers/mcp/add.ts`.
2. `packages/tui/test/usage-limits.test.tsx`: expects upstream's model picker row pricing and the OpenCode Console `/usage` dialog.

## Previous capture: `v2.1.4` (2026-10-27)

### Refs and method

| Ref | SHA | Note |
|---|---|---|
| Sync branch (measured) | `7bb3cc3fdba7e1a50258f74f7f1cd91f9c9fcd49` | `upstream-merge-2-1-4`, PR #15500; sync merge `d8a8941f87`, Kilo plugin type annotation `f93d652376`, patch-limit correction `7bb3cc3fdb` |
| Pre-sync Kilo base | `80b01782c0` | Includes the branding work from #15417 |
| Previous upstream base | `37d973754ba6cc31732f93421c0c18b675841573` | Parent of `v2.1.3` |
| New upstream base | `74f8d4860f49c563909e6b039b0cc8b454ebce72` | Parent of `v2.1.4`; selected release target, not the tag or `2.2` |

Evidence combines isolated local checks during this sync with GitHub Actions on the measured commit. The full `v2-baseline.ts --checks` script was **not** rerun; this is not a fresh full local baseline capture. Local commands used Bun 1.4.4 through `npx` because the shell's Bun was 1.4.2. The current local host is macOS arm64 with Node v24.18.0. Tests used temporary `OPENCODE_TEST_HOME` and `XDG_*` directories. CLI self-tests used fresh `KILO_V2_PROFILE` directories and `--standalone`.

### Results

| Check | Result | Detail |
|---|---|---|
| `install --frozen-lockfile` | pass | Local; lockfile accepted after the merge |
| `bun run check` | pass | Local and pre-push hook with Bun 1.4.4: 28 typecheck tasks, lint 208 warnings and 0 errors. The explicit effect return type in the existing Kilo seam fixes Bun TS7023; no suppression or hook bypass |
| Official `typecheck:tsc` | pass | 28 local tasks, including all three Kilo packages. Their CI scripts were added because upstream's new official TypeScript task otherwise skipped them |
| Linux and Windows unit shards | pass, CI | [Test workflow at `7bb3cc3fdb`](https://github.com/Kilo-Org/kilocode/actions/runs/40521909682); all Linux and Windows unit jobs pass. This does not establish that every local macOS test passes |
| Kilo packages and macOS platform tests | pass, CI | [Kilo workflow at `7bb3cc3fdb`](https://github.com/Kilo-Org/kilocode/actions/runs/40521909666) |
| Core plugin/Kilo regressions | pass, local | 467 tests. Additional focused compaction, runner and changed-core suites passed during the sync |
| Kilo host regressions | pass, local | Full suite: 169 tests before the type-only seam annotation; plugin/RPC/updater rerun after the annotation: 38 tests |
| Gateway and Kilo plugin suites | pass, local | Gateway core 124, Kilo plugin 206 |
| AI suite | pass, local | 1,828 pass, 28 existing upstream skips; no skips added by this sync |
| Server suite and client checks | pass, local | Full server suite 95 tests; focused client suite 45 tests; client generation left no additional drift |
| Terminal MCP input lifecycle | pass, local | Four upstream MCP/Kilo lifecycle tests. Detached writes return an error and do not queue input for a later attachment |
| Source and compiled branding | pass, local | 51 branding tests include OAuth escaping, upstream controls, real TSX rendering and compiled fixtures. Smoke checks cover Kilo help, terminal title, update instructions and blocked OpenCode upgrades |
| Live CLI self-test | pass, local | Isolated Gateway request returned `SYNC_214_OK`. `debug heap-dump --help` and its no-server guard behaved as expected |
| Native Kilo build | pass, local and CI | Local `--single --skip-install`; CI builds `darwin-arm64` and `linux-x64` |
| CLI Linux/Windows builds and SDK package | pass, CI | Test workflow linked above |
| Sync tooling | pass | 89 local tests; CI sync-tooling job passes. The manifest transform now preserves Kilo scripts and exports with a three-way merge |
| Workflow allowlist, annotations, shared patches and progress map | pass | CI and local checks. Shared patches: 56 files, 437 marked and 39 unmarked lines against `74f8d4860f4` |
| Full local turbo test run, baseline script, effect-pattern audit and all generated-file checks | not rerun | Earlier captures are historical evidence, not results for this pin |
| Live browser sign-in and cross-platform binary execution | not run locally | OAuth rendering tests are not proof of live browser sign-in |

### CI failures resolved and remaining limits

- The first Linux unit run timed out in `config plugin reloads > loads skills when .agents appears after startup`. The test and reload code were unchanged by this sync. The isolated file passed 12/12, the exact failed 19-file batch passed 195/195, and one CI retry passed. All unit jobs also pass on `7bb3cc3fdb`; no test timeout or assertion was weakened.
- The shared-patch guard failed after the type annotation added one marked line. The limit was corrected from 436 to 437 in `7bb3cc3fdb`; the guard now passes. No additional shared behavior was added by that correction.
- A broad local TUI run with Bun's default timeout did not complete. Its two reported timeout cases passed in the isolated six-test file with the package's 30-second timeout. Focused changed-surface tests and Linux/Windows CI pass; do not describe this as a full local TUI pass.
- The 13 macOS shell/login-shell failures in the 2.1.3 capture were not remeasured as a set. They are historical platform notes, not newly verified failures or fixes at this pin.
- At this capture all executed build, unit, typecheck and Kilo guard jobs on #15500 pass. E2E jobs remain skipped by the existing fork workflow; Kilo Code Review is pending. A skipped job is not a pass.

### Migrated feature preservation

The compaction conflict keeps both Kilo provider billing and upstream background usage accounting. The branding adapter from #15417 stays in Kilo-owned code; its docs URL, restart sentence and update epilogue were adapted to the new upstream text. Host mirrors gained the new heap-dump handler and cross-libc install flag. The manifest export regression, missing Kilo CI typechecks and detached-terminal false-success path were fixed with regression coverage. Tracker output was regenerated without intentionally removing a completed feature or changing a completed disposition to dropped. These checks cover the affected paths; they are not an automated guarantee for every migrated feature or indirect dependency.

## Previous capture: `v2.1.3` (2026-10-23)

### Refs

| Ref | SHA | Date | Note |
|---|---|---|---|
| Sync branch (measured) | `021d6b31848` | 2026-10-23 | `sync-v2-1-3`: the `v2.1.3` sync merge `0d8ae9be328` plus `origin/v2` `2af82eef6a8` (#15405). After the later merge of `origin/v2` `aa7d29226e4` (#15345, #15407) at `d75e69380b1`, `check`, the generated-file checks, the Kilo checks and the `tui` (1,604), `plugin` (9), `kilo-plugin` (188) and `kilo-cli` (62) tests were run again and pass |
| Current upstream base | `37d973754ba6cc31732f93421c0c18b675841573` | 2026-10-22 | Release commit of `v2.1.3` (parent of the tag) |
| `upstream/dev` at capture | `2a3e7c0f349` | 2026-10-23 | 72 commits past the current base. Lag: 1 release (`v2.1.4`) |

Measured with `bun migration-tracking/technical-notes/script/v2-baseline.ts --checks` in a clean detached worktree outside the repository. Toolchain: bun 1.4.4 (the new `packageManager`), node v25.2.1, macOS 26.6 arm64, macOS bash 3.2, `rg` on PATH (Homebrew), login shell fish. `origin/v2` `2af82eef6a8` was measured with the same script (`--only test`) and bun 1.4.2.

### Results

| Check | Result | Detail |
|---|---|---|
| `install`, `check` (`bun run check`), effect simplification lint and rule tests | pass | `bun.lock` unchanged. `check`: 28/28 turbo tasks, oxlint 209 warnings, 0 errors |
| `test` (`bun turbo test --continue --force`, isolated) | **fail** | 25/26 tasks pass, 4 min 8 s. `@opencode/core`: 6,732 pass, 13 fail (`origin/v2`: 6,693 pass, the same 13 fail). All other packages pass, for example `@opencode/cli` 339, `@opencode/tui` 1,601, `@opencode/server` 87, `@kilocode/gateway-core` 104, `@kilocode/kilo-plugin` 188, `@kilocode/kilo-cli` 62 |
| `client`, `www`, `protocol` `check:generated` | pass | No drift |
| `sdk-verify-package`, `codemode-publish-dry-run` | pass | |
| CLI build, binary version, service smoke | pass | |
| Kilo build, host smoke, CLI startup ratchet | pass | |
| Workflow allowlist, annotations, shared patches, progress map, Kilo import rule | pass | Shared patches: 46 files, 334 marked and 39 unmarked lines against `37d973754ba` (at `d75e69380b1`) |
| Node build and smoke | not run | CI pins Node 26.4.0; this host has v25.2.1 |
| `lint:effect-patterns` | **fail** | 27 errors, unchanged. Not run by CI |

### Current reds

The 13 `@opencode/core` cases of the `v2.1.1` capture, unchanged. The failure set is identical on `origin/v2` `2af82eef6a8` (before the sync) on this host. None is attributable to the sync or to a Kilo change.

1. **macOS bash 3.2, 7 cases:** `ShellTool conditional process substitution` (4), `ShellTool compound syntax approval compatibility` (2), `real-shell compound syntax > bash` (1). Green on Linux CI.
2. **Login shell, 6 cases:** `Session.shell > …` (`packages/core/test/session-shell.test.ts`) times out when `SHELL` is fish. With `SHELL=/bin/zsh` the file passes (9 pass).

## Previous capture: `v2.1.1` (2026-10-23)

### Refs

| Ref | SHA | Date | Note |
|---|---|---|---|
| Sync branch (measured) | `3c4b1fdf849` | 2026-10-23 | `sync-v2-1-1`: the `v2.1.1` sync merge `b80adececc8` plus `origin/v2` `2663e72e7f8` (#15372) |
| Current upstream base | `e9ac459c2e62e3e5b04c13e2322ded2dc2680f65` | 2026-10-20 | Release commit of `v2.1.1` (parent of the tag) |
| `upstream/dev` at capture | `74f8d4860f4` | 2026-10-23 | 167 commits past the current base. Lag: 2 releases (`v2.1.2`, `v2.1.3`) |

Measured with `bun migration-tracking/technical-notes/script/v2-baseline.ts --checks` in a clean worktree. Toolchain: bun 1.4.2, node v25.2.1, macOS 26.6 arm64, macOS bash 3.2, `rg` on PATH (Homebrew), login shell fish.

### Results

| Check | Result | Detail |
|---|---|---|
| `install`, `check` (`bun run check`), effect simplification lint and rule tests | pass | `bun.lock` unchanged. `check`: 28/28 turbo tasks, oxlint 213 warnings, 0 errors |
| `test` (`bun turbo test --continue --force`, isolated) | **fail** | 25/26 tasks pass, 4 min 6 s. `@opencode/core`: 6,693 pass, 13 fail. All other packages pass, for example `@opencode/cli` 339, `@opencode/tui` 1,559, `@opencode/server` 87, `@kilocode/gateway-core` 101, `@kilocode/kilo-plugin` 173, `@kilocode/kilo-cli` 53 |
| `client`, `www`, `protocol` `check:generated` | pass | No drift |
| `sdk-verify-package`, `codemode-publish-dry-run` | pass | |
| CLI build, binary version, service smoke | pass | |
| Kilo build, host smoke, CLI startup ratchet | pass | |
| Workflow allowlist, annotations, shared patches, progress map, Kilo import rule | pass | Shared patches: 42 files, 275 marked and 39 unmarked lines against `e9ac459c2e6` |
| Node build and smoke | not run | CI pins Node 26.4.0; this host has v25.2.1 |
| `lint:effect-patterns` | **fail** | 27 errors, unchanged. Not run by CI |

### Current reds

The same 13 `@opencode/core` cases fail on `origin/v2` `a1e74c10d7d` (before the sync) on this host. None is attributable to the sync or to a Kilo change.

1. **macOS bash 3.2, 7 cases, unchanged:** `ShellTool conditional process substitution` (4), `ShellTool compound syntax approval compatibility` (2), `real-shell compound syntax > bash` (1). Green on Linux CI.
2. **Login shell, 6 cases, new on this host:** `Session.shell > …` (`packages/core/test/session-shell.test.ts`) times out after 5 s when `SHELL` is fish. With `SHELL=/bin/zsh` the file passes (9 pass).
3. The 23 ripgrep-backed cases of the previous capture pass now that `rg` is on PATH.
4. Outside turbo, `packages/cli/test/debug-paths.test.ts` fails when `OPENCODE_TEST_HOME` is set (it expects the real home directory). It passes without that variable and in the turbo run.

## Previous capture: `v2.0.30` (2026-10-16)

### Refs

| Ref | SHA | Date | Note |
|---|---|---|---|
| `origin/v2` (measured) | `98ead1f27eab2fc9e48fa664ec9cf0df3280427c` | 2026-10-16 | `Merge pull request #15178`. Upstream `v2.0.30` plus Kilo changes: `packages/kilo-gateway-core`, `packages/kilo-plugin`, sync tooling, docs, removed upstream apps (#15151) |
| Current upstream base | `775d1d0d7138fd9b4de455186ff2c1b1e2505a3b` | 2026-10-15 | Release commit of `v2.0.30` (parent of the tag), merged by #15136 |
| `upstream/dev` at capture | `07bbd0fd166` | 2026-10-16 | 58 commits past the current base. Lag: 2 releases (`v2.0.31`, `v2.0.32`), 1 day |
| Initial base | `5e73d5cb1f788637b1b3d5cf1298ea694cbad0c5` | 2026-10-08 | See the previous capture |

The `packages/cli` version at the current base is `2.0.29`, because the bump to 2.0.30 lives only in the tag commit. Toolchain: the same host as the previous capture (bun 1.4.2, node v24.13.0, macOS bash 3.2, no `rg`, no ffmpeg). Tests ran with isolated `OPENCODE_TEST_HOME` and `XDG_*` directories in a clean worktree.

### Results

| Check | Result | Detail |
|---|---|---|
| `bun install` | pass | 1,163 packages installed in a fresh worktree; `bun.lock` unchanged |
| `bun typecheck` (`--force`) | pass | 27/27 turbo tasks, 0 cached, 35 s. Includes `@kilocode/gateway-core` and `@kilocode/kilo-plugin` |
| `bun run lint` | pass | Now `oxlint` only (the gui-extensions scan left with #15151): 214 warnings, 0 errors |
| `bun run lint:effect-simplifications`, `test:effect-simplification-rules` | pass | 10/10 rule tests |
| `bun run lint:effect-patterns` | **fail** | 27 errors, unchanged: 20 `no-star-import`, 4 `no-effect-die-string`, 2 `no-json-parse-cast`, 1 `no-import-alias`. Not run by CI |
| `GITHUB_ACTIONS=false bun turbo test --continue --force` | **fail** | 22/25 tasks pass, 8 min 22 s. `@opencode/core`: 6,593 pass, 37 fail. `@opencode/cli`: 1 fail. `@opencode/tui`: 1 fail. 9 of these 39 are load flakes (see below) |
| `packages/client` `check:generated` | pass | No drift |
| `services/www` `check:generated` | pass | |
| `packages/protocol` `check:generated` | pass | No longer stale (it was at the initial base) |
| `packages/cli` build + `service-smoke.ts` | pass | Smoke exits 0 |
| Node build + `service-smoke --node` | not run | CI pins Node 26.4.0; this host has 24.13.0 |
| Kilo CI on `origin/v2` | green | Push of `98ead1f27e`: `typecheck`, `unit (linux)`, `unit (windows)`, `shared upstream patches`, `upstream sync tooling tests`, `workflow allowlist`, `migration progress map` succeed; `e2e` skipped. `e2e` is skipped on the fork since #15151 (`affected` in `test.yml` is `if: false`); it still ran on the sync PR #15136, where Windows failed and Linux passed |

### Current reds

None is attributable to a Kilo change. The failing tests do not exercise the 14 shared files Kilo changes (`bun script/check-shared-patches.ts`), the 30 host-environment cases fail the same way at the initial base, and the rest pass when re-run alone.

1. **Host environment, 30 cases in `@opencode/core`, unchanged from the previous capture:** 7 shell cases (macOS bash 3.2) and 23 ripgrep-backed cases (no `rg`; `Ripgrep > …` 11, `search tools > …` 12). Green on Linux CI.
2. **Load flakes, 9 cases, pass when re-run alone:** `util.flock` (4) and `util.effect-flock` (2) stale-lock recovery, `ConfigInstructionPlugin.Plugin > reloads configured sources…` (core); `export is raw by default…` (`packages/cli/test/import-export.test.ts`, timed out at 211 s); `the pane edge matches the visible reviewed card in light mode` (`packages/tui/test/cli/tui/diff-viewer.test.tsx`, timed out). Each passed in an isolated re-run of its file (core 35 pass, cli 5 pass, tui 104 pass with the package's `--timeout 30000`). Treat a failure here as a flake only after one isolated re-run.
3. **Not gated by CI:** `lint:effect-patterns`, 27 errors.

### Kilo packages

| Package | typecheck | test |
|---|---|---|
| `@kilocode/gateway-core` | pass | 36 pass, 0 fail |
| `@kilocode/kilo-plugin` | pass | 1 pass, 0 fail |

## Validation commands defined by this tree

Derived from the root `package.json`, `.github/workflows/check.yml`, `.github/workflows/check-test.yml` and per-package scripts. The local/official compiler distinction below was refreshed for `v2.1.4`; result coverage is stated in the current capture.

| Purpose | Command | Working dir | Run by upstream CI |
|---|---|---|---|
| Install | `bun install` | root | yes |
| Local lint and typecheck (pre-push hook) | `bun run check` (= `bun run lint && bun run typecheck`) | root | CI runs lint and official TypeScript separately |
| Local typecheck all packages | `bun typecheck` (= `bun turbo typecheck --concurrency=3`) | root | no; upstream packages use Bun's checker locally |
| Official TypeScript for all packages | `bun run typecheck:tsc` | root | yes, `check.yml`; Kilo packages define this script too |
| Unit tests | `GITHUB_ACTIONS=false bun turbo test --continue` (CI adds `--affected --concurrency=3`) | root (turbo runs each package's own `test`) | yes |
| Effect simplification lint | `bun run lint:effect-simplifications`, `bun run test:effect-simplification-rules` | root | yes |
| Effect pattern lint | `bun run lint:effect-patterns` | root | no |
| Generated client | `bun run check:generated` | `packages/client` | yes (Linux) |
| Generated docs | `bun run check:generated` | `services/www` | yes (Linux) |
| Generated protocol OpenAPI | `bun run check:generated` | `packages/protocol` | no |
| CLI build | `bun run script/build.ts --single --skip-install` | `packages/cli` | yes |
| Service smoke | `bun run script/service-smoke.ts` (isolated `HOME`/XDG temp dir) | `packages/cli` | yes |
| Node build and smoke | `bun run script/build-node.ts --single --skip-install --outdir=dist/node`, then `service-smoke.ts --node` | `packages/cli` | yes (Node 26.4.0) |

Constraints:

- Tests cannot run from the root (`bunfig.toml` test root `do-not-run-tests-from-root`). Run them from a package directory or through turbo.
- Use package scripts, not direct compiler invocations. `bun typecheck` uses Bun's checker in upstream packages and official TypeScript in Kilo packages. `bun run typecheck:tsc` uses official TypeScript; it is the source of truth when the compilers disagree.
- `.husky/pre-push` checks the bun version, then runs `bun run check`.
- `check.yml` and `check-test.yml` (upstream's `test.yml` before v2.2) run on pushes to branches named `dev` or `v2`, and on every pull request. Upstream's `check.yml` filters pushes and pull requests by branch (`[dev, v2]` at the initial base, `[dev]` at `v2.0.30`). Kilo changed it on 2026-10-13 (#15016; `.github/workflows/check.yml:5-7`, marked): `v2` is in the push branches and the pull-request trigger is unfiltered, so a PR into `v2` or into a stacked PR branch is checked. `test.yml` already runs on every pull request upstream; Kilo added `v2` to its push branches (the same trigger now lives in `check-test.yml`). **Verified 2026-10-16:** `typecheck` (`check.yml`), `unit (linux)` and `unit (windows)` (`test.yml`, now `check-test.yml`) and the `kilo-v2.yml` jobs run on the fork; `typecheck` ran and passed on #15192, whose base is `fold-plan-delta`. `e2e` is skipped on the fork since #15151 (`affected` in `test.yml` is `if: false`); it still ran on #15136, where Windows failed and Linux passed. The 2026-10-11 capture had found no pull request targeting the integration branch or `kilo-v2-clean-bootstrap` (`gh pr list`).
- `packages/www` no longer exists. Generated docs live in `services/www`, and `typecheck.yml` was replaced by `check.yml`.

## Previous capture: initial base (2026-10-11)

Recorded by the discovery phase on `kilo-v2-clean-bootstrap`. Kept as evidence; the sections below describe that capture.


### Refs

| Ref | SHA | Date | Subject |
|---|---|---|---|
| Upstream base (pinned) | `5e73d5cb1f788637b1b3d5cf1298ea694cbad0c5` | 2026-10-08 | `feat(core): add Google Cloud credential setup for Vertex (#53798)` |
| Release marker `v2.0.26` | `9b4ec5714d481559990db0a816d5dec19541a814` | — | Version-bump commit whose parent is the base. It is not on `upstream/v2` and is not a merge target |
| `upstream/v2` at capture | `d2905b8ddae8b0353cd2166d68d59795397921db` | 2026-10-09 | `feat(ai): add Vertex AI Interactions route (#54175)`. 31 commits ahead of the base |
| Kilo integration branch `origin/v2` | `5e73d5cb` | — | Equal to the base |
| Phase branch `kilo-v2-clean-bootstrap` (HEAD) | `a876c2912a5fd114066ce34e3a3fcc79f7f0a1b0` | 2026-10-11 | Base plus 2 documentation commits (`c4042b39a1`, `a876c2912a`). No source changes |
| V1 target `origin/main` | `fb7e96eda5409517a05948b9efaf01c53997bf6e` | 2026-10-09 | `Merge pull request #14893 …` |

The `packages/cli` version at the base is `2.0.25`, because the bump to 2.0.26 lives only in the tag commit.

### Ancestry

| Check | Result |
|---|---|
| `git merge-base --is-ancestor 5e73d5cb upstream/v2` | true |
| `git rev-list --count 5e73d5cb..HEAD` | 2 (documentation only) |
| `git merge-base 5e73d5cb fb7e96ed` | `0e2dd4ad` (`chore: generate`, 2026-06-26): the dev/v2 divergence point, also the last common commit with Kilo v1 |
| Commits from `0e2dd4ad` to the base | 4,343 |
| Commits from `0e2dd4ad` to V1 | 18,848 |

### Toolchain (this host)

| Tool | This host | Upstream CI |
|---|---|---|
| bun | 1.4.2 (equals `packageManager` `bun@1.4.2`) | from `package.json` via `.github/actions/setup-bun` |
| node | v24.13.0 | 24 for install and unit; 26.4.0 for the Node build step |
| git | 2.50.1 (Apple Git-155) | runner default |
| OS | macOS 26.3.1 (25D2128), arm64 | `blacksmith-4vcpu-ubuntu-2404`, `blacksmith-4vcpu-windows-2025` |
| `/bin/bash` | GNU bash 3.2.57 (macOS system bash) | bash 5.x on Linux runners |
| `rg` on PATH | absent | present on runners (UNVERIFIED; inferred from green upstream unit runs) |
| ffmpeg | absent | — |

The working tree also contains ignored leftover directories from an earlier v1 checkout (for example `packages/kilo-*` holding only `node_modules`). They are not tracked, are not workspaces of this tree, and do not affect the checks below.

### Results on the phase branch (2026-10-11)

HEAD `a876c291` carries no source changes, so these are the results for pristine upstream `5e73d5cb`.

| Check | Result | Detail |
|---|---|---|
| `bun install` | pass | "Checked 2477 installs across 2941 packages (no changes)". `bun.lock` unchanged |
| `bun typecheck` | pass | 36/36 turbo tasks. The first run was a full turbo cache replay, so it was re-run with `--force`: 36/36 pass, 0 cached, 22.3 s |
| `bun run lint` | pass | oxlint: 1,509 warnings, 0 errors. ast-grep gui-extensions scan and sdk-docs: 0 problems |
| `bun run check` (lint + typecheck) | pass | Follows from the two rows above |
| `bun run lint:effect-simplifications` | pass | |
| `bun run lint:effect-patterns` | **fail** | 27 errors: 20 `no-star-import`, 4 `no-effect-die-string`, 2 `no-json-parse-cast`, 1 `no-import-alias`. Not run by CI |
| `GITHUB_ACTIONS=false bun turbo test --continue` | **fail** | 26/27 tasks pass. Only `@opencode/core#test` fails: 6,535 pass, 30 fail (see below) |
| `packages/client` `check:generated` | pass | No drift |
| `services/www` `check:generated` | pass | |
| `packages/protocol` `check:generated` | **fail** | "Generated OpenAPI document is stale". Regenerating gives `openapi.json` +951/−70 lines (for example, new `404 LocationNotFoundError` responses). Not run by CI. The file was restored after the probe; the tree is clean |
| `packages/cli` build + `service-smoke.ts` | pass | 50 s build, smoke exits 0 |
| Node build + `service-smoke --node` | not run | CI pins Node 26.4.0; this host has 24.13.0 |
| Upstream CI at the base | green | `gh api …/commits/5e73d5cb/check-runs`: `typecheck`, `unit (linux)`, `unit (windows)`, `e2e (linux)`, `e2e (windows)`, `build-cli` and the signing jobs all succeed |

### Reds at the initial base

Recorded as found, without fixes. None comes from a Kilo change: the tree has none.

#### Host-environment failures (green on upstream CI)

1. **`@opencode/core` shell tests, 7 cases.** `ShellTool conditional process substitution` (4: legacy and native, `once` and `always`), `ShellTool compound syntax approval compatibility` (2) and `real-shell compound syntax > bash` (1). Output: `/bin/bash: wait: pid … is not a child of this shell`, exit 127. Probable cause: macOS system bash 3.2. Linux runners use bash 5.
2. **`@opencode/core` ripgrep-backed tests, 23 cases.** `Ripgrep > …` (11) and `search tools > …` (12). Cause: `Ripgrep.Error: ripgrep execution failed` → `HttpClientError: Transport error (GET https://github.com/BurntSushi/ripgrep/releases/download/15.1.0/…)`. No `rg` is on PATH, and the in-test download is refused even though the URL is reachable from a normal shell. Install `rg` to clear it (UNVERIFIED).

The failures recorded for `76dbaf20` (`opencode-drive` JSON parse, the tui footer `Café`, `pa-PK` ICU, ffmpeg) do not reproduce at this base: the `app` and `tui` suites pass, and `opencode-drive` no longer exists in this tree.

#### Not gated by CI

3. `lint:effect-patterns`: 27 errors.
4. `packages/protocol` `check:generated`: stale `openapi.json`.

Use these only as deltas against this table.

## Out of scope for this baseline

- **Kilo packages beyond the table above.** Kilo package checks (`kilo-vscode` typecheck, JetBrains Gradle build) start once each package lands. Each landing adds its row to "Kilo packages" in the current capture.
- **Fork CI settings.** `kilo-v2.yml` runs the Kilo jobs; repo and Actions settings stay an admin task.

## Reproducer

From the repository root, in a clean worktree:

```sh
bun migration-tracking/technical-notes/script/v2-baseline.ts            # refs and ancestry only, offline
bun migration-tracking/technical-notes/script/v2-baseline.ts --checks   # plus every check, logs in baseline/logs/ (gitignored)
bun migration-tracking/technical-notes/script/v2-baseline.ts --checks --only test,cli-build   # a subset, for example one re-run
```

The script takes the base from `pinned()` (`script/upstream/utils/upstream.ts`), so it follows each sync without an edit, and refuses to run the checks unless the pin is an ancestor of `HEAD` and of `upstream/dev` (when that ref exists locally). `--checks` runs the commands of `check.yml`, `test.yml` and `kilo-v2.yml` in CI order, plus the two checks CI does not run (`lint:effect-patterns`, `packages/protocol` `check:generated`, reported but not failing the run). It runs turbo test with `--force` and isolated `OPENCODE_TEST_HOME` and `XDG_*` directories. The CI steps it does not mirror, and why, are listed at the top of the script.

The 2026-10-23 capture used the script. The older captures predate it. The 2026-10-16 capture used a throwaway script outside the repo with the same isolation, in a clean worktree, and the sequence of the table above (turbo test also `--force`). The 2026-10-11 capture used the sequence: install, typecheck (`--force` re-run), lint, turbo test `--continue`, the three `check:generated` commands, then CLI build and service smoke.
