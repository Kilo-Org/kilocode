# Agent Manager v1 -> v2 port: working plan

> Historical plan: its map commands, cell counts and disposition edits refer to the [archived migration map](https://github.com/marius-kilocode/v2-migration-map) and are no longer steps in this repository.

Read this first after a compaction. Companion files in .kilo/plans/:
- `agent-manager-v2-ledger.md`: per-file ledger (copied / adapted / rewritten / removed) and decisions log.
- `agent-manager-v2-conventions.md`: rules, seam API, API and event mapping tables that the subagents followed.
- v1 read-only extract: `/var/folders/6c/3j3r25ds6pd1dw3nlrfnvv280000gp/T/kilo/v1/packages/kilo-vscode` of v1 (`main`). Never edit. Also `git show main:<path>`.

Plans folder: `.kilo/plans/` in the worktree (kept up to date; temp copies are stale).

## Where things are

- Worktree: `/Users/marius/Documents/git/kilocode/.kilo/worktrees/stupendous-borogovia`
- Branch: `am-v2-seam` (the name `agent-manager-v2` is checked out by another busy session `carnelian-pram`; do not touch it).
- Base: `origin/v2` at `6c56b5d0ecb`. Not merged since. Merge `origin/v2` before the first push.
- Commits (local only, nothing pushed, no PR yet):
  - `c8cf64839a0` seam + copied independent modules (checkpoint)
  - `4a2bba7c1b7` orchestration and branch name plugins (checkpoint)
  - About 190 files uncommitted on top: terminals, diff/review, PR UI, orchestration host, provider host, webview app, integration fixes.
- Task prompt is the source of truth (scope, decisions, definition of done, ship rules). Plan doc from research: `/Users/marius/Documents/git/kilocode/.kilo/worktrees/capricious-sprout/.kilo/plans/agent-manager-v2-port.md` (the prompt wins).

## Architecture (done)

Host (extension, Node):
- `src/agent-manager/connection.ts`: one client per server start, one event stream with reconnect, `onEvent(listener, filter)`, `located()`, `view(ids)` -> `session.view` for presence, `server()` url+auth.
- `src/agent-manager/panel.ts`: panel host over shared `wire()` in `src/chat.ts` (view `agentManager`, bundle `dist/agent-manager.js`, ready queue, reveal keeps column).
- `src/shutdown.ts`: `deactivate` interrupts `session.active()` sessions before `server.stop()` (3 s cap).
- `AgentManagerProvider.ts` (1048 lines) split into `provider-messages.ts`, `provider-state.ts`, `provider-api.ts`, `provider-hosts.ts`, `provider-session.ts`, `provider-lifecycle.ts`, `provider-multi-version.ts`.
- Terminals: `terminal-manager.ts`, `terminal-routing.ts`, `ScriptTerminalManager.ts`, `script-terminal-runtime.ts`, `pty-cleanup.ts` (teardown = `client.debug.location.evict`), `pty-relay.ts` (host relays the PTY WebSocket with `ws`, because the server rejects `vscode-webview://` origins; webview uses `terminal/socket.ts`).
- Diff: `src/diff/SourceController.ts`, `src/diff/sources/*`, `src/diff/context.ts`, `worktree-diff-controller.ts`.
- Orchestration: `orchestration-bridge.ts`, `orchestration-domain.ts`, `orchestration-setup.ts`, `tool-start.ts`, `tool-project.ts` over RPC `kilocode.agent-manager`.
- Storage: state file `<root>/.kilo2/agent-manager.json` (`STATE_DIR` in `constants.ts` from `KiloConfigFiles.directories[0]`), one-time read-only import of `.kilo/agent-manager.json`, `version: 1`. Git exclude now includes `.kilo2/agent-manager.json`.
- Settings `kilo-code.v2.agentManager.{autoBranchNaming,branchPrefix,worktreePool,terminalButtonDestination,pushFixes}` + `kilo-code.v2.showShortcutHints`, all in `KILO_SETTING_KEYS`. `chat.ts` lets the AM view write `showTaskTimeline` and `agentManager.pushFixes`.
- `extension.ts`: provider, serializer, 34 commands incl. `openInNewWindow`, shutdown.
- Build guard in `script/build.ts`: fail when `dist/extension.js` contains `import.meta` (a dynamic `import()` in the provider caused activation failure; fixed by static import).

Server (Kilo plugins, rung 1, no shared upstream edits):
- `packages/schema/src/kilocode/{agent-manager,branch-name}.ts`, `packages/kilo-plugin/src/{agent-manager,branch-name}/*`, registered in `KiloPlugins` with `kilo_port(agent-manager:648a508ad347)`.
- `kilocode.agent-manager`: list/reply/reject/removeSnapshot, events start/requested/cancelled; tool hook guards patch/edit/write on `.kilo2/` and `.kilo/agent-manager.json`; permission evaluate hook.
- Tests: kilo-plugin (agent-manager-*, branch-name, snapshot), kilo-cli `agent-manager-rpc.test.ts`, `agent-manager-metadata.test.ts`.

Webview:
- `webview-ui/agent-manager/v2/panel-data.ts` (one stream, per-directory `createData` stores, retain/release), `v2/sessions.ts`, `v2/activity.ts`, `v2/vscode.ts` + JSX-free `v2/bridge.ts`.
- `webview-ui/src/v2/scope.ts` (`createV2Scope`, JSX-free), `client.tsx`, `shell.tsx` (`WebviewShell`, shared by sidebar and AM), `session-view.tsx` (extracted from chat.tsx; props `speech`, `onAppendReady`, `onPreviewEdit`, `replace`), `history.tsx` `SessionList` generalized (`sessions`, `store`, `rowActions`), `permission.tsx` preview button, `prompt.tsx` optional speech + append hook.
- App split: `AgentManagerApp.tsx` (2244 lines, under 3000 limit), `app-session.ts`, `app-directories.ts`, `app-messages.ts`, `app-keys.ts`, `app-tabs.ts`, `dialog-commands.ts`, `dialog-attachments.ts`, `HistoryView.tsx`.
- AM entry `webview-ui/agent-manager/index.tsx` imports `@kilocode/kilo-ui/styles` and `../src/styles/chat.css`.
- Restored missing kilo-ui components from v1 `packages/ui`: `kilo-ui-base/src/components/{radio-group,resize-handle,avatar,hover-card}.tsx` + kilo-ui re-export wrappers incl. `dropdown-menu`. `kilo-ui/src/pierre/limits.ts` split out.

## Check status (last run)

- `packages/kilo-vscode`: `bun typecheck` clean, `bun run lint` clean (lint now covers `webview-ui/agent-manager` and `webview-ui/diff-viewer`), `bun test` 3117 pass / 77 skip / 0 fail, `bun run build` ok.
- kilo-plugin, schema, kilo-cli: typecheck + tests passed (agent reports, verified the AM ones myself).
- Not yet run: root `bun run check`, duplication check (`script/check-kilocode-duplication.ts`), architecture check, `check-shared-patches`, `check-opencode-annotations`, `placement.ts --imports`, typecheck of kilo-ui/kilo-ui-base (no script; tsc only shows pre-existing asset-module errors).

## Self-test (in progress)

Harness helper: `source /tmp/am-st.sh` (defines `st`, `W=/tmp/am-st-ws`, `AM=<frame>`, `ev`, `reopen`, `shot`). Session selector `am-v2-st`, workspace `/tmp/am-st-ws` (git repo, branch `main`). Launch visible (`--headless false`) to take screenshots; `reopen` relaunches and finds the AM frame (opener's `frame.match` does not detect it; the local card id is `<projectId>:local`, same as v1).

Passed:
- Extension activates, panel opens, sidebar/project/local card/intro render with full styles (screenshot `/tmp/am-shot2.png`).

Current bug (investigating):
- AM model picker is empty ("No model results"); the sidebar picker in the same window shows 12 models. AM catalog sync (`app-session.ts` and `selectors.tsx` via chatStore) runs on `connected` but the store has no models. Server log not found in backend dir; output channels show nothing. Next: check AM relay requests reach host (panel `handle` returns false for non-`agentManager.` types so `wire()` should relay), check `connection.status()` of the panel store, check the store directory vs request location, compare with sidebar `V2Provider`.

Remaining flows (definition of done), DeepSeek V4.1 Flash `kilo/deepseek/deepseek-v4.1-flash`:
1. Local session prompt; create worktree + session + prompt; multi-version with 2 models.
2. Sections, tabs, pinned tabs, keybindings.
3. Terminal, setup script.
4. Diff + review comment; PR status + merge action on a `gh` test repo.
5. Second project, routing, clone project; continue in worktree; `agent_manager` tool call from a session.
6. Reload window restores state; close panel mid-turn interrupts; move panel to new window stays.
7. Screenshots + short GIF (pr-guidance; demo-start/stop/publish, public repo, privacy check).
Clean up: `st stop-vscode --cleanup true; st stop; rm -rf /tmp/am-st-ws`.

## Open gaps / follow-ups to decide

- App parity gaps reported: NewWorktreeDialog model mention removed, BYOK/data badges dropped in MultiModelSelector, `agentManager.promptSent` (auto branch naming) must be sent by the webview after the first prompt (host ready) - verify and wire.
- `addSessionToWorktree` with `sessionId` (worktree session created from the composer): verify provider handles it (posted to provider agent; confirm in code).
- Orchestration overview shows `retry` as `busy` (session.active has no retry); consider tracking `session.retry.scheduled`.
- DONE: `agent_manager` side-effect approvals follow v1 (exact Always allow sticks, wildcards ask again, unattended denies). See "Agent Manager permissions" below.
- Edit preview: producers are permission dock (edit/write `metadata.files`) and tool card `openDiff/openDiffs`.
- History cloud tab not ported (cloud sessions epic #15306).
- `AgentManagerApp.tsx` 2244 lines (limit 3000 OK; target was ~1200) - acceptable unless reviewers object.
- Test file `test/am-pr-status-bridge.test.ts` has a complexity > 20 function (tests not covered by the metric override; fine).
- Verify no unused copied files / exports (knip-style scan) and no TODO/v1 comments: `grep -rn "TODO\|v1\b\|as in main" packages/kilo-vscode/src/agent-manager packages/kilo-vscode/webview-ui/agent-manager`.

## Progress map (to do before PRs)

- `bun script/upstream/progress.ts --list agent-manager|branch-name|caffeination|presence|worktree|snapshot|vscode`.
- Add dispositions to `migration-tracking/progress/dispositions.json` (`by: am-v2-seam`): agent-manager 11 ported (see ledger), branch-name 2, permission 2, snapshot 3 (cleanup.ts, snapshot-repository-cleanup.test.ts, api POST /kilocode/snapshot/remove), vscode AM cells (most close by name), dropped for excluded epics (indexing, sandbox #15309, browser, telemetry, speech, documents, memory/feedback, attached presence).
- `git add` new files, run generator, then `git checkout HEAD -- $(bun script/upstream/progress.ts --outputs)`. Never commit generated files.

## Ship (after everything is green and self-tested)

- Merge `origin/v2` into the branch, recheck.
- Stack of PRs against `v2` (`gh pr create -R Kilo-Org/kilocode --base v2`, stacked ones target the previous branch), titles `feat(vscode): ...`, body per pr-guidance + `## Placement`, `## Progress map`, `## Proof` (v1 vs v2 screenshots), excluded epics with reasons, `Part of #15315`:
  1. seam, panel, build, contributions, worktrees and sessions
  2. multi-project
  3. terminals and scripts
  4. diff, review and PR
  5. orchestration tool and plugins
  6. extras (caffeination, branch name, intro, shortcuts)
  If a split cannot stand alone, merge PRs (one PR allowed). Splitting needs per-PR build + CI green.
- Short branch names (<= 3 words, hyphens). No AI attribution, no em dashes, do not merge. Check CI once, then at most every 7 min (schedule_wakeup).
- Final answer: PR URLs in order, parity checklist, test results, follow-ups for excluded epics.
- server log: /tmp/am-st-user/User/globalStorage/kilocode.kilo-code-v2/profile/data/kilo2/log/opencode-local.log
- FOLLOW-UP: tracked session missing on the server (state file from another profile/DB) shows raw "Session not found: ses_..." in the AM view and binds the composer to it. Check v1 handling (state-recovery / prune) and match.
- FOLLOW-UP: reused user-dir restore: AM panel restored but not visible in main window after relaunch; verify "Reload window" flow explicitly.

## Self-test log (2026-11-03)
- PASS local session prompt (Grep tool, answer 1.2.3).
- PASS quick worktree create (dirt-plough), edit in worktree only, stats +1 -1, session title on card and tab.
- PASS New Worktree dialog: compare 2 models -> 2 worktrees, grouped "2 versions", each right model and answer.
- FIXED: sessionsLoaded never set (dialog would not open); local tab lost after first prompt (v1 parentID null vs v2 undefined); intro covered transcript; duplicate sessions across stores; selectionActivated adapter passed projectId as worktreeId.
- Composer parity with sidebar: speech (provider mounted in AM, dialog has voice), auto-approve and expanded picker sync across views, keybindings + webviewActiveChanged pushed to panel, cycle agent commands target AM when active, dialog default model = agent model then server default.
- Harness note: keypresses do not reach VS Code keybindings from webviews; use run-command.
- Chat view title buttons follow v1 order: new session, history, Agent Manager, profile, settings.
- Sidebar button order verified against v1 for every Agent Manager sidebar group (header icons, project row, worktree/session rows, footer, tab bar, side panel strip, terminal destination); AM components are order-identical to v1. Chat view title order guarded by test/chat-view-title-order.test.ts.
- Verified all Agent Manager webview button groups against v1 source (sidebar header, project row, cards, footer, tab bar, inspector strip, session header, composer, dialogs, intro, PR and subagent panels): order matches v1. v1-only buttons that v2 lacks: transcript search in the session header, documents, browser, sandbox, indexing, marketplace.
- Keyboard shortcuts: map extracted from the extension manifest, not hardcoded. `format-keybinding` now reads v2 command ids (`kilo-code.v2.agentManager.*`, cycle commands, settings search); the side-terminal `when` context key is v2's. Verified live: keybindings.json overrides change the popup rows, deleting the file restores defaults, no reload needed. Terminal destination setting key also corrected to `kilo-code.v2.agentManager.terminalButtonDestination`. Tests: test/agent-manager-keybindings.test.ts.

## v1 parity review (2026-11-03, second pass)
- Component footprint: every v1 agent-manager webview file exists in v2 and is byte-identical except deliberate diffs (see below). Tooltip, aria-label and title lines match v1 for all shared files.
- i18n: all `agentManager.*` labels used by the port exist in en. Four v2-only AM strings (history title/back, sidebar/inspector resize) are translated in all 20 locales; test/agent-manager-i18n.test.ts keeps every locale at the same key set as en.
- Live hover check: search, keyboard shortcuts, new worktree, advanced options, tab close, toggle diff, run script, terminal, terminal destination, compare models all show text and bindings. Buttons without tooltips in v2 (advanced chevron, history, settings, new-tab chevron, run options) also have only aria-labels in v1, so they match.
- Deliberate diffs: sandbox button, documents/browser panels, data/BYOK model badges, sandbox tooltip. Excluded by scope or missing in the v2 model API.
- Removed the unused `agentManagerKeybindings` export (v1 used it for the sidebar shortcut context, which v2 does not port).
- Open gaps: `/goal` two-step composition in the New Worktree dialog needs the shared goal UI, which does not exist anywhere in v2 yet; after relaunch with a reused profile a lone New Session draft can stay selected while the previous transcript remains visible.

## Button audit (2026-11-03)
- Show History crashed: SessionList demanded a V2 scope the panel does not mount. Fix: useV2Optional in client.tsx, optional store/items guards in history.tsx. Verified: 5 rows, rename input, back.
- Project settings gear: `openSettingsPanel` was dropped because panel.ts forwarded only `agentManager.*`. Routed to the provider. Verified: Settings panel opens.
- Remaining gap: v2 Settings has no `agentManager` tab, so the gear lands on Models. Port v1 Agent Manager settings (autoBranchNaming, branchPrefix, worktreePool, terminalButtonDestination, pushFixes, default base branch).
- Not rendered because their epics are excluded: browser and documents toggles (stubs pass false).
- Copy response (clipboard), caffeination, shortcuts, search, sections create/rename/delete, new project dialog, new tab, tab options, terminal, diff toggle all verified live.
- Full suite: 3047 pass, 2 fail in agent-manager-terminal-* source-text tests from the concurrent terminal socket change, unrelated to these edits.

## Agent Manager permissions (fixed 2026-11-03)
- v1 (`packages/opencode/src/permission/index.ts` resolve + `kilocode/permission/agent-manager.ts`) hardened configured and saved rules separately: `prompt`, `stop`, `move`, `answer` needed an exact allow; a broad, global or saved wildcard allow asked again; an exact Always allow stuck. Always rules went to global config; the composer auto-approve replied "once" to everything except sandbox escalation (v2 matches that).
- v2 before the fix: the hook rebuilt agent + session rules only, so an exact Always allow for a side effect asked again every time, and unattended rules could settle a hardened ask.
- Fix: rung 3 seam, `rules` + `unattended` on the permission evaluate hook (`packages/core/src/permission.ts`, `packages/plugin/src/effect/permission.ts`, `shared-patches.json`). `packages/kilo-plugin/src/agent-manager/permission.ts` hardens on the event rules (an exact allow after the last matching ask or deny decides), and denies an unapproved side effect in unattended work.
- Tests: `packages/kilo-plugin/test/agent-manager-permission.test.ts`, the v1 cases plus integration through the core permission service; the three integration cases fail without the seam.
- Cross-session behavior (v2 infra): permission rules are read live on every check. Config reloads agents (100 ms debounce). Saved rules are project scoped by git origin, so all worktrees and clones of the same remote share them. Always allow also settles requests of other sessions in the same location that the new rule now covers (v1 drained covered requests the same way). Pinned session models resolve against the live catalog each step; sessions without a model re-resolve the current agent or default model. Session permissions and model switches stay per session.
- Differences kept by design: saved rules live in the project database, not global config, so they do not show in the settings permission editor.

## v2 parity audit (8 read-only agents, 2026-11-03)
Blockers found:
- Host never sends `agentManager.projectSessions`; project/worktree session lists, counts, mentions and orchestration live-session checks are empty.
- `agent_manager` tool drops `model`/`variant` for worktree sessions; tool-started worktrees run the default model.
- Composer draft text is one signal per `PromptInput` and `SessionView` is keyed by store, so drafts and stray sends follow the wrong tab.
- Terminal-targeted review comments are dropped, and `onSendClick`/`onSendAll` append while the review controller also sends, so prompts are duplicated.
- Auto-approve sweeps only the selected directory store; background worktrees stay blocked.
- `PRStatusPoller.setActiveWorktreeId` has no caller, so PR data polls only every 2 minutes and not on worktree switch.
- Intro dismissal loses the shared welcome, recent sessions and shortcut hints because `intro.fallback` is unused.
Other confirmed gaps: continueInWorktree unreachable (panel drops the unprefixed message), fork/promotion handoff synthetic lacks `resume:false`, update-from-base and PR conflict fix lose the session, AM chat has no fork action, worktree mentions/drag unwired, display settings never requested in the panel, focusPrompt guards missing, unmanaged sessions read the root store, cycle agent hits the hidden session while the dialog is open, PTY relay sockets leak on reload, PTY initial size applied late, `kilo-code.v2.diff.renderMarkdown` unregistered, settings watcherExclude and Problems unbind missing, shortcutHints row missing, sidebar permission preview has no consumer, readOnly and openFile sessionId missing, Agent Manager settings tab not ported (issues #15734/#15735 cover documents/browser only).
Dead code to remove or wire: tool-project.ts, discardWorktree, closeTerminal, requestTerminalContext, clearSession/openFile/previewImage types, intro.fallback, model-picker global state, turn diff source, embedded terminal resolver.
- Manifest audit delta: `kilo-code.v2.showTaskTimeline` default changed from true (v1) to false, so the task timeline is hidden for users who never set it. Settings rows table confirmed; i18n parity verified (21 locales, 513 keys).
- Relaunch restore fixed (2026-11-03): the tab reconcile now moves the shown session to the next remaining tab when it drops the current one (no draft tab next to a foreign transcript), and SessionView hands a session the server does not have to `onMissing`, so the Agent Manager closes that tab instead of showing "Session not found". Self-tested: active session turned into a child session, and active sessions deleted from the database, then relaunch. Still as v1: onMount adds a "New Session" draft before the persisted local tabs arrive.

## Blockers fixed (2026-11-03, 8 agents)
All eight audit blockers are fixed on `am-v2-seam`, each with a before/after PR comment:
- B1 project session catalog: https://github.com/Kilo-Org/kilocode/pull/15737#issuecomment-6600909685
- B2 tool model/variant: https://github.com/Kilo-Org/kilocode/pull/15737#issuecomment-6600762353
- B3 per-tab drafts: https://github.com/Kilo-Org/kilocode/pull/15737#issuecomment-6601076896
- B4 review sends and terminal destination: https://github.com/Kilo-Org/kilocode/pull/15737#issuecomment-6600723450
- B5 host-side auto-approve: https://github.com/Kilo-Org/kilocode/pull/15737#issuecomment-6600779677
- B6 PR poller active worktree: https://github.com/Kilo-Org/kilocode/pull/15737#issuecomment-6600690956
- B7 intro dismissed state: https://github.com/Kilo-Org/kilocode/pull/15737#issuecomment-6601007223
- B8 Agent Manager settings tab: https://github.com/Kilo-Org/kilocode/pull/15737#issuecomment-6601005930
Also fixed: unbound `p.log` in provider-state (failed session listing threw).
Checks: package tests 3111 pass / 79 skip / 0 fail; typecheck and lint clean; `bun run check` 30/30 tasks.
Remaining from the audit: the 22 serious gaps and the medium/low items (see agent-manager-v2-audit.md), plus dead-code cleanup.

## Full retest on the self-test harness (2026-11-03)
Built at HEAD plus B1's review fixes and ran session `am-v2-st` on `/tmp/am-st-ws`.
- Restore after window reload and full relaunch: 5 project cards, session tabs and transcripts restored; no console errors.
- B1: live `agentManager.projectSessions` pushes (10 sessions, v2 shape) on session create.
- B3: two real tabs and two pending tabs in one worktree keep independent drafts; switching restores each.
- B4: diff panel and review surface render; B4's own live run already covered one prompt block and one terminal paste.
- B5: with the AM panel closed and auto-approve on, a sidebar shell permission was approved by the host and the command ran (`AUTO_APPROVE_CLOSED_OK`), no permission dock.
- B7: dismiss shows welcome, RECENT, hints and reopen; reopen restores the intro; dismissal survived reload and relaunch.
- B8: gear opens Agent Manager settings with rows and the project preselected; `autoBranchNaming=false` persisted to settings.json and survived a reload; restored to true.
- History opens (9 rows), back works; New Worktree dialog opens and closes; side terminal opens; search opens with focus.
- Watch item: the first intro dismiss followed by a reload showed the intro again; the repeat sequence persisted. Possible race in the intro global state write or restore.
- Final checks: 3115 pass, 79 skip, 0 fail; typecheck and lint clean; `bun run check` 30/30.
