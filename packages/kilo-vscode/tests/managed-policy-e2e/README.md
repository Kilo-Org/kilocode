# VS Code managed-policy E2E runner

Headless Docker/Xvfb runner for the VS Code managed-policy E2E matrix. It shares the neutral catalog, selectors, fixture, and report contract from `@kilocode/kilo-e2e/managed-policy` and `@kilocode/kilo-e2e/docker`.

This runner is standalone. It runs locally and in CI-like Linux/macOS Docker environments with host `DISPLAY` unset and non-interactive stdin, and it is **not** wired into `.github/workflows` CI checks; do not add it to CI workflows. Load the `client-e2e` skill (`.kilo/skills/client-e2e/SKILL.md`) for the cross-client command, selector, artifact, and exit-code reference.

## Commands

Run from the repository root:

```bash
bun run e2e:vscode -- --list
bun run e2e:vscode -- BIN-01-neutral CFG-01-byok
bun run e2e:vscode -- CFG- --no-build
bun run e2e:vscode -- --artifacts .artifacts/vscode --platform linux/arm64

# Full VS Code catalog, unattended headless Docker run
env -u DISPLAY bun run e2e:vscode -- --artifacts /tmp/kilo-vscode-matrix < /dev/null

# Linux x64 target from an arm64 host (Docker amd64 emulation)
env -u DISPLAY bun run e2e:vscode -- --platform linux/amd64 --artifacts /tmp/kilo-vscode-matrix-x64 < /dev/null

# Package verified inputs once, then execute the same inputs in clean artifact dirs
bun run e2e:vscode -- --package /tmp/kilo-vscode-inputs
bun run e2e:vscode -- --execute /tmp/kilo-vscode-inputs --session workbench-input --artifacts /tmp/kilo-vscode-session-1
bun run e2e:vscode -- --execute /tmp/kilo-vscode-inputs --session workbench-input --artifacts /tmp/kilo-vscode-session-2
```

The package alias remains valid:

```bash
bun run --cwd packages/kilo-vscode test:managed-policy-e2e -- --list
```

The legacy native host runner (uses `DISPLAY`, `@vscode/test-electron`, and the host CLI) stays behind an explicit flag:

```bash
bun run e2e:vscode -- --native BIN-01-neutral
```

Selectors match exact scenario IDs, groups, or ID prefixes ending in `-`. Unknown selectors, flags, or platforms fail with exit code `2` before Docker starts. The runner uses the shared 106-case Bash catalog (the 11-case zsh group is used by CLI/TUI and JetBrains).

## Flags and environment

| Flag | Environment | Purpose |
|---|---|---|
| `<selectors...>` / `--only <selectors>` | `KILO_MANAGED_POLICY_E2E_ONLY` | Comma-separated or positional selector tokens |
| `--list` |  | Print matching `id`, `group`, `title` rows and exit |
| `--no-build` | `KILO_MANAGED_POLICY_E2E_SKIP_BUILD=1` | Reuse the staged Linux CLI and VSIX build outputs; fail with exit `2` if either is missing (driver bundle is still refreshed) |
| `--artifacts <dir>` | `KILO_MANAGED_POLICY_E2E_OUTPUT` | Artifact/report directory (default: temp `kilo-managed-policy-e2e`) |
| `--platform <platform>` |  | Override Docker/build target: `linux/arm64` or `linux/amd64` (also accepts `arm64`, `amd64`, `x64`, `linux/x64`) |
| `--package <dir>` |  | Build and write sealed verified inputs plus `manifest.json` into a new/empty directory; does not run scenarios |
| `--execute <dir>` |  | Run only from a sealed inputs directory; no CLI/VSIX build, driver bundling, or image build; inputs directory must be separate from the artifact directory (explicit `--artifacts` or default) |
| `--session <id>` |  | Run a registered session interaction instead of catalog selectors (`workbench-input`) |
| `--native` |  | Run the legacy host path instead of Docker |
| `-h`, `--help` |  | Print usage, flags, environment, and exit codes |
|  | `KILO_MANAGED_POLICY_E2E_ALLOW_BLOCKED=1` | Treat blocked cases as non-fatal |

