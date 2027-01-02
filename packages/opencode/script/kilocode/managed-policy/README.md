# Core v1 TUI managed-policy lab

Reusable Docker + X11 terminal lab that runs the real Core v1 Kilo CLI TUI against the shared organization-permission-policy E2E matrix and captures full-window terminal screenshots.

This lab is standalone. It runs locally and in CI-like Linux/macOS Docker environments with host `DISPLAY` unset and non-interactive stdin, and it is not wired into `.github/workflows`; no CI workflow, job, required check, or schedule should be added for it. Load the `client-e2e` skill (`.kilo/skills/client-e2e/SKILL.md`) for the cross-client command, selector, artifact, and exit-code reference.

## What it does

- Cross-builds a local Core v1 CLI binary for the container platform (`linux-arm64` on Apple Silicon, `linux-x64` on x64, or the `--platform` target) with `packages/opencode/script/build.ts --target=<target>`. `--target` is a small Kilo addition that filters the existing build matrix to one target.
- Bundles the container driver and the stdio MCP fixture with Bun (or reuses pre-staged helper inputs with `--helpers`), then uses the shared `@kilocode/kilo-e2e/docker` host runner helper (`requireDocker`, `ensureDockerImage`, `containerRunArgs`, `runContainer`) to cache/build the image, mount the CLI and helper inputs read-only and artifacts writable, handle rootful UID/GID versus rootless/userns user mapping, forward signals, clean up, and propagate exit codes.
- Starts one Debian-based Docker container with Xvfb (1440×900), Openbox, xterm (DejaVu Sans Mono 11, fullscreen), tmux (159×46), xdotool and scrot.
- Runs the shared `@kilocode/kilo-e2e` managed-policy fixture and 106-case Bash + 11-case shell-selection scenario catalogue inside the container against the real TUI binary. Each session uses an isolated synthetic home/workspace, loopback OAuth/profile/policy/model/MCP endpoints, a fake browser opener and no production credentials or network.
- Drives the TUI through tmux keys, asserts on tmux screen text, and captures the full display with `scrot` for every case.
- Writes one validated normalized `report.json` via the shared report contract (`schemaVersion`, `client`, `commit`, `platform`, provenance versions/SHA-256 digests, selector, counts, normalized cases, artifacts, cleanup) while retaining the legacy top-level `run`, `counts`, `cases[].result`, screenshot/observation fields, and artifact layout current readers use.

The lab reuses the shared fixture and scenario catalog directly from `packages/kilo-e2e/src/managed-policy`; it does not copy or fork the matrix. `prepareWorkspace` and `clearPolicyCache` live in that shared fixture so the VS Code runner, JetBrains runner and this lab use the same setup.

## Commands

From the repository root:

```bash
# List the shared 106-case Bash catalog without Docker or a build
bun run e2e:cli -- --list

# List the 11-case shell group for each supported interpreter
bun run e2e:cli -- --list --zsh
bun run e2e:cli -- --list --sh
bun run e2e:cli -- --list --dash
bun run e2e:cli -- --list --ksh

# Build the Linux-target CLI and run targeted Bash cases headlessly
env -u DISPLAY bun run e2e:cli -- BIN-01-neutral CFG-01-byok

# Reuse the built Linux-target CLI
env -u DISPLAY bun run e2e:cli -- --no-build -- CFG-01-byok

# Opt in to strict prebuilt distribution, target and digest validation
env -u DISPLAY bun run e2e:cli -- --prebuilt /stage/cli/bin --expected-sha256 <64-hex> -- CFG-01-byok

# Reuse pre-staged helper inputs (container.js, seed.js, mcp-lifecycle-stdio.js)
env -u DISPLAY bun run e2e:cli -- --no-build --helpers /stage/helpers -- CFG-01-byok

# The 11-case shell group (defaults to selectors SHELL, BIN-04-, CFG-16-, RL-01-)
env -u DISPLAY bun run e2e:cli -- --no-build --zsh
env -u DISPLAY bun run e2e:cli -- --no-build --sh
env -u DISPLAY bun run e2e:cli -- --no-build --dash
env -u DISPLAY bun run e2e:cli -- --no-build --ksh

# Store artifacts under a custom root (<dir>/policy-<id>)
bun run e2e:cli -- --artifacts /tmp/policy-artifacts -- BIN-01-neutral

# Run a Linux x64 CLI/image target explicitly
bun run e2e:cli -- --platform linux/amd64 --no-build -- CFG-01-byok
```

