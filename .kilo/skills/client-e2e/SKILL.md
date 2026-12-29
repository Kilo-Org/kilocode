---
name: client-e2e
description: Use when running, selecting, or troubleshooting the headless managed-policy E2E labs for the CLI/TUI, VS Code, or JetBrains clients — client decision table, prerequisites, selectors and `--list`, `--no-build`, VS Code package/execute and registered session interactions, artifacts/reports, exit codes, VNC URL, explicit JetBrains consent workflow, cleanup, and troubleshooting.
---

# Client E2E (Headless Managed-Policy Labs)

The repository ships three Docker-based runners for the shared managed-policy E2E catalog: CLI/TUI, VS Code, and JetBrains. They run locally and in CI-like Linux/macOS Docker environments with host `DISPLAY` unset and non-interactive stdin, using synthetic loopback fixtures with no production credentials.

These runners are standalone. They are **not** wired into `.github/workflows`, and no CI workflow, job, required check, or schedule is added or changed for them. Do not add the labs to CI workflows.

## Choose a client

| Client | Command | Display path | Default artifacts |
|---|---|---|---|
| CLI/TUI | `bun run e2e:cli -- [options] [selectors...]` | Docker Xvfb + Openbox + tmux | `packages/opencode/.artifacts/policy-<id>/` |
| VS Code | `bun run e2e:vscode -- [options] [selectors...]` | Docker Xvfb + loopback CDP | temp `<tmpdir>/kilo-managed-policy-e2e/` |
| JetBrains | `bun run e2e:jetbrains -- --accept-consent [options] [-- selectors...]` | Docker Xvnc + loopback noVNC | `packages/kilo-jetbrains/.artifacts/policy-<id>/` |

Package aliases and direct script paths remain valid:

```bash
bun run --cwd packages/opencode e2e:cli -- --list
bun run --cwd packages/kilo-vscode test:managed-policy-e2e -- --list
bun run --cwd packages/kilo-jetbrains e2e:jetbrains -- --list
```

Legacy paths also work: `packages/opencode/script/kilocode/managed-policy/run.ts` (CLI/TUI) and `packages/kilo-jetbrains/script/managed-policy/docker/run.ts` (JetBrains). The VS Code `--native` flag keeps the legacy host-display runner for debugging; the default path is Docker and headless.

## Prerequisites

- Bun matching the repository pin (1.4.4) on the host, and dependencies installed (`bun install` at the repository root).
- Docker daemon available locally (rootful, rootless, or userns-remap). macOS arm64 runs native `linux/arm64` containers or `--platform linux/amd64` emulation; Linux hosts run Docker natively. Windows hosts use WSL2/Linux; the Docker path rejects native Windows mount paths.
- Network access on the first run for the Docker image, pinned downloads (VS Code archive, IDEA, Core archive), and Linux-target CLI/VSIX/plugin ZIP builds. Images and build outputs are cached afterward; removals are listed in Troubleshooting.
- Java 21 + Gradle only when the JetBrains plugin ZIP must be built on demand. Supply `--kilo-zip <path>` or reuse an existing ZIP with `--no-build` to skip that build.
- No host display, VNC client, or production credentials are required. Containers receive read-only inputs and writable artifact mounts: JetBrains mounts the repository read-only at `/work` (with artifacts and the named `/state` volume writable); CLI/TUI mounts only the built CLI `bin/` directory read-only at `/opt/kilo/bin`; VS Code mounts only `packages/kilo-vscode/bin` read-only, or in `--execute` mode mounts the sealed packaged inputs directory read-only at `/inputs` while evidence stays at `/artifacts`. Each client mounts its artifacts directory read-write, and JetBrains also uses the named state volume.

Example headless full run:

```bash
env -u DISPLAY bun run e2e:vscode -- --artifacts /tmp/kilo-vscode-matrix < /dev/null
```

## Discover scenarios and select

The shared catalog has 106 Bash cases and an 11-case shell selection (`SHELL`, `BIN-04-`, `CFG-16-`, `RL-01-`). CLI/TUI supports it for bash, zsh, sh, dash and ksh; JetBrains supports `--zsh`. `--list` never needs Docker or a build:

