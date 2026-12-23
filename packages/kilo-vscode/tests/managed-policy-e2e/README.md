# VS Code managed-policy E2E runner

Headless Docker/Xvfb runner for the VS Code managed-policy E2E matrix. It shares the neutral catalog, selectors, fixture, and report contract from `@kilocode/kilo-e2e/managed-policy` and `@kilocode/kilo-e2e/docker`.

## Commands

Run from the repository root:

```bash
bun run e2e:vscode -- --list
bun run e2e:vscode -- BIN-01-neutral CFG-01-byok
bun run e2e:vscode -- CFG- --no-build
bun run e2e:vscode -- --artifacts .artifacts/vscode --platform linux/arm64
```

The package alias remains valid:

```bash
bun run --cwd packages/kilo-vscode test:managed-policy-e2e -- --list
```

The legacy native host runner (uses `DISPLAY`, `@vscode/test-electron`, and the host CLI) stays behind an explicit flag:

```bash
bun run e2e:vscode -- --native BIN-01-neutral
```

Selectors match exact scenario IDs, groups, or ID prefixes ending in `-`. Unknown selectors, flags, or platforms fail with exit code `2` before Docker starts.

## Flags and environment

| Flag | Environment | Purpose |
|---|---|---|
| `<selectors...>` / `--only <selectors>` | `KILO_MANAGED_POLICY_E2E_ONLY` | Comma-separated or positional selector tokens |
| `--list` | | Print matching `id`, `group`, `title` rows and exit |
| `--no-build` | `KILO_MANAGED_POLICY_E2E_SKIP_BUILD=1` | Reuse the staged Linux CLI and VSIX build outputs (driver bundle is still refreshed) |
| `--artifacts <dir>` | `KILO_MANAGED_POLICY_E2E_OUTPUT` | Artifact/report directory (default: temp `kilo-managed-policy-e2e`) |
| `--platform <platform>` | | Override Docker/build target: `linux/arm64` or `linux/amd64` |
| `--native` | | Run the legacy host path instead of Docker |
| `-h`, `--help` | | Print usage, flags, environment, and exit codes |
| | `KILO_MANAGED_POLICY_E2E_ALLOW_BLOCKED=1` | Treat blocked cases as non-fatal |

Command-line selectors take precedence over `KILO_MANAGED_POLICY_E2E_ONLY`; `--artifacts` takes precedence over `KILO_MANAGED_POLICY_E2E_OUTPUT`.

## How it works

1. The host wrapper resolves selectors and the Linux target from the host architecture or `--platform`.
2. Unless `--no-build` reuses the verified Linux CLI and VSIX outputs, it builds the Linux CLI with `bun run script/build.ts --target=linux-<arch>` (`KILO_SKIP_BUNDLED_BWRAP=1`), stages it with `bun script/local-bin.ts --target=linux-<arch>`, packages the extension with `bun run package`, and packages the VSIX with `vsce package --target linux-<arch>`.
3. It checks the staged CLI is a Linux ELF for the target architecture and verifies the VSIX embeds that exact CLI (`extension/bin/kilo`), recording SHA-256 digests for the CLI and VSIX.
4. It bundles the container driver, seed, and stdio MCP fixture into `<artifacts>/driver` with `Bun.build` on every run, including `--no-build`, so driver code changes take effect.
5. `@kilocode/kilo-e2e/docker` builds the cached image (pinned VS Code 1.151.1 archive verified against pinned arm64/x64 SHA-256 values, Xvfb, Openbox, fonts, Electron runtime libraries, Bun) and starts the container with `--network none`, `--cap-drop=ALL`, `--security-opt no-new-privileges`, the artifacts directory writable, and the staged CLI directory mounted read-only.
6. The container driver verifies the pinned VS Code version, commit, and archive digest, the CLI version and digest, the mounted VSIX digest, and the installed extension's embedded CLI digest. It starts Xvfb (`1440x900`) and Openbox, installs the VSIX into isolated extensions/user-data/install directories, launches VS Code with the existing flags plus headless-safe flags (`--disable-gpu`, `--no-sandbox`, `--disable-dev-shm-usage`, loopback-only `--remote-debugging-address=127.0.0.1`), and drives the webview over loopback CDP.
7. The driver writes `report.json` and legacy-compatible `results.json`, prints the resolved selector, versions, digests, artifact directory, and report paths, and stops VS Code, Xvfb, and Openbox before exiting.

No repository directory is mounted into the container and no CDP port is published.

The artifact directory is created owner-only and is rejected if it is a symlink, not owned by the current user, or group/world-writable.

## Artifacts and reports

The artifact directory contains:

| File | Description |
|---|---|
| `report.json` | Normalized managed-policy report (`client: "vscode"`) with provenance, selector, counts, cases, artifact paths, and cleanup outcome |
| `results.json` | Legacy VS Code results format derived from `report.json` |
| `kilo-code-managed-policy.vsix` | The verified target-specific VSIX |
| `driver/` | Bundled container driver, seed, and MCP fixture |
| `<case>.png`, `<case>.log`, `<case>-vscode-logs/` | Per-case screenshots and VS Code logs |

Provenance includes VS Code, CLI, and Bun versions plus SHA-256 digests for the VSIX, CLI binary, VS Code executable, and pinned VS Code archive.

## Exit codes

| Code | Meaning |
|---|---|
| `0` | Selected cases passed or were not applicable (or blocked with `KILO_MANAGED_POLICY_E2E_ALLOW_BLOCKED=1`) |
| `1` | One or more cases failed/blocked, cleanup failed, or Docker is unavailable |
| `2` | Usage or setup error (bad selector/flag/platform, build failure, missing or mismatched artifacts, version/digest mismatch) |
| `130` | Interrupted (SIGINT/SIGTERM); remaining cases are recorded as `not_run` and VS Code, Xvfb, and the container are cleaned up |

## Requirements

- Docker daemon available locally (rootful or rootless).
- Windows hosts are not supported by the Docker path (bind mount sources cannot contain drive-letter colons); use `--native` or run from WSL/Linux.
- Bun matching the repository pin.
- Network access on the first run for the Linux-target CLI build and the pinned VS Code download; subsequent runs reuse the local image cache and build outputs.
- Remove the cached image (`docker rmi kilo-vscode-policy-lab:1.151.1`) after changing the runner Dockerfile so the next run rebuilds it.

## Cleanup behavior

- Rootful Docker runs the container with `--user <uid>:<gid>` so artifacts are host-owned; rootless/userns daemons omit `--user`.
- Containers run with `--rm --init`; interrupted runs are force-removed by name.
- The driver aborts active scenarios on SIGINT/SIGTERM, stops VS Code, Xvfb, and Openbox, records incomplete cases as `not_run`, writes the report, and exits `130`.
- Cleanup failures are recorded in `report.json` (`cleanup.status = "failed"`) and produce a non-zero exit.