The existing direct script path works identically from `packages/opencode/`:

```bash
cd packages/opencode
bun script/kilocode/managed-policy/run.ts --list
bun script/kilocode/managed-policy/run.ts --no-build --zsh
```

Options:

- `--list`: print matching scenario IDs in catalog order and exit without Docker or a CLI build. Defaults to the 106-case Bash catalog; with `--zsh`, `--sh`, `--dash` or `--ksh` (and no selectors) it prints the 11-case shell group.
- `--zsh`, `--sh`, `--dash`, `--ksh`: run the TUI session with that shell (`/bin/zsh`, `/bin/sh`, `/bin/dash`, `/bin/ksh`). With no selectors each runs `SHELL`, `BIN-04-`, `CFG-16-`, `RL-01-` (11 cases).
- `--no-build`: reuse `packages/opencode/dist/@kilocode/cli-<target>/bin/kilo`.
- `--prebuilt <dir>`: reuse a staged CLI `bin/` directory, validating the complete distribution and Linux ELF target before Docker setup; skips the CLI build.
- `--expected-sha256 <hex>`: opt in to CLI executable digest verification (requires `--no-build` or `--prebuilt`); mismatch fails with exit `2`.
- `--helpers <dir>`: reuse pre-staged helper inputs (`container.js`, `seed.js`, `mcp-lifecycle-stdio.js`) instead of bundling; an optional `helpers.json` map of filenames to SHA-256 digests is verified when present.
- `--artifacts <dir>`: store this run's output under `<dir>/policy-<id>/` instead of the default `packages/opencode/.artifacts/policy-<id>/`.
- `--platform <value>`: override the Linux build/Docker target (`linux/arm64` or `linux/amd64`; `linux-arm64`, `linux-x64`, `amd64`, `arm64`, `x64` aliases accepted).
- `--help`, `-h`: print usage, flags, selector syntax, and exit codes.
- Selectors (bare or after `--`) match exact IDs, group names (`CFG`, `BIN`, `TOOL`, `SHELL`, `KEYS`, `MCP`, `CUSTOM`, `CUSTOMER`, `RELOAD`) or prefixes ending in `-`. Unknown selectors fail before any Docker/build work.

The runner uses the shared exit codes: `0` passed or not-applicable, `1` failed/unavailable/blocked cases (or cleanup failure), `2` usage or setup error (bad flags/selectors, Docker unavailable, build/bundle failure, missing `--no-build` binary), and `130` interrupted by SIGINT/SIGTERM after container cleanup. CLI output prints the resolved selector, Docker image state, artifact directory, report path, and counts. All artifacts stay gitignored under `<artifacts>/policy-<id>/`:

- `report.json`: normalized report fields plus the legacy `run`, `counts`, and `cases` details and observations.
- `screenshots/*.png`: full-resolution 1440×900 originals.
- `logs/*.txt`: screen dumps for launch or case failures (listed in `report.json` artifacts).

Helper inputs are not written into the writable artifact directory. They live in a separate host input directory (`<artifacts>/.helpers-<id>/` when generated, or the `--helpers <dir>` path), are mounted read-only at `/artifacts/driver`, and generated helpers are removed after the run. Their SHA-256 digests are recorded as `driver`, `seed` and `mcpFixture` in `report.json` `provenance.digests`.

## Lab design details

