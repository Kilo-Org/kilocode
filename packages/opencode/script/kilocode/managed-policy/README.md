# Core v1 TUI managed-policy lab

Reusable Docker + X11 terminal lab that runs the real Core v1 Kilo CLI TUI against the shared organization-permission-policy E2E matrix and captures full-window terminal screenshots.

## What it does

- Cross-builds a local Core v1 CLI binary for the container platform (`linux-arm64` on Apple Silicon, `linux-x64` on x64) with `packages/opencode/script/build.ts --target=<target>`. `--target` is a small Kilo addition that filters the existing build matrix to one target.
- Bundles the container driver and the stdio MCP fixture with Bun, then starts one Debian-based Docker container with Xvfb (1440×900), Openbox, xterm (DejaVu Sans Mono 11, fullscreen), tmux (159×46), xdotool and scrot.
- Runs the shared `@kilocode/kilo-e2e` managed-policy fixture and 102-case Bash + 11-case zsh scenario catalogue inside the container against the real TUI binary. Each session uses an isolated synthetic home/workspace, loopback OAuth/profile/policy/model/MCP endpoints, a fake browser opener and no production credentials or network.
- Drives the TUI through tmux keys, asserts on tmux screen text, and captures the full display with `scrot` for every case.
- Writes `report.json` with tool versions, binary SHA-256, per-case results, missing tools, observed text and screenshot paths.

The lab reuses the shared fixture and scenario catalog directly from `packages/kilo-e2e/src/managed-policy`; it does not copy or fork the matrix. `prepareWorkspace` and `clearPolicyCache` live in that shared fixture so the VS Code runner, JetBrains runner and this lab use the same setup.

## Commands

Run from `packages/opencode/`:

```bash
# Build the local Core v1 binary and run the full 102-case Bash matrix
bun script/kilocode/managed-policy/run.ts

# Full matrix without rebuilding the CLI binary
bun script/kilocode/managed-policy/run.ts --no-build

# The 11-case zsh group (defaults to selectors SHELL, BIN-04-, CFG-16-, RL-01-)
bun script/kilocode/managed-policy/run.ts --no-build --zsh

# Narrow debugging subsets (exact IDs, groups, or ID prefixes ending in '-')
bun script/kilocode/managed-policy/run.ts --no-build -- CFG-01-byok RL-03-policy-revision-mid-prompt
bun script/kilocode/managed-policy/run.ts --no-build --zsh -- SHELL BIN-04-
```

Options:

- `--zsh`: run in zsh mode. With no selectors it runs `SHELL`, `BIN-04-`, `CFG-16-`, `RL-01-` (11 cases) with `SHELL=/bin/zsh` for the TUI session.
- `--no-build`: reuse `packages/opencode/dist/@kilocode/cli-<target>/bin/kilo`.
- Selectors after `--` match exact IDs, group names (`CFG`, `BIN`, `TOOL`, `SHELL`, `KEYS`, `MCP`, `CUSTOM`, `RELOAD`) or prefixes ending in `-`.

The container exits non-zero if any case is `failed` or `blocked`; `unavailable` (tool not advertised) and `not_applicable` (inert key or no TUI settings surface) are counted separately in `report.json`. All artifacts stay gitignored under `packages/opencode/.artifacts/policy-<id>/`:

- `report.json`: run metadata, counts, per-case results and observations.
- `screenshots/*.png`: full-resolution 1440×900 originals.
- `logs/*.txt`: screen dumps for launch or case failures.
- `driver/*.js`: the exact bundled driver used for the run.

## Lab design details