```bash
bun run e2e:cli -- --list
bun run e2e:cli -- --list --zsh
bun run e2e:cli -- --list --sh
bun run e2e:cli -- --list --dash
bun run e2e:cli -- --list --ksh
bun run e2e:vscode -- --list
bun run e2e:jetbrains -- --list
bun run e2e:jetbrains -- --list --zsh
```

- **Selectors:** exact scenario ID (`BIN-01-neutral`), group name (`CFG`, `BIN`, `TOOL`, `SHELL`, `KEYS`, `MCP`, `CUSTOM`, `CUSTOMER`, `RELOAD`), or an ID prefix ending in `-` (`CFG-16-`). CLI/TUI and VS Code split comma-separated values as well as space-separated tokens; JetBrains requires separate space-separated tokens (`CFG,BIN` is rejected with exit `2`). Use `--` before selectors when mixing with options.
- **`--list` output:** CLI/TUI and JetBrains print matching scenario IDs; VS Code prints `id`, `group`, and `title` rows.
- **Unknown selectors or empty selector tokens** fail with exit `2` before any Docker or build work; with no selectors the default catalog runs.
- **`--zsh`** is supported by CLI/TUI and JetBrains; CLI/TUI also accepts **`--sh`**, **`--dash`** and **`--ksh`**. With no selectors each selects the 11-case shell group for that interpreter; pass explicit selectors after `--` to override.
- VS Code also accepts `--only <selectors>` or `KILO_MANAGED_POLICY_E2E_ONLY`.

## Flags and environment

| Flag | Clients | Purpose |
|---|---|---|
| `--list` | all | Print matching catalog entries and exit without Docker or a build |
| `--no-build` | all | Reuse existing build outputs; fail with exit `2` when missing (path and any client-provided rebuild remedy) |
| `--artifacts <dir>` | all | Output root or directory (override default; per-client layout below) |
| `--platform <target>` | all | Override Docker/build target: CLI/TUI accepts `linux/arm64`, `linux/amd64`, `linux-arm64`, `linux-x64`, `amd64`, `arm64`, `x64`; VS Code accepts `linux/arm64`, `linux/amd64`, `linux/x64`, `amd64`, `arm64`, `x64`; JetBrains accepts only `linux/arm64` or `linux/amd64` |
| `--zsh` | CLI/TUI, JetBrains | Run the zsh selection |
| `--sh`, `--dash`, `--ksh` | CLI/TUI | Run the shell selection with that interpreter |
| `--only <selectors>` | VS Code | Comma-separated selectors (may be repeated) |
| `--package <dir>` | VS Code | Build and write sealed verified inputs plus `manifest.json` into a new/empty directory without running scenarios |
| `--execute <dir>` | VS Code | Run only from sealed inputs with inputs mounted read-only at `/inputs`; no build, driver bundling, or image build; inputs directory must be separate from the artifact directory (explicit `--artifacts` or default) |
| `--session <id>` | VS Code | Run a registered session interaction instead of catalog selectors (`workbench-input`); works with the normal path or `--execute`, writes `session-events.jsonl` |
| `--native` | VS Code | Legacy host-display runner instead of Docker |
| `--accept-consent` | JetBrains | Run the allowlisted first-run consent bootstrap |
| `--vnc-port <port>` | JetBrains | Loopback noVNC host port (default `6080`, valid `1`–`65535`) |
| `--timeout <seconds>` | JetBrains | VNC fallback hold for consent-required runs (default `30`) |
| `--license-file <path>` | JetBrains | Read-only licence acknowledgement input mounted at `/input/license.key` (never logged or copied) |
| `--kilo-zip <path>` | JetBrains | Explicit JetBrains plugin ZIP |
| `--core-archive <path>` | JetBrains | Explicit Linux Core archive |
| `--build` | JetBrains | Force-rebuild Docker image and plugin ZIP, and reinstall, before running; required after JetBrains code changes |
| `-h`, `--help` | all | Print usage and flags (VS Code and JetBrains also list environment variables; CLI/TUI and VS Code also include exit codes; JetBrains help omits exit codes) |