- **Real binary, local build.** The TUI is not replicated in a test harness. The lab builds the Core v1 CLI from the current worktree for the container platform, mounts its whole `bin/` directory read-only, and records both `kilo --version` and the binary SHA-256 in `report.json`. No published Core pin is substituted.
- **Input matrix reuse.** `container.ts` imports `buildChatScenarios`, `buildUiScenarios`, `parseSelector`, `selectScenarios` and `startManagedPolicyFixture` from `@kilocode/kilo-e2e/managed-policy/*`. Chat sessions mirror the VS Code driver env variations: default + stdio MCP, apply-patch (fixture `applyPatch` model `kilo/gpt-5-codex`), local-permissions, code-mode (`KILO_EXPERIMENTAL_CODE_MODE=1`), custom-tools (`KILO_DISABLE_PROJECT_CONFIG=0`, `KILO_PURE=0`) and a separate indexing-enabled session for `TOOL-semantic-search-deny`.
- **TUI surface mapping.** VS Code/JetBrains UI actions map to the real TUI surfaces: `/connect` for BYOK restrictions, `/auto-approve` and command-palette `permission.mode` for auto-approve restrictions, `/profile` for organization/profile states, `/teams` for org-switch browser challenges, `/reload` for policy reload, `/cost-alert` for CFG-06's cost alert row, `/about` for the telemetry surface check. TUI has no Settings Auto-Approve or About/Telemetry pages; CFG-08 is recorded `not_applicable` with the `/about` dialog screenshot.
- **Readiness and assertions.** The driver waits for TUI home/ready screens and autocomplete to settle before pressing Enter, slices centered 60-column dialogs and the right-hand toast region out of tmux captures so overlay/background text never corrupts assertions, and normalizes whitespace so wrapped copy still matches.
- **Synthetic auth.** Enrollment uses the local CLI against the loopback fixture (`account login --device`, `account select-organization <id> --device`). The needs-organization case runs a bundled copy of the same `interactivePolicy: false` local-account enrollment used by the VS Code runner.
- **Container image.** `docker/Dockerfile` is based on `oven/bun:1.4.4-slim` and installs Xvfb, Openbox, xterm, tmux, xdotool, scrot, ImageMagick, git, Symbola/Unifont/DejaVu/Noto emoji fonts, bash, dash, ksh and zsh. It does not need VNC, a desktop session, macOS host tooling or production credentials. The TUI scenarios use only loopback fixture endpoints; building the image and the local CLI binary still needs package/image/artifact downloads (apt packages, the base image, Bun and optional Bun/npm packages), and the host build skips bundled Bubblewrap so Zig is not required. The shared Docker helper caches the image per Docker platform, and `run.ts` keys the image tag by a digest of the `docker/` build context so Dockerfile/context changes rebuild instead of reusing a stale image. It passes the host UID/GID with `--user` on rootful daemons so bind-mounted artifacts are host-owned; on rootless or userns-remap daemons it omits `--user` and relies on the daemon's UID mapping, so artifact ownership follows that daemon's mapping.
- **Optional debugging.** The automated driver always runs headless without a host `DISPLAY` and the image installs no VNC server or noVNC; `run.ts` does not publish an X11/VNC port. For live inspection, run the container manually with additional X11/VNC tooling and publish or forward the display yourself, or inspect the per-case screenshots and screen logs written under the artifacts directory.
- **No first-run agreement/licence.** The TUI has no IDE agreement dialog. `KILO_TELEMETRY_LEVEL=off`, autoupdate is disabled, and every session starts from a fresh synthetic home. If a real environment needs a first-run or sign-in prompt, handle it outside this lab before running the matrix.
- **Semantic search note.** The shared fixture includes `@kilocode/kilo-indexing` but no embeddings endpoint. The driver enables `indexing.enabled: true` only for the semantic-search deny case so the tool is advertised and the permission check runs before execution; the sidebar reports embedding initialization failure (HTTP 401) after tool advertisement. Other chat sessions keep indexing disabled as in the baseline.

## Strict prebuilt PTY interaction and replay

