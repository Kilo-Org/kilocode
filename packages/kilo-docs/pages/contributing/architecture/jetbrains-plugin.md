---
title: "JetBrains Plugin Architecture"
description: "Architecture of the Kilo JetBrains split-mode plugin"
---

# JetBrains Plugin Architecture

The JetBrains plugin (`packages/kilo-jetbrains/`) is a split-mode Swing client of [Kilo CLI runtime](/docs/contributing/architecture/cli-runtime). Frontend module renders IDE UI. Backend module owns project-local logic and one bundled `kilo serve` server. Shared module defines cross-process RPC contracts and serializable payloads.

{% callout type="info" title="Scope" %}
This page describes repository-defined plugin architecture and development checks. It does not claim Marketplace rollout state or remote-host deployment configuration.
{% /callout %}

## Split-mode modules

[CLI Runtime](/docs/contributing/architecture/cli-runtime) defines shared local-server authentication, directory routing, provider routing, persistence, and SSE contracts. This page starts at JetBrains client boundary.

| Module | Runs where | Responsibility |
|---|---|---|
| `shared` | Frontend and backend | `@Rpc` interfaces, `RemoteApi<Unit>` contracts, serializable DTOs, shared logging helpers |
| `frontend` | JetBrains frontend | Swing UI, typing assistance, latency-sensitive client work, backend RPC calls |
| `backend` | JetBrains backend | Project model, analysis, CLI extraction and process lifecycle, HTTP/SSE, workspace state, RPC implementations |

In monolithic IDE mode, all modules load in one process and RPC calls remain in-process suspend calls. In remote development, frontend and backend can run in separate processes. Payloads crossing boundary use `kotlinx.serialization`.

```mermaid
flowchart LR
  subgraph frontend ["JetBrains frontend"]
    swing["Swing UI"]
    rpcClient["RPC clients"]
  end

  subgraph backend ["JetBrains backend"]
    rpcImpl["RPC providers"]
    app["Backend app service"]
    conn["KiloConnectionService"]
    workspaces["Directory workspace cache"]
    cli["Extracted kilo serve --port 0"]
  end

  runtime["Kilo CLI runtime"]

  swing --> rpcClient --> rpcImpl --> app
  app --> conn --> cli --> runtime
  app --> workspaces --> cli
```

## Frontend-to-backend RPC

Shared RPC surfaces separate app, workspace, session, and migration behavior.

| Contract | Scope | Examples |
|---|---|---|
| `KiloAppRpcApi` | Application | Connect, state flow, health, retry, restart, reinstall, model state, profile, login, telemetry |
| `KiloWorkspaceRpcApi` | Directory | Resolve real backend project directory, workspace state flow, reload, file lookup, open file |
| `KiloSessionRpcApi` | Session and directory | Create/list sessions, prompt, stream events, permission and question replies, config update |
| `KiloMigrationRpcApi` | Legacy migration | Detect, run, and observe migration state |

Frontend calls RPC from coroutines, not Event Dispatch Thread (EDT). Swing creation, mutation, and access remain on EDT. Long-lived RPC calls and flows should use JetBrains durable patterns so UI can survive reconnect and backend restart.

## Bundled CLI lifecycle

Release builds pin the CLI version and download it at runtime by default (`kilo.cli.pinned=true`, `kilo.cli.bundled=false`). A separate bundled build (`-Pkilo.cli.bundled=true`) embeds the pinned platform archives as a `kilo-cli.zip` resource in the plugin JAR for offline extraction, while local development builds (`-Pkilo.cli.pinned=false`) stage the local repo CLI as `kilo-cli.zip`.

When an embedded `kilo-cli.zip` resource is present, the backend extracts it into a version- and platform-scoped directory under the IntelliJ system path:

```text
<PathManager.getSystemPath()>/kilo/repo-cli/<cli-version>/<platform>/bin/kilo
<PathManager.getSystemPath()>/kilo/repo-cli/<cli-version>/<platform>/bin/kilo.exe   # Windows
```

`<platform>` combines OS and CPU architecture, such as `darwin-arm64` or `linux-x64`. Extraction writes a `.complete` marker next to the platform directory. The cached binary is reused only when both the executable and the `.complete` marker exist; the reinstall flow can force re-extraction even when the cache is complete. Extraction also prunes stale version directories under `kilo/repo-cli/`.

When no embedded archive is available (the default release build), the downloader uses the pinned CLI cache under `<PathManager.getSystemPath()>/kilo/cli/<cli-version>/<platform>/bin/kilo` (`kilo.exe` on Windows), verifies the archive SHA-256, and records the digest in its `.complete` marker. The cache is reused only when both the executable and a valid `.complete` digest marker exist; the reinstall flow can force re-download even when the cache is complete, and successful resolution prunes stale cached versions under `kilo/cli/`.

This editor-owned child is separate from detached local daemon managed by `kilo daemon`.

| Area | Behavior |
|---|---|
| Spawn | Runs resolved binary as `kilo serve --port 0` |
| Port | CLI server prefers `4096`, then asks OS for free port; backend reads listening line from stdout |
| Authentication | Generates random 32-byte hex password and passes `KILO_SERVER_PASSWORD`; username defaults to `kilo` |
| Environment | Sets JetBrains client/platform/version metadata, `KILO_ENABLE_QUESTION_TOOL=true`, managed-account capability, pinned channel DB override (`KILO_DISABLE_CHANNEL_DB=true` for pinned builds), parent PID watchdog (`KILO_PARENT_PID`), Claude Code disable flag unless compatibility is enabled, and telemetry off in dev mode (production inherits environment telemetry); does not inject permission config, so edit/bash ask defaults come from the CLI's client-keyed defaults |
| Ownership | Backend app service owns CLI manager and connection lifecycle |
| Shutdown | Kills process descendants, then process; uses forced termination after timeout when needed |