JetBrains also exposes the `install`, `consent`, `desktop`, `matrix`, `evidence`, `shell`, and `build` subcommands; the root command defaults to `matrix`. Environment aliases:

- VS Code: `KILO_MANAGED_POLICY_E2E_ONLY`, `KILO_MANAGED_POLICY_E2E_OUTPUT`, `KILO_MANAGED_POLICY_E2E_SKIP_BUILD=1` (same as `--no-build`), `KILO_MANAGED_POLICY_E2E_ALLOW_BLOCKED=1`.
- JetBrains: `KILO_LAB_IMAGE`, `KILO_LAB_STATE_VOLUME`, `KILO_LAB_ARTIFACTS_DIR`, `KILO_LAB_PLATFORM`, `KILO_LAB_VNC_FALLBACK_TIMEOUT`, `KILO_LAB_LICENSE_FILE`.
- VS Code failure drills: for the Docker path, `KILO_E2E_CDP_PORT` and `KILO_E2E_CDP_TIMEOUT_MS` are read only by the in-container driver and are not forwarded from the host environment by the host wrapper, so exporting them before `bun run e2e:vscode` has no effect; set them directly in the container (or exercise the driver directly). With `--native`, the host process reads both variables from the host environment. Normal runs do not need them.

`--no-build` and rebuild semantics differ per client:

- CLI/TUI reuses `packages/opencode/dist/@kilocode/cli-<target>/bin/kilo` and still bundles the container driver.
- VS Code reuses the staged Linux CLI and the VSIX in the selected `--artifacts` directory while refreshing `<artifacts>/driver`; use the same artifacts directory as the previous run. `--package <dir>` always builds fresh sealed inputs (VSIX, CLI, driver tree, `manifest.json` with independent VSIX/embedded-CLI/driver/image digests) and populates the destination through staging so failures remain retryable; `--execute <dir>` never builds or bundles and rejects wrong ELF, non-executable CLI, embedded digest mismatches, missing drivers, overlapping input/artifact directories, or missing/mismatched image digests with exit `2` before Docker/container launch, then launches the container by the inspected image ID with `bun --no-env-file` from `/`.
- JetBrains: with an existing state volume `/state/evidence.json`, `matrix`, `consent`, and `desktop` skip the plugin build and install entirely unless `--build` or an explicit `--kilo-zip`/`--core-archive` is passed, and a matching `kilo-policy-lab:local` image is reused; dropping `--no-build` therefore does not make a rerun test current code, and a missing plugin ZIP is neither checked nor used in that state. `--no-build` still inspects the Docker image on every run and exits `2` when it is missing or platform-mismatched; the missing plugin ZIP check (exit `2`) applies only when an install is actually needed. The image bakes `entrypoint.sh`, `consent.ts`, `vnc.ts`, `lab.ts`, `HeadfulLab.kt`, and `plugin.xml` into `/lab`, so changes to those lab sources require `--build`; a fresh `--kilo-zip`/`--core-archive` or resetting the state volume only reinstalls plugin/Core artifacts and leaves the old image in place. `/work`-mounted driver files (`matrix.ts`, `report.ts`) and the host wrapper run directly from the worktree. Pass `--build` after changing JetBrains plugin, lab, or Dockerfile sources before recording results for the new `HEAD`.

## Artifacts and reports

All clients write a normalized `report.json` (`ManagedPolicyReport` v1) with client identity, commit, platform, provenance versions and SHA-256 digests, selector, counts, per-case status/detail/screenshots, artifact paths, and cleanup outcome.

| Client | Location | Key files |
|---|---|---|
| CLI/TUI | `<artifacts>/policy-<id>/` (default under `packages/opencode/.artifacts/`) | `report.json` plus legacy `run`/`counts`/`cases`; `screenshots/*.png`; `logs/*.txt`; `driver/*.js` |
| VS Code | `--artifacts <dir>` or temp `kilo-managed-policy-e2e` | `report.json` (`client: "vscode"`); legacy-compatible `results.json`; normal path only: `kilo-code-managed-policy.vsix`, `driver/`; `<case>.png`, `<case>.log`, `<case>-vscode-logs/`; `chat-matrix.log`, `chat-<session>-setup-failed.png`; `--session` runs: `session-events.jsonl`. `--package` outputs `manifest.json`, VSIX, `kilo`, `driver/` |
| JetBrains | `<artifacts>/policy-<id>/` (default under `packages/kilo-jetbrains/.artifacts/`) | `report.json` (`client: "jetbrains"`) with legacy fields; `img/<name>.png`; `logs/<session>.log`; `first-run.png`; `ide-timeout.png` |

