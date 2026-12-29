# JetBrains managed-policy Docker + VNC lab

Headful IntelliJ IDEA lab for the managed-policy E2E matrix. The lab runs a real IntelliJ IDEA
2026.1 window inside Docker on TigerVNC/noVNC, drives the packaged Kilo plugin through a loopback
control server compiled against the plugin's modules, and captures full-display 1440x900 PNGs for
every matrix case.

This lab is standalone. It runs locally and in CI-like Linux/macOS Docker environments with host `DISPLAY` unset (VNC/noVNC stays loopback) and non-interactive stdin, and it is not wired into `.github/workflows`; no CI workflow, job, required check, or schedule should be added for it. Load the `client-e2e` skill (`.kilo/skills/client-e2e/SKILL.md`) for the cross-client command, selector, artifact, and exit-code reference.

## Components

| File | Purpose |
|---|---|
| `Dockerfile` | Debian 13 image with IntelliJ IDEA 2026.1, MCP Steroid 0.102.0, TigerVNC, Openbox, noVNC/websockify, scrot, xdotool, Bun 1.4.4, and the lab sources. |
| `entrypoint.sh` | Container entrypoint that execs `bun /lab/lab.ts "$@"`. |
| `consent.ts` | First-run consent helpers: window/action allowlist, declarative seed rendering, `/state/consent.json` validation/invalidation, and session propagation. |
| `vnc.ts` | Shared loopback VNC port parsing and noVNC URL helper (`127.0.0.1:<port>/vnc.html`, default 6080) for the host wrapper and container logs. |
| `package.ts` | Lab package manifest, target/platform mapping, SHA-256 helpers, split-mode driver classpath validation, and installed-content/stale-evidence verification. |
| `lab.ts` | Container orchestrator: `install`, `package`, `verify`, `consent`, `desktop`, `matrix`, `evidence`. Starts Xvnc/Openbox/dbus/websockify, installs the plugin ZIP and Core cache, verifies strict package contents, and cleans stale IDE locks. |
| `HeadfulLab.kt` + `plugin.xml` | Test-only IntelliJ plugin compiled at install time against the packaged Kilo modules. It exposes `127.0.0.1:6335` (`/ping`, `/cmd`) and drives the real tool window and the standard modal Settings dialog. |
| `matrix.ts` | Matrix driver executed inside the container against `/work`. It starts one headful IDE per session group, runs the same shared scenario logic as the macOS headless runner, captures screenshots with `scrot`, and writes a normalized `report.json`. |
| `report.ts` | Pure builder that converts the matrix evidence and legacy rows into the shared `ManagedPolicyReport` contract (client `jetbrains`, provenance versions/digests, normalized counts, artifact paths, cleanup). |
| `run.ts` | Host wrapper CLI built on the shared `@kilocode/kilo-e2e/docker` runner (platform, UID/rootless, mounts, loopback ports, builds, cleanup and exit propagation). Exposes the root `e2e:jetbrains` command plus `package`, `install`, `consent`, `desktop`, `matrix`, `evidence`, `shell`, and `build`. |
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

The lab is fail-closed by default. On a fresh or stale volume, `matrix` without explicit `--accept-consent` stops with exit code `3`, saves a screenshot, prints the noVNC URL and instructions, and keeps VNC (with the IDE dialog when present) available for the configured fallback timeout (`--timeout`, default `30` seconds, or container env `KILO_LAB_VNC_FALLBACK_TIMEOUT`). `--timeout` and host `KILO_LAB_VNC_FALLBACK_TIMEOUT` are forwarded by the host `run.ts` wrapper (and can also be passed directly with `-e KILO_LAB_VNC_FALLBACK_TIMEOUT=<seconds>` to `docker run`/`docker compose run`). Bare `consent` without `--auto`/`--accept-consent` only validates the marker: it returns `0` when the marker and required seed state are valid, and exits `3` immediately without starting VNC or waiting for the fallback timeout when consent is missing or stale. The VNC fallback hold applies to `consent --auto`, `consent --accept-consent`, and `matrix` runs.