- **Real binary, local build.** The TUI is not replicated in a test harness. The lab builds the Core v1 CLI from the current worktree for the container platform, mounts its whole `bin/` directory read-only, and records both `kilo --version` and the binary SHA-256 in `report.json`. No published Core pin is substituted.
- **Input matrix reuse.** `container.ts` imports `buildChatScenarios`, `buildUiScenarios`, `parseSelector`, `selectScenarios` and `startManagedPolicyFixture` from `@kilocode/kilo-e2e/managed-policy/*`. Chat sessions mirror the VS Code driver env variations: default + stdio MCP, apply-patch (`KILO_E2E_LLM_URL`), local-permissions, code-mode (`KILO_EXPERIMENTAL_CODE_MODE=1`), custom-tools (`KILO_DISABLE_PROJECT_CONFIG=0`, `KILO_PURE=0`) and a separate indexing-enabled session for `TOOL-semantic-search-deny`.
- **TUI surface mapping.** VS Code/JetBrains UI actions map to the real TUI surfaces: `/connect` for BYOK restrictions, `/auto-approve` and command-palette `permission.mode` for auto-approve restrictions, `/profile` for organization/profile states, `/teams` for org-switch browser challenges, `/reload` for policy reload, `/cost-alert` for CFG-06's cost alert row, `/about` for the telemetry surface check. TUI has no Settings Auto-Approve or About/Telemetry pages; CFG-08 is recorded `not_applicable` with the `/about` dialog screenshot.
- **Readiness and assertions.** The driver waits for TUI home/ready screens and autocomplete to settle before pressing Enter, slices centered 60-column dialogs and the right-hand toast region out of tmux captures so overlay/background text never corrupts assertions, and normalizes whitespace so wrapped copy still matches.
- **Synthetic auth.** Enrollment uses the local CLI against the loopback fixture (`account login --device`, `account select-organization <id> --device`). The needs-organization case runs a bundled copy of the same `interactivePolicy: false` local-account enrollment used by the VS Code runner.
- **Container image.** `docker/Dockerfile` is based on `oven/bun:1.4.4-slim` and installs Xvfb, Openbox, xterm, tmux, xdotool, scrot, ImageMagick, git, Symbola/Unifont/DejaVu/Noto emoji fonts, bash and zsh. It does not need VNC, a desktop session, macOS host tooling or production credentials. The TUI scenarios use only loopback fixture endpoints; building the image and the local CLI binary still needs package/image/artifact downloads (apt packages, the base image, Bun and optional Bun/npm packages), and the host build skips bundled Bubblewrap so Zig is not required. On rootful Docker daemons `run.ts` passes the host UID/GID with `--user` so bind-mounted artifacts are host-owned; on rootless or userns-remap daemons it omits `--user` and relies on the daemon's UID mapping, so artifact ownership follows that daemon's mapping.
- **Optional debugging.** The automated driver always runs headless and the image installs no VNC server or noVNC; `run.ts` does not publish an X11/VNC port. For live inspection, run the container manually with additional X11/VNC tooling and publish or forward the display yourself, or inspect the per-case screenshots and screen logs written under the artifacts directory.
- **No first-run agreement/licence.** The TUI has no IDE agreement dialog. `KILO_TELEMETRY_LEVEL=off`, autoupdate is disabled, and every session starts from a fresh synthetic home. If a real environment needs a first-run or sign-in prompt, handle it outside this lab before running the matrix.
- **Semantic search note.** The shared fixture includes `@kilocode/kilo-indexing` but no embeddings endpoint. The driver enables `indexing.enabled: true` only for the semantic-search deny case so the tool is advertised and the permission check runs before execution; the sidebar reports embedding initialization failure (HTTP 401) after tool advertisement. Other chat sessions keep indexing disabled as in the baseline.

## Requirements

- Docker Desktop / Docker Engine for the host platform (prefer native arm64 on Apple Silicon).
- Bun matching the repository pin (1.4.4) on the host.
- The worktree dependencies installed (`bun install` at the repository root; `build.ts` may install all-platform optional packages for a cross-build).

## Files

- `run.ts` — host orchestrator: builds the CLI target, bundles `container.ts`/`seed.ts`/the stdio MCP fixture, builds the Docker image, mounts the CLI `bin/` and artifacts directory, streams container logs and translates exit codes.
- `container.ts` — container-side driver: Xvfb/Openbox/xterm/tmux lifecycle, fixture/enrollment, scenario mapping and execution, tmux/scrot capture, report generation.
- `seed.ts` — the needs-organization local-account enrollment seed (bundled for the container).
- `docker/Dockerfile` — reusable terminal lab image.