JetBrains consent state lives in the Docker state volume (`kilo-policy-lab-state` by default): `/state/consent.json` and `/state/consent/*.png`. Blocked matrix consent runs also copy the latest screenshot to `.artifacts/first-run.png`.

## Exit codes

| Code | Meaning |
|---|---|
| `0` | Selected cases passed or were not applicable and cleanup is clean. VS Code also exits `0` for blocked cases when `KILO_MANAGED_POLICY_E2E_ALLOW_BLOCKED=1` |
| `1` | Any selected case failed, unavailable, blocked, or `not_run`; VS Code/JetBrains non-interrupted cleanup failures; VS Code and JetBrains also use `1` when Docker is unavailable (JetBrains also image/build failures). CLI/TUI interrupted cleanup failures keep exit `130` with `cleanup.status = "failed"` |
| `2` | Usage or setup error: bad flag, selector, or platform; missing `--no-build` output, plugin ZIP, Core archive, or licence file; CLI/TUI Docker unavailable, build, bundle, or missing `--no-build` binary; VS Code build/download/VSIX/CLI verification, launch, CDP, display, or port setup failure |
| `3` | JetBrains only: consent required or an unsupported/unclear first-run dialog was detected |
| `130` | Interrupted by SIGINT/SIGTERM; cleanup runs and incomplete cases are recorded as `not_run` where a report can be written |

All selected cases still run and are recorded when some fail; the process exits `1` afterward. Read `report.json` -> `cases[].status`, `cases[].detail`/`error`, then the listed screenshots/logs before assuming a setup failure.

## JetBrains consent and VNC workflow

The JetBrains lab is **fail-closed** by default. On a fresh or stale state volume, `matrix` without `--accept-consent` stops at the first-run dialog with exit code `3`, saves a screenshot, prints the noVNC URL and instructions, and keeps VNC (with the IDE dialog when present) up for the fallback timeout (`--timeout`, default `30` seconds; env `KILO_LAB_VNC_FALLBACK_TIMEOUT`).

- **Explicit consent flag:** `--accept-consent` (or `consent --auto` / `consent --accept-consent` / `matrix --accept-consent`) runs the allowlisted consent bootstrap. It is declarative seeding, not interactive clicking or selecting: the allowlist is limited to declared decisions for accepting the User Agreement, setting Data Sharing to Don't Send, skipping Import Settings/Welcome/New UI onboarding, and free/Community mode. Any first-run window still visible after seeding, including an allowlisted title such as `Free Mode`, `Community`, `User Agreement`, or `Data Sharing`, remains fail-closed and exits `3`.
- **Never trial or sign-in:** the lab never starts a trial, never signs in, and never accepts an unknown or licence-activation dialog. Any unsupported/unclear first-run window (including `License Activation`, `Activate License`, trial prompts, and sign-in screens) is captured as evidence, keeps VNC available for the timeout, and exits `3`.
- **Consent marker:** acceptance is recorded in `/state/consent.json` with the IDEA version/build/SHA, allowlisted decisions, timestamp, and evidence screenshots. It is reused only while the live IDEA identity matches and the seed state is valid; a build/SHA/version change or malformed marker invalidates it and requires explicit acceptance again. Matrix sessions receive the propagated consent state.
- **VNC URL:** loopback noVNC is published at `http://127.0.0.1:<port>/vnc.html?autoconnect=true&resize=off` (default `http://127.0.0.1:6080/vnc.html?autoconnect=true&resize=off`). Change the host port with `--vnc-port <port>` (for example `--vnc-port 6081`) or `KILO_LAB_VNC_PORT` for compose. VNC is loopback-only; Xvnc stays loopback-only inside the container.
- **Manual fallback:** `bun run e2e:jetbrains -- desktop --vnc-port 6080` starts the persistent IDE for inspection or manual completion. Open the noVNC URL, choose Don't Send for Data Sharing and free/Community mode if offered, and never start a trial or sign in. `desktop` does not write `/state/consent.json`; rerun `consent --auto` or `matrix --accept-consent` afterward to record the allowlisted marker before plain matrix runs.
- **Licence file:** `--license-file <path>` / `KILO_LAB_LICENSE_FILE` is mounted read-only at `/input/license.key` as an acknowledgement-only input. Its path and contents are never logged, copied, or recorded, and it does not activate a licence or bypass exit `3`.
- **Reset:** `docker volume rm kilo-policy-lab-state` (or your `KILO_LAB_STATE_VOLUME`) clears consent, installed plugin/lab JARs, and the Core cache; rerun with `--accept-consent` (or `install` then `consent --auto`/`desktop`).