The pinned IDEA 2026.1 image only needs declarative first-run state for the safe path:

- `home/.java/.userPrefs/jetbrains/<JBR-encoded privacy_policy node>/prefs.xml` entry `eua_accepted_version=<version from bundled eua.html>` (2.0 on the pinned image) accepts the User Agreement.
- `home/.local/share/JetBrains/consentOptions/accepted` line `rsch.send.usage.stat:1.1:0:<epoch-ms>` (no trailing newline) sets Data Sharing to Don't Send using the version bundled in `consents.json`.
- `config/early-access-registry.txt` with `ide.experimental.ui=true` and `switched.from.classic.to.islands=true`, plus `config/options/other.xml` PropertyService keys `experimental.ui.on.first.startup=true`, `experimental.ui.onboarding.proposed.version=<build>`, `experimental.ui.used.version=<build>`, `experimental.ui.switch=false`, and `show.new.ui.onboarding.on.start=false` skip the New UI onboarding modal and Welcome/Import Settings screens.

The IDE opens `/state/project` directly in unlicensed free mode after those files are seeded; no licence dialog is offered on the pinned image. There is no X11 coordinate clicking in the default path.

The explicit allowlist is limited to declarative seed decisions: accept the User Agreement, set Data Sharing to Don't Send, skip Import Settings/Welcome onboarding, and use free/Community mode. The lab does not click or select first-run dialogs interactively; any first-run window still visible after seeding (including an allowlisted `User Agreement`, `Data Sharing`, `Free Mode`, or `Community` window) remains fail-closed and exits `3`. The lab never starts a trial, never signs in, and never accepts an unknown licence dialog. Any unsupported or unclear first-run window (including `License Activation`, `Activate License`, trial prompts, and sign-in screens) is captured as evidence, keeps VNC/IDE available for the fallback timeout, and exits `3`.

`consent --auto` / `consent --accept-consent` (and `matrix --accept-consent`) seeds the state, starts Xvnc/noVNC, logs window titles/status/screenshot paths while waiting for the project window, and writes `/state/consent.json`:

```json
{
  "schema": 1,
  "idea": { "version": "2026.1", "build": "261...", "sha": "<pinned idea sha256>" },
  "decisions": [{ "window": "...", "action": "accept-user-agreement", "allowlisted": true, "method": "seed" }],
  "acceptedAt": "2026-...Z",
  "screenshots": ["/state/consent/project.png"]
}
```

The marker records only allowlisted decisions and is reused only while the live IDEA version, build, and `/opt/idea.sha256` match, the decisions are valid, and the seed files plus required `other.xml`/`early-access-registry.txt` entries are present. A build/sha/version change or malformed marker invalidates it and requires explicit acceptance again. A second `consent --auto` reuses a valid marker without opening dialogs (and re-seeds if the first-run config entries are missing).

Matrix sessions receive the complete consent state, not only `consentOptions`: both `home/.local/share/JetBrains/consentOptions`, each session `XDG_DATA_HOME/JetBrains/consentOptions`, and the Java prefs XML under each session `HOME/.java`, with a session-specific `idea.vmoptions` setting `-Duser.home=<session home>` for isolation.

An optional read-only licence file can be supplied through the wrapper with `--license-file <path>` or host env `KILO_LAB_LICENSE_FILE`, or directly as container input `--license-file <path>` / container env `KILO_LAB_LICENSE_FILE`. This is an acknowledgement-only input for environments that mount a read-only licence file: the host wrapper validates that the host file exists as a regular file and mounts it read-only at `/input/license.key`; the lab validates that it exists as a regular file and never reads, logs, prints, copies, or records its path or contents in artifacts, `/state/consent.json`, or state. The lab does not activate a licence from this file; licence dialogs remain blocked/exit `3` with VNC fallback. For direct container use, mount it read-only, for example `docker compose -f script/managed-policy/docker/compose.yaml run --rm --service-ports -e KILO_LAB_LICENSE_FILE=/input/license.key -v /host/license.key:/input/license.key:ro lab consent --auto` (or the equivalent `docker run -e ... -v ...:ro`).

