---
name: client-e2e
description: Use when running, selecting, or troubleshooting the headless managed-policy E2E labs for the CLI/TUI, VS Code, or JetBrains clients — client decision table, prerequisites, selectors and `--list`, `--no-build`, artifacts/reports, exit codes, VNC URL, explicit JetBrains consent workflow, cleanup, and troubleshooting.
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
- No host display, VNC client, or production credentials are required. Containers receive read-only inputs and writable artifact mounts: JetBrains mounts the repository read-only at `/work` (with artifacts and the named `/state` volume writable); CLI/TUI mounts only the built CLI `bin/` directory read-only at `/opt/kilo/bin`; VS Code mounts only `packages/kilo-vscode/bin` read-only. Each client mounts its artifacts directory read-write, and JetBrains also uses the named state volume.

Example headless full run:

```bash
env -u DISPLAY bun run e2e:vscode -- --artifacts /tmp/kilo-vscode-matrix < /dev/null
```

## Discover scenarios and select

The shared catalog has 106 Bash cases and an 11-case zsh selection (`SHELL`, `BIN-04-`, `CFG-16-`, `RL-01-`). `--list` never needs Docker or a build:

```bash
bun run e2e:cli -- --list
bun run e2e:cli -- --list --zsh
bun run e2e:vscode -- --list
bun run e2e:jetbrains -- --list
bun run e2e:jetbrains -- --list --zsh
```

- **Selectors:** exact scenario ID (`BIN-01-neutral`), group name (`CFG`, `BIN`, `TOOL`, `SHELL`, `KEYS`, `MCP`, `CUSTOM`, `CUSTOMER`, `RELOAD`), or an ID prefix ending in `-` (`CFG-16-`). CLI/TUI and VS Code split comma-separated values as well as space-separated tokens; JetBrains requires separate space-separated tokens (`CFG,BIN` is rejected with exit `2`). Use `--` before selectors when mixing with options.
- **`--list` output:** CLI/TUI and JetBrains print matching scenario IDs; VS Code prints `id`, `group`, and `title` rows.
- **Unknown selectors or empty selector tokens** fail with exit `2` before any Docker or build work; with no selectors the default catalog runs.
- **`--zsh`** is supported by CLI/TUI and JetBrains. With no selectors it selects the 11-case zsh group; pass explicit selectors after `--` to override.
- VS Code also accepts `--only <selectors>` or `KILO_MANAGED_POLICY_E2E_ONLY`.

## Flags and environment

| Flag | Clients | Purpose |
|---|---|---|
| `--list` | all | Print matching catalog entries and exit without Docker or a build |
| `--no-build` | all | Reuse existing build outputs; fail with exit `2` and path/remedy when missing |
| `--artifacts <dir>` | all | Output root or directory (override default; per-client layout below) |
| `--platform <linux/arm64\|linux/amd64>` | all | Override the Docker/build target (CLI also accepts `linux-arm64`, `linux-x64`, `arm64`, `x64`) |
| `--zsh` | CLI/TUI, JetBrains | Run the zsh selection |
| `--only <selectors>` | VS Code | Comma-separated selectors (may be repeated) |
| `--native` | VS Code | Legacy host-display runner instead of Docker |
| `--accept-consent` | JetBrains | Run the allowlisted first-run consent bootstrap |
| `--vnc-port <port>` | JetBrains | Loopback noVNC host port (default `6080`, valid `1`–`65535`) |
| `--timeout <seconds>` | JetBrains | VNC fallback hold for consent-required runs (default `30`) |
| `--license-file <path>` | JetBrains | Read-only licence acknowledgement input mounted at `/input/license.key` (never logged or copied) |
| `--kilo-zip <path>` | JetBrains | Explicit JetBrains plugin ZIP |
| `--core-archive <path>` | JetBrains | Explicit Linux Core archive |
| `--build` | JetBrains | Force-rebuild Docker image and plugin ZIP, and reinstall, before running; required after JetBrains code changes |
| `-h`, `--help` | all | Print usage, flags, environment, and exit codes |

JetBrains also exposes the `install`, `consent`, `desktop`, `matrix`, `evidence`, `shell`, and `build` subcommands; the root command defaults to `matrix`. Environment aliases:

- VS Code: `KILO_MANAGED_POLICY_E2E_ONLY`, `KILO_MANAGED_POLICY_E2E_OUTPUT`, `KILO_MANAGED_POLICY_E2E_SKIP_BUILD=1` (same as `--no-build`), `KILO_MANAGED_POLICY_E2E_ALLOW_BLOCKED=1`.
- JetBrains: `KILO_LAB_IMAGE`, `KILO_LAB_STATE_VOLUME`, `KILO_LAB_ARTIFACTS_DIR`, `KILO_LAB_PLATFORM`, `KILO_LAB_VNC_FALLBACK_TIMEOUT`, `KILO_LAB_LICENSE_FILE`.
- VS Code failure drills: `KILO_E2E_CDP_PORT` and `KILO_E2E_CDP_TIMEOUT_MS` are read only by the in-container driver; the host wrapper does not forward them from the host environment, so exporting them before `bun run e2e:vscode` has no effect. They apply only when set directly in the container (or when exercising the driver directly). Normal runs do not need them.