Command-line selectors take precedence over `KILO_MANAGED_POLICY_E2E_ONLY`; `--artifacts` takes precedence over `KILO_MANAGED_POLICY_E2E_OUTPUT`. `--package` cannot be combined with `--execute`, `--session`, `--native`, `--list`, `--no-build`, or selectors. `--execute` and `--session` cannot be combined with `--native` or `--list`; `--session` cannot be combined with selectors, and only a session ID registered by the runner is accepted.

## How it works

1. The host wrapper resolves selectors and the Linux target from the host architecture or `--platform`.
2. Unless `--no-build` is given, it builds the Linux CLI with `bun run script/build.ts --target=linux-<arch>` (`KILO_SKIP_BUNDLED_BWRAP=1`), stages it with `bun script/local-bin.ts --target=linux-<arch>`, packages the extension with `bun run package`, and packages the VSIX with `vsce package --target linux-<arch>`. With `--no-build`, missing VSIX or staged CLI outputs fail fast instead of rebuilding.
3. It checks the staged CLI is a Linux ELF for the target architecture and verifies the VSIX embeds that exact CLI (`extension/bin/kilo`), recording SHA-256 digests for the CLI and VSIX. Missing, unreadable, corrupt, cross-architecture, or mismatched artifacts fail with the artifact path and rebuild guidance.
4. It bundles the container driver, seed, and stdio MCP fixture into `<artifacts>/driver` with `Bun.build` on every normal run, including `--no-build`, so driver code changes take effect.
5. `@kilocode/kilo-e2e/docker` builds or reuses the cached image (pinned VS Code 1.151.1 archive verified against pinned arm64/x64 SHA-256 values, Xvfb, Openbox, fonts, Electron runtime libraries, Bun), inspects its content digest, and starts the container by the inspected immutable image ID (`sha256:<digest>`) with `--network none`, `--cap-drop=ALL`, `--security-opt no-new-privileges`, the artifacts directory writable, and the staged CLI directory mounted read-only. The wrapper passes the VSIX, embedded CLI, driver-tree, and host-verified image digests independently to the driver and verifies them afterward in `report.json`.
6. The container driver verifies the pinned VS Code version, commit, and archive digest; the mounted VSIX, CLI, driver-tree digests; the installed extension's embedded CLI digest; and required driver bundle files before starting Xvfb (`1440x900`) or VS Code; it also validates the expected image digest format and reports it in provenance (the host verifies image identity/platform before launch and binds the container to the inspected image ID). Bun runs with `--no-env-file` from the clean `/` working directory so reused artifact directories cannot inject `.env` variables. It installs the VSIX into isolated extensions/user-data/install directories, launches VS Code with the existing flags plus headless-safe flags (`--disable-gpu`, `--no-sandbox`, `--disable-dev-shm-usage`, loopback-only `--remote-debugging-address=127.0.0.1`), and drives the webview over loopback CDP.
7. The driver writes `report.json` and legacy-compatible `results.json` (including partial/failed cases when a session launch or setup step fails after provenance is verified), prints the resolved selector, versions, digests, artifact directory, and report paths, and stops VS Code, Xvfb, and Openbox before exiting.
8. Cleanup and container teardown run on every exit path, including launch/CDP failures and SIGINT/SIGTERM.

No repository directory is mounted into the container and no CDP port is published.

The artifact directory is created owner-only and is rejected if it is a symlink, not owned by the current user, or group/world-writable. The wrapper also verifies report, results, screenshot, and log artifacts are owned by the current host user after each run.

## Package/execute seam and session interactions