1. Run the default matrix, or install the plugin and verify the Core archive first (builds the Docker image and plugin ZIP on demand, downloads the Core archive once into the state volume):

```sh
# From the repository root: targeted run with consent bootstrap (auto-installs on a fresh volume)
bun run e2e:jetbrains -- --accept-consent -- BIN-01-neutral

# Or from packages/kilo-jetbrains/
bun script/managed-policy/docker/run.ts install
```

2. On a fresh state volume, run explicit consent bootstrap (writes `/state/consent.json` and `/state/consent/*.png`):

```sh
bun run e2e:jetbrains -- consent --auto
# or directly inside the container:
docker compose -f script/managed-policy/docker/compose.yaml run --rm --service-ports lab consent --auto
```

3. For the manual fallback, start the persistent desktop and complete any dialog through noVNC (choose Don't Send for Data Sharing and free/Community mode if offered; never start a trial or sign in):

```sh
bun run e2e:jetbrains -- desktop --vnc-port 6080
```

Open `http://127.0.0.1:6080/vnc.html?autoconnect=true&resize=off` in a browser, wait until the IntelliJ project window for `/state/project` is visible, then stop the container (`docker stop` or Ctrl+C). The accepted state is persisted in the `kilo-policy-lab-state` Docker volume: Java preferences under `/state/home/.java` (`-Duser.home=/state/home`), IDE config/system/log under `/state/config`, `/state/system` and `/state/log`, and `consentOptions` under `/state/home/.local/share/JetBrains`. `desktop` does not write `/state/consent.json`; after manual completion, run `consent --auto` (or use `matrix --accept-consent`) to record the allowlisted marker before plain matrix runs. If the volume is fresh (for example in CI), the matrix stops at the first-run dialog with exit code `3` unless `--accept-consent` is passed.

To reset the lab, remove the volume with `docker volume rm kilo-policy-lab-state`, then rerun `bun run e2e:jetbrains -- --accept-consent` (or `install` then `consent --auto`/`desktop`) for the one-time setup (this recreates `/state/evidence.json`, the installed plugin/lab JARs and the Core cache).

## Opt-in package export and strict execution

The default commands above are unchanged: they keep building/installing on demand and preserve consent and matrix behavior. For a clean-host or CI handoff, export the package once, then execute it with build steps disabled:

```sh
# Opt-in build/export: copies the plugin ZIP and CLI distribution into the output directory and writes manifest.json
bun script/managed-policy/docker/run.ts package --out .artifacts/packages/linux-arm64 --kilo-zip build/distributions/kilo.jetbrains-<version>.zip

# Strict execute: consumes only the exported package, never builds the plugin/downloads Core, installs a fresh volume once, and verifies before UI actions
bun script/managed-policy/docker/run.ts matrix --package .artifacts/packages/linux-arm64 --no-build --accept-consent -- BIN-01-neutral
bun script/managed-policy/docker/run.ts consent --package .artifacts/packages/linux-arm64 --accept-consent
```

`manifest.json` contains `target`, `platform`, `plugin` (file/version/sha256), `cli` (file/version/sha256/binarySha256), `driver.classpath` (the plugin root JAR and module JARs including both `kilo.jetbrains.frontend.jar` and `kilo.jetbrains.backend.jar` with hashes), and `hashes`. The strict `--package <dir>` path validates the manifest target and artifact hashes on the host before Docker starts, requires the existing image/platform (`--no-build` semantics), performs no plugin build or Core download, installs only on a fresh volume, and always runs `verify` before UI actions. `verify` re-hashes the actual installed plugin root and module JARs for both split-mode sides, the installed CLI binary and completion marker, driver presence, and `/state/evidence.json`; wrong architecture, corrupt plugin ZIPs, mismatched CLI distributions, and stale install evidence exit `2` before consent/desktop/matrix UI actions. `--package` cannot be combined with `--build`, `--kilo-zip`, or `--core-archive`.

## Commands

The root command defaults to `matrix`. Options and selectors can be passed after `--`; selectors are validated against the shared catalog on the host, so unknown selectors exit `2` before Docker starts:

```sh
# Full Bash matrix from a fresh volume (builds image/ZIP and installs on demand)
bun run e2e:jetbrains -- --accept-consent

# Targeted cases / groups / ID prefixes
bun run e2e:jetbrains -- --accept-consent -- BIN-01-neutral
bun run e2e:jetbrains -- -- CFG-01- RL-01- BIN-04-ask

# List selected scenario IDs on the host (no Docker needed)
bun run e2e:jetbrains -- --list
bun run e2e:jetbrains -- --list CFG

# zsh group (11 cases; --zsh defaults to SHELL, BIN-04-, CFG-16-, RL-01- when no selectors are given)
bun run e2e:jetbrains -- --zsh --accept-consent
bun run e2e:jetbrains -- --zsh -- SHELL BIN-04- CFG-16- RL-01-

# Custom loopback VNC port, artifacts dir, or Docker platform
bun run e2e:jetbrains -- --accept-consent --vnc-port 6081 --artifacts .artifacts --platform linux/arm64 -- BIN-01-neutral

# Reuse existing image/ZIP; --no-build checks the image (exit 2 if missing/mismatched) and reports a missing ZIP when an install is needed
bun run e2e:jetbrains -- --no-build --accept-consent -- BIN-01-neutral
```

After changing plugin, lab, or Dockerfile code, pass `--build`: the image bakes `entrypoint.sh`, `consent.ts`, `vnc.ts`, `lab.ts`, `package.ts`, `HeadfulLab.kt`, and `plugin.xml` into `/lab`, so rebuilding the image is required for those lab sources (a fresh `--kilo-zip`/`--core-archive` or resetting the state volume only reinstalls plugin/Core artifacts and keeps the old image). `/work`-mounted driver files (`matrix.ts`, `report.ts`) and the host wrapper run directly from the worktree. On an existing state volume with `/state/evidence.json`, `matrix`, `consent`, and `desktop` skip the plugin build and install entirely even without `--no-build` (unless `--build` or an explicit `--kilo-zip`/`--core-archive` is passed), so a plain rerun can still execute the previously installed plugin against the new commit and a missing plugin ZIP is neither checked nor used; `--no-build` still inspects the Docker image on every run (exit `2` if missing or platform-mismatched), while a missing plugin ZIP is reported (exit `2`) only when an install is actually needed.

From `packages/kilo-jetbrains/` (the root command above delegates to the same wrapper; package shorthand `bun run e2e:jetbrains -- ...` also works):

```sh
# Force-rebuild the Docker image (the wrapper also builds it on demand; --no-build skips image/ZIP builds)
bun script/managed-policy/docker/run.ts build

# Install the built ZIP (builds the plugin ZIP on demand unless --no-build or --kilo-zip is passed)
bun script/managed-policy/docker/run.ts install
bun script/managed-policy/docker/run.ts install --kilo-zip build/distributions/kilo.jetbrains-<version>.zip
bun script/managed-policy/docker/run.ts install --core-archive /path/kilo-linux-arm64.tar.gz

# Consent bootstrap through the wrapper
bun script/managed-policy/docker/run.ts consent --accept-consent --timeout 10
bun script/managed-policy/docker/run.ts consent --accept-consent --license-file /host/license.key

# Manual first-run desktop (noVNC on 127.0.0.1:6080 unless --vnc-port is set)
bun script/managed-policy/docker/run.ts desktop
bun script/managed-policy/docker/run.ts desktop --timeout 60

# Matrix (fresh volumes auto-install; --accept-consent seeds consent first)
bun script/managed-policy/docker/run.ts matrix --accept-consent -- CFG-01-
bun script/managed-policy/docker/run.ts matrix -- CFG-01- RL-01- BIN-04-ask
bun script/managed-policy/docker/run.ts matrix --list

# Installed versions and digests
bun script/managed-policy/docker/run.ts evidence

# Shell inside the lab container
bun script/managed-policy/docker/run.ts shell
```

`consent`, `desktop`, `matrix` and `shell` publish noVNC on the configured loopback host port (`--vnc-port`, default `6080`) mapped to container port `6080`; websockify listens on `${KILO_LAB_VNC_BIND:-0.0.0.0}:6080` inside the container so Docker port mapping works, while Xvnc stays loopback-only. The wrapper logs the host noVNC URL and container logs use the same host port (`KILO_LAB_VNC_HOST_PORT`). MCP Steroid binds container loopback `127.0.0.1:6315`, so publishing `-p 127.0.0.1:6315:6315` from Docker cannot reach it; use `docker exec` inside the container, or run the container with host networking on Linux (and keep any host publication on `127.0.0.1`). Because host networking bypasses Docker's loopback-only port publication, pass `-e KILO_LAB_VNC_BIND=127.0.0.1` to raw `docker run --network host` (exporting it on the host does not pass it into the container; the wrapper does not forward it and has no host-network option) or set `KILO_LAB_VNC_BIND=127.0.0.1` with compose (`compose.yaml` forwards it) so unauthenticated noVNC remains loopback-only. Under host networking websockify still listens on fixed container port `6080`; `KILO_LAB_VNC_PORT` only changes the Docker `-p` mapping and logged host URL, so use `http://127.0.0.1:6080/vnc.html?autoconnect=true&resize=off` for host networking instead of relying on `KILO_LAB_VNC_PORT`. The `0.0.0.0` default is required for container-side Docker `-p` mappings. The loopback lab channel is internal on `127.0.0.1:6335`. The worktree is mounted read-only at `/work`; only `packages/kilo-jetbrains/.artifacts` (or `--artifacts`) is mounted read-write. The state volume, worktree mount, artifact ownership and existing `KILO_LAB_IMAGE`, `KILO_LAB_STATE_VOLUME`, `KILO_LAB_ARTIFACTS_DIR` and `KILO_LAB_PLATFORM` environment variables are preserved; `--timeout`/`KILO_LAB_VNC_FALLBACK_TIMEOUT` and `--license-file`/`KILO_LAB_LICENSE_FILE` are forwarded by the wrapper (the licence file is mounted read-only at `/input/license.key` and never logged). On rootful daemons the container runs as image `ideuser` (`1000:1000`); on rootless daemons the shared runner omits `--user` so artifacts remain host-owned through userns mapping.

Compose equivalent (run from `packages/kilo-jetbrains/`; create `.artifacts` first; set `KILO_LAB_VNC_PORT` to change the loopback host port; the repository mount is read-only and only that directory is writable):

```sh
mkdir -p .artifacts
docker compose -f script/managed-policy/docker/compose.yaml run --rm lab install --kilo-zip /work/packages/kilo-jetbrains/build/distributions/kilo.jetbrains-<version>.zip
docker compose -f script/managed-policy/docker/compose.yaml run --rm --service-ports lab desktop
docker compose -f script/managed-policy/docker/compose.yaml run --rm --service-ports lab matrix
KILO_LAB_VNC_PORT=6081 docker compose -f script/managed-policy/docker/compose.yaml run --rm --service-ports lab matrix
```

Native `linux/arm64` is used on Apple Silicon and native `linux/amd64` on x64 hosts. Override with `--platform linux/amd64` (or `KILO_LAB_PLATFORM=linux/amd64`) only if a Rosetta/emulated build is required.

## Lab behavior and capture flags

- The lab plugin starts a serialized HTTP/1.1 server on `127.0.0.1:6335` from a project startup
  activity. `ready` verifies `KILO_CLI_UTS_ENVIRONMENT=development`, a loopback dev issuer,
  `cli.pinned=true`, that the Core child process is the verified cache binary from
  `KILO_LAB_BINARY`, that health reports the pinned CLI version, and that the workspace is ready.
- The real `Kilo Code` tool window is shown at a fixed 600px width with the Project tool window
  hidden. Settings screenshots use the standard modal Settings dialog. `-Duser.home=/state/home`
  keeps Java preferences in the state volume.
- Each scenario session gets its own temporary `HOME`/`XDG_*`/workspace with the fixture's file
  backend account store and a verified Core cache. It also receives the propagated consent state
  (`consentOptions` under `XDG_DATA_HOME/JetBrains/consentOptions` and Java EULA prefs under
  `HOME/.java`) plus a session-local `idea.vmoptions` with `-Duser.home=<session home>`. An unrelated
  `gh` stub is placed first in session `PATH` only so the IDE's GitHub-worktree integration reports
  available and does not cover the policy screenshots with a missing-CLI balloon.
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
- Exit codes follow the shared managed-policy contract: `0` when every selected case is passed/not_applicable and cleanup is clean, `1` when any case is failed/unavailable/blocked/not_run or Docker is unavailable/build/cleanup fails, `2` usage/setup error (invalid option, unknown selector, missing `--no-build` input), `3` JetBrains consent required or an unsupported/unclear first-run dialog was detected, `130` interrupted with container cleanup. Baseline recorded with Core 7.11.3 for the 106-case Bash matrix: 100 PASS, 4 UNAVAILABLE (`browser_open`, `notebook_read`, `cron_list`, `agent_manager`), 2 NOT_APPLICABLE (`list`, `todoread`); zsh 11 PASS. Refresh this baseline after JetBrains CLI pin changes. All selected cases still run and are recorded; the process exits `1` afterward when any case is FAIL or UNAVAILABLE. Cleanup runs on SIGINT/SIGTERM (IDE SIGTERM then SIGKILL, Core child cleanup, Xvnc/Openbox/websockify stop) and the shared runner removes the named container. On consent-required or unsupported-dialog exit `3`, Xvnc/noVNC (and the dialog when available) stay up for the `--timeout` fallback window before cleanup.

## Artifacts

Raw artifacts stay gitignored under `packages/kilo-jetbrains/.artifacts/policy-<id>/` (or `--artifacts`):

- `report.json`: normalized managed-policy report (`schemaVersion: 1`, `client: "jetbrains"`, `commit`, `platform`, `provenance.versions`/`digests`, `selector`, normalized `counts`, normalized `cases`, `artifacts` directory/report/screenshot/log paths, and `cleanup`). Matrix details are preserved: legacy top-level `mode`, evidence fields, `ide`, `shell`, `legacyCounts`, and each case's `title`, `shots`, `detail`, request/tool/MCP/revision counters alongside normalized `status`/`screenshots`. Artifact paths are mapped to host paths when invoked through the wrapper. Consent-required matrix runs write a valid report in `policy-*/report.json` with blocked cases (and no sessions started), and setup failures finalize the report with failed cleanup/error details.
- `img/<name>.png`: 1440x900 full-display originals; names match the M1 report naming plus `-zsh` only when copied for the task-board zsh section.
- `logs/<session>.log`: IDE launcher/stdout log for the session.
- `first-run.png` / `ide-timeout.png`: captured when a session blocks on a first-run dialog or fails to open a project.
- `/state/consent.json` and `/state/consent/*.png`: explicit consent marker (IDEA version/build/sha, allowlisted decisions, timestamp) and evidence screenshots tied to that IDEA identity. Blocked matrix consent paths also copy the latest screenshot to `.artifacts/first-run.png`.

The rendered task-board document and its selected `img/` files live in the task-board repository, not in the worktree.
