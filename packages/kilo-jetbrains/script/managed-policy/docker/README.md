# JetBrains managed-policy Docker + VNC lab

Headful IntelliJ IDEA lab for the managed-policy E2E matrix. The lab runs a real IntelliJ IDEA
2026.1 window inside Docker on TigerVNC/noVNC, drives the packaged Kilo plugin through a loopback
control server compiled against the plugin's modules, and captures full-display 1440x900 PNGs for
every matrix case.

## Components

| File | Purpose |
|---|---|
| `Dockerfile` | Debian 13 image with IntelliJ IDEA 2026.1, MCP Steroid 0.102.0, TigerVNC, Openbox, noVNC/websockify, scrot, xdotool, Bun 1.4.4, and the lab sources. |
| `entrypoint.sh` | Container entrypoint that execs `bun /lab/lab.ts "$@"`. |
| `lab.ts` | Container orchestrator: `install`, `desktop`, `matrix`, `evidence`. Starts Xvnc/Openbox/dbus/websockify, installs the plugin ZIP and Core cache, and cleans stale IDE locks. |
| `HeadfulLab.kt` + `plugin.xml` | Test-only IntelliJ plugin compiled at install time against the packaged Kilo modules. It exposes `127.0.0.1:6335` (`/ping`, `/cmd`) and drives the real tool window and the standard modal Settings dialog. |
| `matrix.ts` | Matrix driver executed inside the container against `/work`. It starts one headful IDE per session group, runs the same shared scenario logic as the macOS headless runner, captures screenshots with `scrot`, and writes `report.json`. |
| `run.ts` | Host wrapper for `docker build`/`docker run` with the state volume, worktree mount, plugin ZIP mount and port mapping. |
| `compose.yaml` | Compose equivalent for CI or manual `docker compose` use. |

## Pinned inputs

- IntelliJ IDEA 2026.1: arm64 sha256 `c235f664c35c20422c3ab28c850b86ea4ab7a05d9df9c027581a3a8c98be401b`,
  x64 sha256 `f57d3dba9970c774cf377583629aea540418e677ec6365570e76dea9cb2f3f9b` (verified during image build).
- MCP Steroid 0.102.0: sha256 `e5d5b3330f8473fa015d8c18756e687d8ed7f72c6af42a8ccb1bc6706af63bd5`.
- Bun 1.4.4 copied from `oven/bun:1.4.4`.
- Kilo plugin ZIP: passed at install; unbundled pinned package is required (`cli.pinned=true`).
- Core archive: resolved from the plugin's `kilo.properties` (`cli.version`) and verified against the
  packaged `kilo-cli-checksums.properties` for `linux-arm64` / `linux-x64`. The extracted binary is
  checked with `kilo --version` and its sha256 is recorded in `/state/evidence.json`.
- Display: `1440x900` at 24-bit color; the IDE window is fullscreened under Openbox.

## First run, agreement and licence handling

The lab never accepts JetBrains agreements, privacy consents or trial prompts automatically. First
run dialogs are detected by window title before the project opens; the session stops with exit code
`3`, saves `first-run.png`, and prints instructions.

1. Install the plugin and verify the Core archive (downloads the Core archive once into the state volume):

```sh
cd packages/kilo-jetbrains
bun script/managed-policy/docker/run.ts install
```

2. Start the persistent desktop for the one-time interactive setup:

```sh
bun script/managed-policy/docker/run.ts desktop
```

3. Open `http://localhost:6080/vnc.html?autoconnect=true&resize=off` in a browser, tick the user
   agreement checkbox, click Continue, finish the Data Sharing prompt (choose Don't Send for the
   deterministic lab), and either choose the free/Community mode or your own licence. Do not start a
   trial unless you intend to. Wait until the IntelliJ project window for `/state/project` is visible,
   then stop the container (`docker stop` or Ctrl+C).

The accepted state is persisted in the `kilo-policy-lab-state` Docker volume: Java preferences under
`/state/home/.java` (`-Duser.home=/state/home`), IDE config/system/log under `/state/config`,
`/state/system` and `/state/log`, and `consentOptions` under `/state/home/.local/share/JetBrains`.
Matrix sessions copy the persisted `consentOptions` into their isolated session `XDG_DATA_HOME` so
each session keeps a clean Core/account home while reusing the user's prior consent. If the volume is
fresh (for example in CI), the matrix stops at the first-run dialog with exit code `3`.

To reset the lab, remove the volume with `docker volume rm kilo-policy-lab-state`, then rerun
`bun script/managed-policy/docker/run.ts install` (this recreates `/state/evidence.json`, the
installed plugin/lab JARs and the Core cache) and `bun script/managed-policy/docker/run.ts desktop`
for the one-time first-run setup.

## Commands

Run all commands from `packages/kilo-jetbrains/` (or adjust paths):