## Targeted versus full matrix

1. Run `--list` to confirm the client and catalog.
2. Iterate on a targeted exact ID or group; use `--no-build` once the staged CLI/VSIX/plugin ZIP/image exists. For JetBrains, pass `--build` after code changes because an existing state volume skips the plugin build and install even without `--no-build`.
3. Run the full catalog before a review handoff or when validating shared runner/report changes. The full matrices are long-running; Linux x64-style validation can use `--platform linux/amd64` (emulated on arm64).
4. Do not run multiple heavy client labs concurrently on the same host; resource contention can cause timing failures (for example reload or UI timing cases). If a timing-sensitive case fails in the full run, retry it in isolation before diagnosing a product failure.
5. Record the validated revision, platform, command, report path, counts, and cleanup status.

On the 106-case Bash matrix, a baseline recorded on 2026-12-24 with Core 7.11.3 has 99 passed, 1 failed (`BIN-24-org-manual-approval`, the known JetBrains manual-approval presentation gap), 4 unavailable tools, and 2 not-applicable inert keys, and exits `1`; the 11-case zsh group passes. Re-baseline after JetBrains CLI pin changes; see `packages/kilo-jetbrains/script/managed-policy/docker/README.md` for the recorded baseline.

## Cleanup and troubleshooting

- **Artifacts first:** start from `report.json` (`cases[].status`, `detail`, `error`, `cleanup`), then the printed artifact directory, per-case screenshots/logs, and the client README: `packages/opencode/script/kilocode/managed-policy/README.md`, `packages/kilo-vscode/tests/managed-policy-e2e/README.md`, and `packages/kilo-jetbrains/script/managed-policy/docker/README.md`.
- **Cleanup:** containers run with `--rm --init`; cleanup runs on success, failure, and SIGINT/SIGTERM. Host-side setup errors (Docker unavailable, build/bundle failure, missing `--no-build` output, image build failure) exit before any report is written. In-container CLI/TUI session setup failures record that session's cases as `failed` (`Session setup failed`) and continue with later sessions, and CLI/TUI no-report/interrupted fallback records selected cases as `not_run`. JetBrains matrix setup failures that write a report leave unrun cases `not_run`. VS Code records unrun cases as `failed` with setup attribution (`Did not run because setup failed`) only for failures after provenance verification; earlier setup failures exit `2` without a report, except Docker unavailable which exits `1`. Interrupted runs record incomplete cases as `not_run` where a report can be written, abort active work, stop editor/Xvfb/Openbox/IDE/Xvnc/websockify/tmux processes, and force-remove the named container if needed. Ordinary non-interrupted failures rely on `--rm` teardown, not the interruption force-remove path. After any interrupted run, check `docker ps -a` and host processes for leftovers; container names start with `kilo-tui-policy-`, `kilo-vscode-policy-`, and `kilo-policy-lab-`.
- **JetBrains lock:** `.artifacts/policy-headful.lock` is created only by the `matrix` driver and removed when that driver exits, before the wrapper's exit-`3` VNC fallback hold; `desktop` and `consent` never create it. Absence of the lock therefore does not prove no headful lab is active. Do not start a second concurrent matrix; before removing a stale lock or starting another run, check for active `kilo-policy-lab-*` containers, IDE/Xvnc/websockify processes, and the configured VNC port.
- **Rootful versus rootless ownership:** rootful Docker runs CLI/TUI and VS Code containers with `--user <uid>:<gid>` using the host user's IDs, so their artifacts are host-owned; VS Code asserts host ownership of report/results/screenshots/logs afterward. The JetBrains wrapper uses fixed image user `ideuser` (`1000:1000`) because `resolveConfig` does not read host IDs, so on a rootful daemon its artifacts are owned by `1000:1000` unless the host user is uid 1000. Rootless/userns daemons omit `--user`; remove stale mismatched-owner artifacts before rerunning if ownership fails.
- **Caches:** CLI/TUI image `kilo-tui-policy-lab:<digest>` (keyed by the `docker/` build context), VS Code image `kilo-vscode-policy-lab:1.151.1`, JetBrains image `kilo-policy-lab:local` and state volume `kilo-policy-lab-state`, plugin ZIPs under `packages/kilo-jetbrains/build/distributions/`. Remove with `docker rmi <image>` or `docker volume rm <volume>` to force fresh builds/downloads; remove the VS Code cached image after changing the runner Dockerfile.
- **Common failures:**
  - Invalid/empty selector, unknown flag, or unsupported platform: exit `2` before Docker; rerun with `--help`.
  - Docker unavailable: CLI/TUI exits `2`, VS Code/JetBrains exit `1` with an actionable Docker message; start Docker and retry.
  - Missing `--no-build` outputs (CLI/TUI binary, VS Code VSIX/staged CLI, JetBrains image/plugin ZIP) or missing explicit JetBrains plugin ZIP/Core archive: setup exit `2` naming the artifact path (VS Code and JetBrains `--no-build` errors also include rebuild/remedy guidance; explicit JetBrains archive errors and CLI/TUI errors name the path only).
  - VS Code checks the staged CLI format/target architecture and exits `2` on corrupt/cross-arch binaries (format/target messages may omit the binary path); CLI/TUI only checks that the `--no-build` binary exists, so a corrupt or cross-arch binary reaches the container. If it cannot execute (for example `kilo --version` aborts before the driver writes a report), the host fallback records selected cases as `not_run` with exit `1`; if it executes but scenarios fail, cases are `failed` with exit `1`.
  - VS Code launch failure, CDP timeout, CDP port conflict, stale Xvfb display lock: exit `2` with log path/output tail; failure report and logs are retained and processes stopped.
  - VS Code `--execute` packaged-input failures (bad manifest/version/pin/path/symlink, wrong ELF, VSIX/embedded CLI/driver/image digest mismatch, missing driver, overlap with artifact dir, missing image): exit `2` before container launch; repackage inputs with `--package` instead of rebuilding in execute mode. Unknown `--session` IDs or selector combinations also exit `2`; failed session cases retain `session-events.jsonl` and screenshots/logs.
  - JetBrains exit `3`: consent marker is missing/stale or a first-run dialog blocked start. Exit-3 paths that start the lab (`matrix` and explicit `consent --auto`/`--accept-consent`) capture `first-run.png` (the direct `matrix.ts` consent gate captures `consent-required.png`; `ide-timeout.png` is the exit-`1` post-consent project-open timeout path). For those paths, the printed noVNC URL stays available during the `--timeout` fallback window; bare `consent` without `--auto`/`--accept-consent` exits `3` immediately before starting the IDE/VNC, so it captures no screenshot and has no fallback hold. For missing/stale consent, rerun with explicit `--accept-consent`. Unsupported, licence, trial, or sign-in dialogs remain fail-closed during the allowlisted bootstrap; `--accept-consent` will not bypass them, so do not start a trial or sign in and escalate the captured evidence.
  - Cleanup failure: VS Code/JetBrains report non-interrupted cleanup failures as exit `1` with `cleanup.status = "failed"` in `report.json`; CLI/TUI can only surface cleanup failure during interrupted teardown and exits `130` with `cleanup.status = "failed"`.