`--package <dir>` builds a fresh target CLI, packages the VSIX, bundles the driver, ensures the pinned Docker image, inspects the image digest, and writes a sealed inputs directory containing `kilo-code-managed-policy.vsix`, `kilo`, `driver/`, and `manifest.json`. The manifest (schema version 1) records the commit, target, pinned VS Code identity, image ref/platform, input paths, embedded CLI entry, and independent `vsix`, `embeddedCli`, `driver` (deterministic recursive tree hash), and `image` digests. The output directory is validated before the build (or build steps return exit `130` and remove staging on SIGINT/SIGTERM), must be new or empty, owned by the current user, not a symlink, and not group/world-writable, and is populated through a sibling staging directory so failed packaging leaves the destination empty and retryable.

`--execute <dir>` treats that directory as immutable inputs. Before Docker or container launch it validates the manifest schema and pins, rejects symlinked/path-escaping inputs, checks the CLI execute permission and ELF target architecture, verifies the VSIX file digest, the VSIX embedded CLI digest against the manifest, the mounted CLI digest, the required driver files, and the packed driver-tree digest. It then requires the Docker image to exist with the manifest platform and matching content digest, and starts the container by that inspected immutable image ID; `--execute` never runs builds, bundles the driver, or builds an image. The explicit `--artifacts` directory or default artifact directory must be separate from the inputs directory (neither equal nor nested); inputs and writable artifacts are mounted at `/inputs` (read-only) and `/artifacts` (read-write), respectively, so evidence can never overwrite verified inputs. Reports reference the packaged VSIX path while keeping the normalized and legacy schemas compatible.

`--session <id>` runs a registered session interaction instead of the selector catalog. The initial `workbench-input` registration opens the Kilo webview with a real Playwright mouse click on the activity bar, focuses the prompt with a real click, types via real keyboard input and verifies the exact input value before pressing Enter, requires the rendered user message to match that prompt exactly, asserts the synthetic fixture response is visible, and captures a screenshot. It writes step events to `session-events.jsonl` in the writable artifact directory with schema version, session ID, unique sequence, monotonic millisecond offset, kind, step, action, status, and sanitized/redacted detail. The report records the session ID, case, and screenshot while retaining the legacy results format. Session mode works with both the normal wrapper path and `--execute`; unknown IDs and selector combinations fail with exit `2`.

## Cache, reuse, and repeated runs

- **Docker image and VS Code download:** the image tag is pinned to the VS Code version and target platform. A cached image whose platform matches the requested target is reused without rebuilding or redownloading VS Code. Remove it with `docker rmi kilo-vscode-policy-lab:1.151.1` after changing the runner Dockerfile or to force a fresh download.
- **`--no-build`:** reuses the VSIX in the selected artifact directory and the staged CLI at `packages/kilo-vscode/bin/kilo`, while still refreshing `<artifacts>/driver`. Use the same `--artifacts` directory as the previous run; a fresh artifact directory with `--no-build` fails with exit `2` and explains that the VSIX is missing. `--no-build` does not apply to `--package` (which always builds fresh inputs) or `--execute` (which never builds).
- **Package/execute reuse:** `--package <dir>` is self-contained and does not require the repository build state afterward; `--execute <dir>` validates the sealed inputs and bound image digest on every run and rejects any drift before Docker starts a container. Executing the same inputs in separate fresh `--artifacts` directories produces independent reports and evidence with matching digests.
- **Repeated runs:** rerunning in the same artifact directory removes the previous `report.json` and `results.json`, overwrites selected-case screenshots/logs, and replaces copied `<case>-vscode-logs/` directories. Unselected artifacts from earlier runs may remain, so use a fresh artifact directory for clean evidence.
- **Profiles and locks:** every scenario uses a fresh temporary home, workspace, user-data, and extensions directory inside the container, and every run uses a fresh `/tmp` container filesystem, so stale VS Code profiles or locks do not carry between runs or cases. A pre-existing Xvfb display lock/socket fails fast with the lock path instead of a generic startup timeout.
- **Offline plugin dependency handling:** the VS Code suite seeds the project `.kilo` directory's `node_modules` lock metadata so local-plugin dependency checks do not attempt an online `@kilocode/plugin` install inside the `--network none` container. The shared fixture and scenarios are unchanged.