```sh
# Build only (the wrapper also builds on demand; --no-build skips it)
bun script/managed-policy/docker/run.ts build

# Install the latest build/distributions/kilo.jetbrains-*.zip (or pass --kilo-zip)
bun script/managed-policy/docker/run.ts install
bun script/managed-policy/docker/run.ts install --kilo-zip build/distributions/kilo.jetbrains-7.2.1-rc.20.zip
# Optionally pass a pre-downloaded Linux Core archive instead of downloading in the container
bun script/managed-policy/docker/run.ts install --core-archive /path/kilo-linux-arm64.tar.gz

# One-time first-run setup (noVNC on 127.0.0.1:6080)
bun script/managed-policy/docker/run.ts desktop

# Full Bash matrix (writes packages/kilo-jetbrains/.artifacts/policy-xxxxxx/)
bun script/managed-policy/docker/run.ts matrix

# zsh group (11 cases)
bun script/managed-policy/docker/run.ts matrix --zsh -- SHELL BIN-04- CFG-16- RL-01-

# Targeted cases / groups
bun script/managed-policy/docker/run.ts matrix -- CFG-01- RL-01- BIN-04-ask
bun script/managed-policy/docker/run.ts matrix --list

# Installed versions and digests
bun script/managed-policy/docker/run.ts evidence
```

`matrix`, `desktop` and `shell` publish noVNC on `127.0.0.1:6080`. MCP Steroid binds container
loopback `127.0.0.1:6315`, so publishing `-p 127.0.0.1:6315:6315` from Docker cannot reach it; use
`docker exec` inside the container, or run the container with host networking on Linux (and keep any
host publication on `127.0.0.1`). The loopback lab channel is internal on `127.0.0.1:6335`. The
worktree is mounted read-only at `/work`; only `packages/kilo-jetbrains/.artifacts` is mounted
read-write.

Compose equivalent (ensure `packages/kilo-jetbrains/.artifacts` exists first; the repository mount is
read-only and only that directory is writable):

```sh
mkdir -p packages/kilo-jetbrains/.artifacts
docker compose -f script/managed-policy/docker/compose.yaml run --rm lab install --kilo-zip /work/packages/kilo-jetbrains/build/distributions/kilo.jetbrains-7.2.1-rc.20.zip
docker compose -f script/managed-policy/docker/compose.yaml run --rm --service-ports lab desktop
docker compose -f script/managed-policy/docker/compose.yaml run --rm --service-ports lab matrix
```

Native `linux/arm64` is used on Apple Silicon and native `linux/amd64` on x64 hosts. Override with
`KILO_LAB_PLATFORM=linux/amd64` only if a Rosetta/emulated build is required.

## Lab behavior and capture flags

- The lab plugin starts a serialized HTTP/1.1 server on `127.0.0.1:6335` from a project startup
  activity. `ready` verifies `KILO_CLI_UTS_ENVIRONMENT=development`, a loopback dev issuer,
  `cli.pinned=true`, that the Core child process is the verified cache binary from
  `KILO_LAB_BINARY`, that health reports the pinned CLI version, and that the workspace is ready.
- The real `Kilo Code` tool window is shown at a fixed 600px width with the Project tool window
  hidden. Settings screenshots use the standard modal Settings dialog. `-Duser.home=/state/home`
  keeps Java preferences in the state volume.
- Each scenario session gets its own temporary `HOME`/`XDG_*`/workspace with the fixture's file
  backend account store and a verified Core cache. An unrelated `gh` stub is placed first in session
  `PATH` only so the IDE's GitHub-worktree integration reports available and does not cover the
  policy screenshots with a missing-CLI balloon.
- The driver uses the same session grouping as the macOS headless runner (one real IDE per group),
  fullscreens the IDE window, and captures the full display with `scrot -o`. Before `capture` the lab
  flushes layout/repaint on the EDT; shield tooltips are shown with a real `java.awt.Robot` hover.
  Settings pages are opened by configurable ID with `ShowSettingsUtil` in the standard modal Settings
  dialog and inspected from the live `SettingsEditor`; the model picker screenshot opens the real
  `ModelPicker` popup. Because IntelliJ defers notification balloons while modal Settings is open,
  the CFG-16/17/18 browser-challenge screenshot is captured on the session surface via the same
  app-service organization-switch path, then the profile page flow completes in the modal dialog for
  result screenshots. `reload` calls the workspace service's suspend `reloadCoreSettings` overload so
  the live Settings page updates while the modal dialog is open.
- Exit codes: `0` when every selected case is PASS/NOT_APPLICABLE, `1` when any case is FAIL or
  UNAVAILABLE (supported cases still all run), `2` usage error, `3` JetBrains first-run dialog
  detected. Expected baseline on Core 7.10.0: 95 PASS, 1 FAIL (`RL-03`, unreleased fix), 4
  UNAVAILABLE (`browser_open`, `notebook_read`, `cron_list`, `agent_manager`), 2 NOT_APPLICABLE
  (`list`, `todoread`); zsh 11 PASS. All selected cases still run and are recorded; the process
  exits `1` afterward when any case is FAIL or UNAVAILABLE. Cleanup runs on SIGINT/SIGTERM (IDE
  SIGTERM then SIGKILL, Core child cleanup, Xvnc/Openbox/websockify stop).

## Artifacts

Raw artifacts stay gitignored under `packages/kilo-jetbrains/.artifacts/<run>/`:

- `report.json`: mode, plugin/Core/IDEA versions and sha256 digests, shell, counts, and per-case
  `status`, `detail`, `shots`, request/tool/MCP/revision counters.
- `img/<name>.png`: 1440x900 full-display originals; names match the M1 report naming plus `-zsh`
  only when copied for the task-board zsh section.
- `logs/<session>.log`: IDE launcher/stdout log for the session.
- `first-run.png` / `ide-timeout.png`: captured when a session blocks on a first-run dialog or fails
  to open a project.

The rendered task-board document and its selected `img/` files live in the task-board repository,
not in the worktree.