`pty-driver.ts` is a host-side PTY interaction driver for registered session flows. It validates a prebuilt binary (ELF/Mach-O/PE target, optional digest, optional complete CLI distribution), runs it in a fresh isolated profile with allowlisted environment and explicit HOME/USERPROFILE/APPDATA/LOCALAPPDATA/XDG directories, emits sanitized `frame`, `timing` and `resize` events, captures final visible cells, and can replay a recording to compare final visible cells. Default launcher commands and user-facing CLI behavior are unchanged.

```bash
cd packages/opencode

# Run the registered tui.input flow (keystrokes, resize, SIGINT) against a prebuilt binary
bun script/kilocode/managed-policy/pty-driver.ts \
  --binary dist/@kilocode/cli-linux-arm64/bin/kilo \
  --target linux-arm64 --expected-sha256 <64-hex> --distribution \
  --flow tui.input --out /tmp/session-recording.json

# Replay a recording and compare final visible cells
bun script/kilocode/managed-policy/pty-driver.ts \
  --binary dist/@kilocode/cli-linux-arm64/bin/kilo \
  --replay /tmp/session-recording.json --out /tmp/replay-result.json
```

- `--flow-file <file>` registers a validated JSON flow (`id` plus declarative `wait`/`type`/`resize`/`signal`/`exit` steps); `--flow <id>` selects a registered flow (`tui.input` is built in). Replay resolves the recorded flow id, so pass the same `--flow-file` for custom flows.
- `--events <file|->` emits the sanitized event stream as JSON lines; `--out <file>` writes the recording or replay result; `--keep-profile` retains the temporary profile and prints its path to stderr; `--timeout-ms` accepts 1–600000 ms.
- A recording binds to the binary SHA-256 and target, so replay rejects a missing/wrong binary, digest or explicit target mismatch; a final-cell mismatch exits `1`. Replay-time `secrets` are applied to the recorded screen before comparison and output with a recomputed digest.
- Frames, final cells, recordings and error text strip VT control sequences and redact strong token patterns plus any explicit `secrets` values passed to the API. Child env never inherits `KILO_*`, provider keys, daemon endpoints, or terminal session variables.
- SIGINT/SIGTERM terminates the full PTY process tree, removes the temporary profile, and exits `130`. Other exit codes follow the shared contract: `0` passed, `1` failed/mismatch, `2` usage/setup.

### Production-equivalent TUI lifecycle flow

`--flow tui.lifecycle` registers the production-equivalent TUI lifecycle. It validates a complete CLI distribution, builds a production-profile environment from the documented development overrides derived from an isolated local Cloud/UTS `connection.json` descriptor, starts the normal daemon with the shipped binary, launches the TUI in a fresh profile against that daemon, signs in through the TUI `/connect` Kilo device authorization against local UTS, selects the deterministic gateway model through the normal model picker, runs a deterministic prompt turn, resizes, cancels a slow deterministic response with double Escape, and exits with SIGINT.

```bash
cd packages/opencode

bun script/kilocode/managed-policy/pty-driver.ts \
  --binary dist/@kilocode/cli-linux-arm64/bin/kilo \
  --target linux-arm64 --expected-sha256 <64-hex> --distribution \
  --flow tui.lifecycle \
  --connection <isolated-root>/connection.json \
  --email tui-e2e@example.test \
  --email-code-command '<command printing the local UTS email code>' \
  --out /tmp/tui-lifecycle-recording.json \
  --evidence /tmp/tui-lifecycle-evidence.json \
  --timeout-ms 300000
```