## Failure diagnostics and troubleshooting

| Failure mode | Exit | Diagnostic and retained evidence |
|---|---|---|
| Invalid/empty selector, unknown flag/platform | `2` | Usage error printed before Docker; run with `--help` for usage |
| Docker unavailable | `1` | `Docker is not available: ... Install or start Docker and retry.`; nothing built or started |
| Missing VSIX or staged CLI with `--no-build` | `2` | Names the missing artifact path and says to rerun without `--no-build`; any existing artifacts remain in the directory |
| Invalid/corrupt VSIX, missing embedded CLI, digest mismatch, cross-arch/wrong-format CLI | `2` | Names the VSIX/binary path and mismatch detail; rebuild guidance printed; host artifacts retained |
| Invalid packaged inputs, wrong ELF, embedded CLI/driver/VSIX digest mismatch, missing driver | `2` | Rejected during host validation before Docker/container launch; names the input path and mismatch/missing detail; `--execute` artifacts directory remains usable |
| Package output or input/artifact directory overlap | `2` | Non-empty/symlinked/unsafe package directories, overlapping `--execute` inputs/artifacts, or unexpected `--platform` conflicts fail before launch |
| Missing or digest-mismatched Docker image on `--execute` | `2` | Names the image/digest mismatch; `--execute` never builds an image, so repackage or restore the bound image |
| Unknown `--session` ID or selector conflict | `2` | Usage error before Docker; `--help` lists registered session IDs |
| Session interaction failure | `1` or `2` | Failed session case/log/screenshot and `session-events.jsonl` retained; setup failures still exit `2` with provenance report when available |
| VS Code download or image build failure | `2` | Build failure output plus the pinned VS Code version/commit, network/proxy hint, and `docker rmi` cache hint; no container starts |
| VS Code launch failure | `2` | Driver reports editor exit status, log path, and captured stdout/stderr tail; `report.json`/`results.json` mark unrun selected cases failed; logs retained; editor/Xvfb/Openbox stopped |
| CDP timeout (editor running but unreachable) | `2` | Names timeout/port/URL, log path, output tail, and last connection error; failure report/logs retained; processes stopped |
| CDP port conflict | `2` | `CDP port <n> is already in use in the container ...`; failure report retained; cleanup runs |
| Stale Xvfb display lock/socket | `2` | Names the stale lock/socket path and `DISPLAY`; failure report retained; cleanup runs |
| Blocked cases | `1` (or `0` with allow-blocked) | Distinct `Managed policy E2E blocked: N scenario(s)...` message; blocked cases and screenshots remain in the report |
| Failed cases | `1` | Distinct `Managed policy E2E failed: N scenario(s)` message; failed case screenshots/logs/detail remain in the report |
| Cleanup failure | `1` | `Managed policy E2E cleanup failed: ...` plus `cleanup.status = "failed"` in the report |
| SIGINT/SIGTERM | `130` | Active work aborts, incomplete cases become `not_run`, report is written when provenance exists, and the named container is force-removed if needed |

Start troubleshooting with `report.json` -> `cases[].error`/`detail`, then the matching `<case>.log`, `<case>-vscode-logs/`, and `<case>*.png`. The in-container driver also honors `KILO_E2E_CDP_PORT` and `KILO_E2E_CDP_TIMEOUT_MS` overrides for deterministic failure drills; on the Docker path the host wrapper does not forward them from the host environment, so they apply only when set directly in the container (or when exercising the driver directly), while `--native` reads them from the host environment. Normal runs do not need them.

## Artifacts and reports

The artifact directory contains:

| File | Description |
|---|---|
| `report.json` | Normalized managed-policy report (`client: "vscode"`) with provenance, selector, counts, cases, artifact paths, and cleanup outcome |
| `results.json` | Legacy VS Code results format derived from `report.json` |
| `kilo-code-managed-policy.vsix` | The verified target-specific VSIX |
| `driver/` | Bundled container driver, seed, and MCP fixture |
| `<case>.png`, `<case>.log`, `<case>-vscode-logs/` | Per-case screenshots and VS Code logs |
| `chat-matrix.log`, `chat-matrix-vscode-logs/`, `chat-<session>-setup-failed.png` | Chat-matrix session logs and setup-failure screenshot |
| `session-events.jsonl` | Registered session interaction step events (only in `--session` runs) |

`--execute` artifact directories contain only run evidence and reports; the VSIX, CLI, and driver remain in the separate `--package` inputs directory. The packaged inputs directory contains:

| File | Description |
|---|---|
| `manifest.json` | Sealed inputs manifest with target, commit, pinned VS Code identity, image ref/platform, file paths, and digests |
| `kilo-code-managed-policy.vsix` | Verified target-specific VSIX |
| `kilo` | Staged embedded CLI binary matching the VSIX `extension/bin/kilo` |
| `driver/` | Bundled container driver, seed, MCP fixture, and runtime packages |

Provenance includes VS Code, CLI, and Bun versions plus SHA-256 digests for the VSIX, embedded CLI binary, driver bundle tree, Docker image content ID, VS Code executable, and pinned VS Code archive.

## Exit codes

| Code | Meaning |
|---|---|
| `0` | Selected cases passed or were not applicable (or blocked with `KILO_MANAGED_POLICY_E2E_ALLOW_BLOCKED=1`) |
| `1` | One or more cases failed/blocked, cleanup failed, or Docker is unavailable |
| `2` | Usage or setup error (bad selector/flag/platform, build/download failure, missing or invalid/corrupt/mismatched VSIX or CLI, version/digest mismatch, launch/CDP/display/port setup failure) |
| `130` | Interrupted (SIGINT/SIGTERM); remaining cases are recorded as `not_run`, report is written when possible, VS Code/Xvfb/Openbox are stopped, and the container is cleaned up |

## Requirements

- Docker daemon available locally (rootful or rootless; rootful runs with `--user <uid>:<gid>`, rootless/userns daemons omit `--user` so artifacts map to the host user).
- macOS arm64 (native `linux/arm64` containers or `--platform linux/amd64` emulation) and Linux hosts with Docker.
- Windows hosts are not supported by the Docker path (bind mount sources cannot contain drive-letter colons); use `--native` or run from WSL/Linux.
- Bun matching the repository pin.
- Network access on the first run for the Linux-target CLI build, extension/VSIX packaging, and the pinned VS Code download; subsequent runs reuse the local image cache and staged build outputs. `--execute` requires the bound local image and packaged inputs and needs no network or build tools.
- Remove the cached image (`docker rmi kilo-vscode-policy-lab:1.151.1`) after changing the runner Dockerfile so the next run rebuilds it; existing packaged inputs keep the old image digest and will be rejected by `--execute` after the image changes.

## Cleanup behavior

- Rootful Docker runs the container with `--user <uid>:<gid>` so artifacts are host-owned; rootless/userns daemons omit `--user` and map container root to the host user. The wrapper asserts host ownership of report/results/screenshots/logs afterward.
- Containers run with `--rm --init`; interrupted runs are force-removed by name.
- The driver aborts active scenarios on SIGINT/SIGTERM, kills the editor and browser, stops Xvfb and Openbox, records incomplete cases as `not_run`, writes the report, and exits `130`.
- Setup or launch failures stop all started processes, remove session temp directories, write a failure report when provenance is verified, and preserve logs/screenshots in the artifact directory.
- Cleanup failures are recorded in `report.json` (`cleanup.status = "failed"`) and produce a non-zero exit.