## Generated Kotlin client

JetBrains backend does not consume checked-in JavaScript SDK. Gradle owns build-local client flow:

1. Generate CLI OpenAPI into backend build directory.
2. Normalize spec for Kotlin generation.
3. Run OpenAPI Kotlin generator with `jvm-okhttp4` library.
4. Compile generated Kotlin source with backend.

Generated `DefaultApi` handles typed CLI endpoint calls. Selected paths use raw HTTP when generated client shape is unsuitable for specific request behavior.

## Connection and recovery

Backend connection service uses bundled OkHttp clients and `/global/event` SSE.

| Signal or path | Behavior |
|---|---|
| API client | No call/read timeout for generated API and SSE |
| App-load client | Bounded timeout for startup requests |
| Health client | 3 second timeout for `/global/health` polling |
| SSE | OkHttp EventSource connects to `/global/event` |
| Heartbeat | Server emits every 10 seconds; watcher reconnects after 15 seconds without event |
| Health poll | Runs every 10 seconds and forces reconnect on failure |
| SSE failure | Waits 250 ms, reconnects stream if process lives, or delegates full backend reconnect |
| Process monitor | On child exit, clears process state, reports error, and schedules reconnect |

## Workspace routing

Backend workspace manager caches workspace clients by directory path. Root project and worktree are same routing shape: worktree is alternate directory key. First lookup creates workspace object and starts load; disconnect clears cache.

This mirrors CLI `InstanceStore`: directory remains isolation key while one editor-owned `kilo serve` process serves multiple workspace contexts.

## Remote development constraints

Split mode changes path and UI assumptions:

| Constraint | Rule |
|---|---|
| Project path | Frontend base path can be synthetic; resolve real project directory through backend RPC before CLI calls |
| UI toolkit | Use Swing and IntelliJ platform components; do not use JCEF because it does not work for remote split-mode host arrangement |
| RPC traffic | Debounce UI events, batch requests, cache results, and page large payloads |
| First paint | Render empty state promptly and fill backend data progressively |
| Blocking I/O | Keep in backend/background context; switch to `Dispatchers.IO` inside callee |

## Development checks

JetBrains Kotlin toolchain is Java 21. Gradle commands report missing or incompatible Java clearly; check Java only when diagnosing that failure mode.

| Check | Command from `packages/kilo-jetbrains/` |
|---|---|
| Typecheck | `./gradlew typecheck` |
| Tests | `./gradlew test` |
| Full plugin build | `bun run build` |
| Gradle plugin assembly with pinned CLI download | `./gradlew buildPlugin` |
| Split-mode sandbox | `./gradlew --no-configuration-cache runIdeSplitMode` |
| Split backend sandbox | `./gradlew --no-configuration-cache runIdeBackend` |
| Monolithic sandbox IDE | `./gradlew runIde` |

Run `Plugin DevKit | Code | Frontend and Backend API Usage` inspection when moving code across split boundary.

## Icon skill

For plugin icon creation, modification, or review, use the `icon-jetbrains` skill at `.kilo/skills/icon-jetbrains/SKILL.md` together with `packages/kilo-jetbrains/AGENTS.md`. The skill covers IntelliJ New UI SVG roles, sizing, palette, dark variants, and icon validation guidance.

## Source map

Paths below are relative to [`Kilo-Org/kilocode`](https://github.com/Kilo-Org/kilocode).

| Concern | Source path |
|---|---|
| Split modules | `packages/kilo-jetbrains/settings.gradle.kts` and module XML descriptors |
| Contributor constraints | `packages/kilo-jetbrains/AGENTS.md` and the `jetbrains-ui`/`jetbrains-session`/`jetbrains-arch`/`jetbrains-dev` skills under `.kilo/skills/` |
| CLI lifecycle | `packages/kilo-jetbrains/backend/src/main/kotlin/ai/kilocode/backend/cli/KiloBackendCliManager.kt` |
| Connection recovery | `packages/kilo-jetbrains/backend/src/main/kotlin/ai/kilocode/backend/app/KiloBackendConnectionService.kt` |
| Workspace cache | `packages/kilo-jetbrains/backend/src/main/kotlin/ai/kilocode/backend/workspace/KiloBackendWorkspaceManager.kt` |
| Kotlin client generation | `packages/kilo-jetbrains/backend/build.gradle.kts` |
| RPC contracts | `packages/kilo-jetbrains/shared/src/main/kotlin/ai/kilocode/rpc/` |

## Related pages

- [Architecture Overview](/docs/contributing/architecture) - local and hosted execution map
- [CLI Runtime](/docs/contributing/architecture/cli-runtime) - shared local-server, routing, persistence, and SSE behavior
- [VS Code Extension](/docs/contributing/architecture/vscode-extension) - corresponding editor-client architecture for VS Code
- [Development Patterns](/docs/contributing/architecture/development-patterns) - choose code-ownership seam and validation workflow before editing plugin contracts