`--no-build` and rebuild semantics differ per client:

- CLI/TUI reuses `packages/opencode/dist/@kilocode/cli-<target>/bin/kilo` and still bundles the container driver.
- VS Code reuses the staged Linux CLI and the VSIX in the selected `--artifacts` directory while refreshing `<artifacts>/driver`; use the same artifacts directory as the previous run.
- JetBrains reuses the cached Docker image and the latest plugin ZIP under `packages/kilo-jetbrains/build/distributions/` (or `--kilo-zip`), and fails with guidance if either is missing. Without `--build`, an existing state volume with `/state/evidence.json` makes `matrix`, `consent`, and `desktop` skip the plugin build and install, and a matching `kilo-policy-lab:local` image is reused; dropping `--no-build` therefore does not make a rerun test current code. After changing JetBrains plugin, lab, or Dockerfile sources, pass `--build` (or trigger a reinstall with a freshly built `--kilo-zip`/`--core-archive`, or reset the state volume for a fresh install; rebuild the image with `--build` when the Dockerfile changed) before recording results for the new `HEAD`.

## Artifacts and reports

All clients write a normalized `report.json` (`ManagedPolicyReport` v1) with client identity, commit, platform, provenance versions and SHA-256 digests, selector, counts, per-case status/detail/screenshots, artifact paths, and cleanup outcome.

| Client | Location | Key files |
|---|---|---|
| CLI/TUI | `<artifacts>/policy-<id>/` (default under `packages/opencode/.artifacts/`) | `report.json` plus legacy `run`/`counts`/`cases`; `screenshots/*.png`; `logs/*.txt`; `driver/*.js` |
| VS Code | `--artifacts <dir>` or temp `kilo-managed-policy-e2e` | `report.json` (`client: "vscode"`); legacy-compatible `results.json`; `kilo-code-managed-policy.vsix`; `driver/`; `<case>.png`, `<case>.log`, `<case>-vscode-logs/`; `chat-matrix.log`, `chat-<session>-setup-failed.png` |
| JetBrains | `<artifacts>/policy-<id>/` (default under `packages/kilo-jetbrains/.artifacts/`) | `report.json` (`client: "jetbrains"`) with legacy fields; `img/<name>.png`; `logs/<session>.log`; `first-run.png`; `ide-timeout.png` |

JetBrains consent state lives in the Docker state volume (`kilo-policy-lab-state` by default): `/state/consent.json` and `/state/consent/*.png`. Blocked matrix consent runs also copy the latest screenshot to `.artifacts/first-run.png`.

## Exit codes

| Code | Meaning |
|---|---|
| `0` | Selected cases passed or were not applicable and cleanup is clean. VS Code also exits `0` for blocked cases when `KILO_MANAGED_POLICY_E2E_ALLOW_BLOCKED=1` |
| `1` | Any selected case failed, unavailable, blocked, or `not_run`, or cleanup failed; VS Code and JetBrains also use `1` when Docker is unavailable (JetBrains also image/build failures) |
| `2` | Usage or setup error: bad flag, selector, or platform; missing `--no-build` output, plugin ZIP, Core archive, or licence file; CLI/TUI Docker unavailable, build, bundle, or missing `--no-build` binary; VS Code build/download/VSIX/CLI verification, launch, CDP, display, or port setup failure |
| `3` | JetBrains only: consent required or an unsupported/unclear first-run dialog was detected |
| `130` | Interrupted by SIGINT/SIGTERM; cleanup runs and incomplete cases are recorded as `not_run` where a report can be written |

All selected cases still run and are recorded when some fail; the process exits `1` afterward. Read `report.json` -> `cases[].status`, `cases[].detail`/`error`, then the listed screenshots/logs before assuming a setup failure.

## JetBrains consent and VNC workflow

The JetBrains lab is **fail-closed** by default. On a fresh or stale state volume, `matrix` without `--accept-consent` stops at the first-run dialog with exit code `3`, saves a screenshot, prints the noVNC URL and instructions, and keeps VNC (with the IDE dialog when present) up for the fallback timeout (`--timeout`, default `30` seconds; env `KILO_LAB_VNC_FALLBACK_TIMEOUT`).

- **Explicit consent flag:** `--accept-consent` (or `consent --auto` / `consent --accept-consent` / `matrix --accept-consent`) runs the allowlisted consent bootstrap. The allowlist is limited to: accept the User Agreement, set Data Sharing to Don't Send, skip Import Settings/Welcome/New UI onboarding, and choose free/Community mode when offered.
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