- `--connection <file>` is the isolated local Cloud/UTS descriptor (`version: 1`, `instanceId`, loopback `origins` with `web`, `aiGateway`, `uts`, `eventService`, and `sessionIngest`, and a required non-empty `deviations` array declaring isolated environment deviations). The driver derives only the documented development endpoints (`KILO_CLI_UTS_ENVIRONMENT=development`, `KILO_CLI_UTS_DEV_ISSUER`, `KILO_CLI_UTS_DEV_PROFILE`, `KILO_CLI_UTS_DEV_GATEWAY`, `KILO_API_URL`, `KILO_EVENT_SERVICE_URL`, `KILO_SESSION_INGEST_URL`); non-loopback, credentialed, pathful, or incomplete origins are rejected before spawn.
- Lifecycle sessions use a production-profile env that omits fixture defaults (`KILO_AUTH_CONTENT`, `KILO_DISABLE_MODELS_FETCH`, `KILO_PURE`, project/default plugin disables) and rejects test-only or fixture keys (`KILO_NO_DAEMON`, `KILO_TEST_HOME`, `KILO_E2E_LLM_URL`, `KILO_TEST_*`, `KILO_FAKE_*`, `KILO_CONFIG_CONTENT`). Autoupdate and telemetry are disabled and declared as deviations.
- `--email-code-command` prints the verification code for the email address passed to the command as `KILO_LIFECYCLE_EMAIL`; it is the boundary adapter for the isolated environment's local mail sink while the product device flow, approval, and token exchange stay real. Codes and credentials never enter the recording or evidence.
- `--evidence <file>` is required for `tui.lifecycle` runs. It writes the fidelity-classified lifecycle evidence document (`version`, `fidelity`, `artifact` digests unchanged before/after, sanitized connection/environment keys, daemon start/session/stop proof, auth flow, terminal marks/resize/frames/final digest, declared deviations, and recording digest). `--distribution` is required for those runs, so evidence is `production-equivalent`; the library classifies `boundary-fixture` only for non-distribution harness runs. Evidence fails closed when fixture env, undeclared deviations, missing lifecycle marks, daemon without the TUI session, changed artifact digest, or non-replayable terminal evidence appear.
- The flow records marks `daemon-attached`, `signed-in`, `onboarded`, `model-configured`, `turn-completed`, `resized`, and `cancelled` as timing events, drives real terminal input via `type`/`wait` steps including `wait { matches }` regex and `wait { absent }`, and the `uts-device-sign-in` step completes local UTS device approval from the visible device code. Replaying a `tui.lifecycle` recording reruns the flow and therefore needs `--connection`, `--email`, and `--email-code-command`; `--evidence` and `--distribution` are not required for replays because replays do not write evidence.

## Requirements

- Docker Desktop / Docker Engine on macOS or Linux (including WSL2; prefer native arm64 on Apple Silicon). Native Windows hosts are not supported because the shared Docker helper rejects `:` in host mount paths.
- Bun matching the repository pin (1.4.4) on the host.
- The worktree dependencies installed (`bun install` at the repository root; `build.ts` may install all-platform optional packages for a cross-build).

## Files

- `run.ts` — host orchestrator: parses flags/selectors, lists the catalog, validates or builds the CLI target, stages/bundles `container.ts`/`seed.ts`/the stdio MCP fixture or reuses `--helpers`, prepares the Docker image through the shared helper, mounts CLI and helpers read-only and artifacts writable, runs the container with signal cleanup/exit propagation, finalizes and validates `report.json`, and prints paths/results.
- `prebuilt.ts` — shared SHA-256, ELF/Mach-O/PE target detection, complete CLI distribution validation and helper-input/manifest validation.
- `pty-driver.ts` — strict prebuilt PTY interaction and replay driver: registered flows (`tui.input`, `tui.lifecycle`), isolated profile/env, production-profile lifecycle env, daemon start/attach/stop evidence, sanitized frame/timing/resize events, final visible-cell comparison, signal cleanup.
- `report.ts` — maps the TUI run metadata and case results into the shared normalized `ManagedPolicyReport` while preserving legacy fields, plus fallback/finalization helpers that scan existing logs/screenshots and record host cleanup.
- `container.ts` — container-side driver: Xvfb/Openbox/xterm/tmux lifecycle, fixture/enrollment, scenario mapping and execution, tmux/scrot capture, report generation.
- `seed.ts` — the needs-organization local-account enrollment seed (bundled for the container).
- `docker/Dockerfile` — reusable terminal lab image.