On the 106-case Bash matrix, a baseline recorded with Core 7.10.0 has 97 passed, 3 failed (`BIN-24-org-manual-approval`, `BIN-25-local-ask-revalidation`, `RL-03-policy-revision-mid-prompt`), 4 unavailable tools, and 2 not-applicable inert keys, and exits `1`; the 11-case zsh group passes. The current JetBrains CLI pin is 7.11.3, so re-baseline after pin changes; see `packages/kilo-jetbrains/script/managed-policy/docker/README.md` for the recorded baseline.

## Cleanup and troubleshooting

- **Artifacts first:** start from `report.json` (`cases[].status`, `detail`, `error`, `cleanup`), then the printed artifact directory, per-case screenshots/logs, and the client README: `packages/opencode/script/kilocode/managed-policy/README.md`, `packages/kilo-vscode/tests/managed-policy-e2e/README.md`, and `packages/kilo-jetbrains/script/managed-policy/docker/README.md`.
- **Cleanup:** containers run with `--rm --init`; cleanup runs on success, failure, and SIGINT/SIGTERM. Interrupted runs record incomplete cases as `not_run` where a report can be written; CLI/TUI and JetBrains setup failures leave unrun cases `not_run`, while VS Code non-interrupted setup/launch failures record them as `failed` with setup attribution (`Did not run because setup failed`). Interrupted and setup-failed runs abort active work, stop editor/Xvfb/Openbox/IDE/Xvnc/websockify/tmux processes, and force-remove the named container if needed. After any interrupted run, check `docker ps -a` and host processes for leftovers; container names start with `kilo-tui-policy-`, `kilo-vscode-policy-`, and `kilo-policy-lab-`.
- **JetBrains lock:** `.artifacts/policy-headful.lock` is created only by the `matrix` driver and removed when that driver exits, before the wrapper's exit-`3` VNC fallback hold; `desktop` and `consent` never create it. Absence of the lock therefore does not prove no headful lab is active. Do not start a second concurrent matrix; before removing a stale lock or starting another run, check for active `kilo-policy-lab-*` containers, IDE/Xvnc/websockify processes, and the configured VNC port.
- **Rootful versus rootless ownership:** rootful Docker runs CLI/TUI and VS Code containers with `--user <uid>:<gid>` using the host user's IDs, so their artifacts are host-owned; VS Code asserts host ownership of report/results/screenshots/logs afterward. The JetBrains wrapper uses fixed image user `ideuser` (`1000:1000`) because `resolveConfig` does not read host IDs, so on a rootful daemon its artifacts are owned by `1000:1000` unless the host user is uid 1000. Rootless/userns daemons omit `--user`; remove stale mismatched-owner artifacts before rerunning if ownership fails.
- **Caches:** CLI/TUI image `kilo-tui-policy-lab:<digest>` (keyed by the `docker/` build context), VS Code image `kilo-vscode-policy-lab:1.151.1`, JetBrains image `kilo-policy-lab:local` and state volume `kilo-policy-lab-state`, plugin ZIPs under `packages/kilo-jetbrains/build/distributions/`. Remove with `docker rmi <image>` or `docker volume rm <volume>` to force fresh builds/downloads; remove the VS Code cached image after changing the runner Dockerfile.
- **Common failures:**
  - Invalid/empty selector, unknown flag, or unsupported platform: exit `2` before Docker; rerun with `--help`.
  - Docker unavailable: CLI/TUI exits `2`, VS Code/JetBrains exit `1` with an actionable Docker message; start Docker and retry.
  - Missing `--no-build` outputs (CLI/TUI binary, VS Code VSIX/staged CLI, JetBrains image/plugin ZIP) or missing explicit JetBrains plugin ZIP/Core archive: setup exit `2` naming the artifact path and rebuild/remedy.
  - VS Code checks the staged CLI format/target architecture and exits `2` on corrupt/cross-arch binaries (format/target messages may omit the binary path); CLI/TUI only checks that the `--no-build` binary exists, so a corrupt or cross-arch binary reaches the container and appears as failed cases (exit `1`).
  - VS Code launch failure, CDP timeout, CDP port conflict, stale Xvfb display lock: exit `2` with log path/output tail; failure report and logs are retained and processes stopped.
  - JetBrains exit `3`: consent marker is missing/stale or an unsupported/unclear first-run dialog blocked start. Inspect `first-run.png`/`ide-timeout.png` and logs. For missing/stale consent, rerun with explicit `--accept-consent` (the printed noVNC URL is available for the fallback window). Unsupported, licence, trial, or sign-in dialogs remain fail-closed during the allowlisted bootstrap; `--accept-consent` will not bypass them, so do not start a trial or sign in and escalate the captured evidence.
  - Cleanup failure: exit `1` with `cleanup.status = "failed"` in `report.json`.
