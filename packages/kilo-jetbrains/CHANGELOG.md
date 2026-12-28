# Changelog

## 7.10.1

### Patch Changes

- [#17537](https://github.com/Kilo-Org/kilocode/pull/17537) [`9958128`](https://github.com/Kilo-Org/kilocode/commit/99581282253acc0d7b2e87ae1d87164ac9dfc011) - Only show Agent Manager worktree error badges for failures visible in the main session.

## 7.11.0

### Minor Changes

- [#17483](https://github.com/Kilo-Org/kilocode/pull/17483) [`c3746bf`](https://github.com/Kilo-Org/kilocode/commit/c3746bf166ef063e99ecab92611254f13524620e) - Show organization restrictions in JetBrains settings and chat, and require one-time approval for managed tool requests, including after reconnecting.

- [#17266](https://github.com/Kilo-Org/kilocode/pull/17266) [`363e4e1`](https://github.com/Kilo-Org/kilocode/commit/363e4e1e7eebad6a7b2834f735e5c0b8709956f6) Thanks [@fpliger](https://github.com/fpliger)! - Stop Kilo v1 once Kilo v2 has taken over the machine, with a "You've moved to v2, please update" message and a link to the steps for going back to v1.

### Patch Changes

- [#17344](https://github.com/Kilo-Org/kilocode/pull/17344) [`b36972f`](https://github.com/Kilo-Org/kilocode/commit/b36972ffe7524da4ab2bd8461d784e926e84b866) - Let Cloud workspace creation reauthorize a selected organization when its hosted-session access expires.

- [#17327](https://github.com/Kilo-Org/kilocode/pull/17327) [`9487c70`](https://github.com/Kilo-Org/kilocode/commit/9487c70231df0e5e4454296116e680ccb755f4ff) - Expand chat toolbar popups to show all items, cap them at two-thirds of the IDE frame, and hide completed to-do progress when a new prompt starts.

- [#17506](https://github.com/Kilo-Org/kilocode/pull/17506) [`12a37d5`](https://github.com/Kilo-Org/kilocode/commit/12a37d5f8fe4e63721163e5ff5d5ecf3580cd321) - Keep the New Cloud Workspace connection banner visible while loading and when connected, keep the account switcher aligned beside connection messages during loading, warnings, and errors, require an organization to be selected when policy disables personal access before loading profiles or creating workspaces, gate creation until saved profile and additional-repository preferences are applied, remember those preferences for the next workspace, show Cloud workspace startup status as standard progress in the Agent Manager, and style the additional-repositories Reset and Load more actions as toolbar text buttons.

- [#17506](https://github.com/Kilo-Org/kilocode/pull/17506) [`9b12723`](https://github.com/Kilo-Org/kilocode/commit/9b127234d0eaedb6fc621fb4157eeffc4f07f2be) - Show a `public` hint for public repositories in the Cloud workspace repository picker instead of lock icons, and open the active personal or organization profile settings from the Manage profiles link.

- [#17498](https://github.com/Kilo-Org/kilocode/pull/17498) [`c08acc1`](https://github.com/Kilo-Org/kilocode/commit/c08acc16dc941ad73917de07d6f648f2705cfac7) - Show the active to-do title in the JetBrains chat toolbar only while the session is working, so a finished session with unfinished items keeps the progress ring and count without reading as live work.

## 7.9.4

### Patch Changes

- [#17283](https://github.com/Kilo-Org/kilocode/pull/17283) [`37c41e3`](https://github.com/Kilo-Org/kilocode/commit/37c41e33a65578c2d701c3ea176590f606ec2c42) - Move background agents and to-do progress to the chat toolbar and open their details in native IntelliJ popups.

## 7.10.0

### Minor Changes

- [#16879](https://github.com/Kilo-Org/kilocode/pull/16879) [`7f3e8bf`](https://github.com/Kilo-Org/kilocode/commit/7f3e8bf955a6c879fe049ccab0ef2067f529e94c) - Add a Copy Link Address action to the JetBrains chat context menu when right-clicking a Markdown link.

### Patch Changes

- [#16879](https://github.com/Kilo-Org/kilocode/pull/16879) [`7f3e8bf`](https://github.com/Kilo-Org/kilocode/commit/7f3e8bf955a6c879fe049ccab0ef2067f529e94c) - Prevent opening chat links when invoking their context menu.

- [#17219](https://github.com/Kilo-Org/kilocode/pull/17219) [`f7d336c`](https://github.com/Kilo-Org/kilocode/commit/f7d336c342d41f31b7780124d162ce97f0228f67) - Prevent valid managed-account profile metadata from blocking JetBrains plugin startup.

- [#17196](https://github.com/Kilo-Org/kilocode/pull/17196) [`58fc5fb`](https://github.com/Kilo-Org/kilocode/commit/58fc5fb27a6a36487a3d904ebadc6b3b09cf7bd4) - Deleting a worktree in the JetBrains Agent Manager no longer reloads the app or interrupts agents running in other worktrees.

## 7.9.0

### Minor Changes

- [#16701](https://github.com/Kilo-Org/kilocode/pull/16701) [`20edb8b`](https://github.com/Kilo-Org/kilocode/commit/20edb8b4cd2dd326bb2e8bf73be834e1b959b92c) - Select additional GitHub repositories from a searchable badge dropdown when creating an organization Cloud workspace in JetBrains. The project repository stays fixed as the primary. Open Cloud profile management from the same dialog.

- [#16786](https://github.com/Kilo-Org/kilocode/pull/16786) [`877567e`](https://github.com/Kilo-Org/kilocode/commit/877567e5944141d6ca6e1a71dd196b9a26545425) - See a live waveform and stop button while recording a voice prompt, followed by a transcription status. Hover over Stop to see the keyboard shortcut. The voice banner returns after a connection banner clears if recording or transcription is still active.

- [#16560](https://github.com/Kilo-Org/kilocode/pull/16560) [`0dafc32`](https://github.com/Kilo-Org/kilocode/commit/0dafc3233ee9a381f55a6f9ea80205bf6b5ae216) - Run IntelliJ Shell Script and Compound configurations from Agent Manager worktrees. Shell scripts use the Run tool window so you can view output and stop processes without opening the worktree in a new frame.

### Patch Changes

- [#16705](https://github.com/Kilo-Org/kilocode/pull/16705) [`937642e`](https://github.com/Kilo-Org/kilocode/commit/937642e11b41dc62125b94f2b9d5e8e94c0a67a8) - Drop Agent Manager sections and their contents before or after other sections using the entire group as a drop target. Use the IDE's list colors for item count badges.

- [#16700](https://github.com/Kilo-Org/kilocode/pull/16700) [`9dfad30`](https://github.com/Kilo-Org/kilocode/commit/9dfad306050234246400b804a29dd68a0978638c) - Restore Cloud v2 session transcripts in the JetBrains Agent Manager so opening, reloading, streaming, and reconnecting a hosted session fills and updates the transcript instead of dropping its native events.

  Show the same running indicator for Cloud and local workspaces, keep Cloud status badges only during startup in the tree, and hide unavailable or empty Cloud change summaries.

- [#16811](https://github.com/Kilo-Org/kilocode/pull/16811) [`d6b0333`](https://github.com/Kilo-Org/kilocode/commit/d6b03331e68996935056346464c75da0a0f63a71) - Hide count badges on empty Agent Manager sections.

- [#16674](https://github.com/Kilo-Org/kilocode/pull/16674) [`286c1cc`](https://github.com/Kilo-Org/kilocode/commit/286c1cc5963b8c36c1888c6145d5b07bfbb04375) - Show the correct provider when OpenAI and Kilo Gateway offer the same model, and restore the saved provider when reopening a chat.

- [#16800](https://github.com/Kilo-Org/kilocode/pull/16800) [`7b7f85e`](https://github.com/Kilo-Org/kilocode/commit/7b7f85ea37e484c95d582bf790d7478e37d6fc9e) - Restore the solid, theme-aware background on Agent Manager section headers.

## 7.8.32

### Patch Changes

- [#16443](https://github.com/Kilo-Org/kilocode/pull/16443) [`1eb4d10`](https://github.com/Kilo-Org/kilocode/commit/1eb4d10391f5feac464db99ed479dcdc72d51fd7) - Keep the current account visible when the details cannot be loaded right after signing in or switching organization, and show a notice with a Refresh action that retries. The notice stays available while the details are still unavailable, and a read that brings the account clears it. A switch made from the session account switcher reports the same outcome with an action that opens the account settings.

- [#16527](https://github.com/Kilo-Org/kilocode/pull/16527) [`b12e612`](https://github.com/Kilo-Org/kilocode/commit/b12e612bd3ad9c4073ea57caaf0197fad7f98d63) - Show Cloud workspace compute status, such as Active or Sleeping, only in the workspace editor instead of duplicating it in the Agent Manager tree. The status remains available in the tree row tooltip.

- [#16393](https://github.com/Kilo-Org/kilocode/pull/16393) [`3dee754`](https://github.com/Kilo-Org/kilocode/commit/3dee7548532ba622b6aa73f0450b85e063868da0) - Keep Agent Manager working when a worktree listing repeats the primary checkout. Previously the duplicate row could crash the list with "ActiveTree keys must be unique" during a refresh or worktree delete.

- [#16528](https://github.com/Kilo-Org/kilocode/pull/16528) [`4008ac3`](https://github.com/Kilo-Org/kilocode/commit/4008ac3212f9276d8b0cbc777413b7effb925c5f) - Show workspace counts in Agent Manager section headers, match the IDE theme, and drag section headers to reorder them with their contents.

- [#16413](https://github.com/Kilo-Org/kilocode/pull/16413) [`95c4008`](https://github.com/Kilo-Org/kilocode/commit/95c40086f8d301e84965dbd4f211fbee528d65cb) - Report backend fetch failures by resource, HTTP status and response size, and keep user-facing fetch errors short.

- [#16454](https://github.com/Kilo-Org/kilocode/pull/16454) [`f29945c`](https://github.com/Kilo-Org/kilocode/commit/f29945c7c1fe565293430dd53f096c6703dd67ca) - Answering the plan follow-up question with **Start new session** now opens the new session it starts, so the saved plan carries over into it.

- [#16501](https://github.com/Kilo-Org/kilocode/pull/16501) [`e8da38e`](https://github.com/Kilo-Org/kilocode/commit/e8da38e0ef343be28aee234ee2401287005235bd) - Cloud workspace sessions now follow the selected account context: each organization gets its own hosted attachment, and switching organization starts a fresh Cloud session state.

- [#16471](https://github.com/Kilo-Org/kilocode/pull/16471) [`65c1564`](https://github.com/Kilo-Org/kilocode/commit/65c156489431d1eec47ca250d5ab39f2eaea3a58) - Keep a Cloud workspace permission card on Allow once and Reject, because a Cloud workspace stores no per-pattern allow rules.

- [#16416](https://github.com/Kilo-Org/kilocode/pull/16416) [`f708f7b`](https://github.com/Kilo-Org/kilocode/commit/f708f7b69bca55d10e562603574099d6a60df71a) - Legacy custom modes now migrate to the same permission keys the CLI reads: only a command group grants shell commands, a browser group grants the Integrated Browser tool of the VS Code client, an MCP group grants the tools of each migrated server, and a file restriction becomes a wildcard glob that keeps the files it allowed. A migrated mode's MCP grant and the CLI's own MCP tool ids come from one definition, so the grant always names the tools the CLI registers and a server name outside the Basic Multilingual Plane yields the same key in the CLI and the plugin, and the grant covers every server the loader that ran the migration converted rather than only the ones a project file declared. A file restriction that alternates at the top level keeps the files of every alternative. A file restriction made only of digits is reported and asks instead of denying the allowed files, one whose translated arm resolves against the home directory is reported and asks, one that escapes a character the glob cannot carry literally, including backslash, `*` and `?`, is reported and asks, so the migrated rule always means what the legacy pattern meant, a migrated mode in the CLI keeps the default skill permission because no legacy group governs it, the JetBrains migration denies skill and states that in its report, and an MCP group is reported when a skipped store declared a server the migration can grant and that no converted server's permission key covers, even when other servers were migrated, while a disabled entry, a local entry with no command and a remote entry with no url are not reported. An empty alternative matches the empty string. A pattern whose empty alternative is its whole body matches every path; when the alternative sits inside a longer pattern, it matches that pattern's surrounding characters instead. With both anchors the empty alternative is dropped so the alternatives that name a path survive, and a pattern whose every alternative is empty is reported and asks. A mode that lists the same group more than once keeps the narrower rule and reports the repeat in the migration warnings when the rule differs. With auto-approval on and no command lists, the migration grants shell commands and leaves other tools at their defaults. A mode that writes a group with its options in flow style keeps the file restriction that group names, and a group whose options arrive as their own entry asks instead of widening to every file. A single-quoted scalar decodes a doubled quote to one quote, and a `#` after it stays part of the value instead of starting a comment.

- [#16500](https://github.com/Kilo-Org/kilocode/pull/16500) [`a4021da`](https://github.com/Kilo-Org/kilocode/commit/a4021da903445358ce564b1fc99edb2065f22fc2) - Store a migrated provider credential in the shape its provider accepts: the Kilo gateway token keeps the OAuth-shaped envelope the CLI uses for Kilo sign-in, with the organization as the account id, and every other provider stores an api credential. A migrated provider config patch carries its base URL and no secret.

- [#16450](https://github.com/Kilo-Org/kilocode/pull/16450) [`53b73eb`](https://github.com/Kilo-Org/kilocode/commit/53b73eb18b4c5ca1666a2707355a87aa79e70ae1) - Report legacy provider profiles whose provider is unsupported or unrecognised as a migration result, and migrate credentials only for a provider the import can identify.

- [#16406](https://github.com/Kilo-Org/kilocode/pull/16406) [`b686b98`](https://github.com/Kilo-Org/kilocode/commit/b686b987a82c641be6651087dfde973f8e9a7141) - Report when a permission or question answer is not accepted, and keep the card on screen with the answers already given so it can be sent again.

- [#16408](https://github.com/Kilo-Org/kilocode/pull/16408) [`92b19f9`](https://github.com/Kilo-Org/kilocode/commit/92b19f9da9db71d19f372df9f5da7b25680d86fa) - Keep the Kilo Gateway entry managed by the gateway login flow in Provider Settings, and turn a provider back on in every configuration file that lists it as turned off when you enable it.

- [#16393](https://github.com/Kilo-Org/kilocode/pull/16393) [`3dee754`](https://github.com/Kilo-Org/kilocode/commit/3dee7548532ba622b6aa73f0450b85e063868da0) - Keep JetBrains responsive when questions appear or are answered in long conversations by updating only the linked question card instead of rebuilding the transcript.

- [#16393](https://github.com/Kilo-Org/kilocode/pull/16393) [`3dee754`](https://github.com/Kilo-Org/kilocode/commit/3dee7548532ba622b6aa73f0450b85e063868da0) - Reduce JetBrains chat freezes by keeping the transcript footer attached when session state or messages change.

- [#16503](https://github.com/Kilo-Org/kilocode/pull/16503) [`0e6ad52`](https://github.com/Kilo-Org/kilocode/commit/0e6ad52d2a386a4a457fefee1378c839203770e2) - Report when a manual session cleanup cannot switch automatic cleanup back off, and offer a retry from the Checkpoints settings page.

- [#16409](https://github.com/Kilo-Org/kilocode/pull/16409) [`cede8c3`](https://github.com/Kilo-Org/kilocode/commit/cede8c3136eec6ec1cdbf787597e1503c28edf20) - Signing out of Kilo Gateway now also clears Cloud workspace session state, so the IDE returns to a clean signed-out state and the next sign-in starts fresh.

- [#16556](https://github.com/Kilo-Org/kilocode/pull/16556) [`05c9710`](https://github.com/Kilo-Org/kilocode/commit/05c971024306d992e3dea8567695fbb2f51150a5) - Show a clear "signed out" message with a sign-in action when Kilo rejects your login, instead of a generic error. The CLI points to `/connect` and `kilo auth login`. In VS Code, the Sign in button starts login in the Kilo Profile tab. JetBrains opens User Profile and resends your message once you are signed in again.

## 7.9.0

### Minor Changes

- [#16284](https://github.com/Kilo-Org/kilocode/pull/16284) [`e90c8a2`](https://github.com/Kilo-Org/kilocode/commit/e90c8a2f0ae4c7ef42244ed3160b01e0f0120d38) - View saved Cloud workspace changes and published pull request diffs in the native diff editor without a local checkout.

  Use a shared capability-aware menu and badge actions for local and Cloud workspaces in Agent Manager.

  Use the local workspace header for Cloud sessions, with passive saved-change counters and a browser-linked compute status. The Cloud header no longer shows the hourly workspace rate; the status badge links to the session instead.

  Name Cloud diff tabs with the task or branch instead of the internal workspace ID.

### Patch Changes

- [#16293](https://github.com/Kilo-Org/kilocode/pull/16293) [`3f4422d`](https://github.com/Kilo-Org/kilocode/commit/3f4422d1c029512e9abe07fc12f0bf74588e578b) - Respect telemetry settings from `kilo.json` without client-side overrides, and add a switch under Settings > Tools > Kilo Code > Advanced that updates `experimental.openTelemetry` through the CLI core.

## 7.9.0

### Minor Changes

- [#16257](https://github.com/Kilo-Org/kilocode/pull/16257) [`dbfbeb4`](https://github.com/Kilo-Org/kilocode/commit/dbfbeb443b480a936b8259c1bb7e20e7152dd17b) - Show Cloud workspace pull request status in Agent Manager: hosted rows and workspace editor headers now display the PR number, state, review, and check verdicts backed by Cloud, with the same browsable detail as a local worktree pull request.

### Patch Changes

- [#16279](https://github.com/Kilo-Org/kilocode/pull/16279) [`46e4dd4`](https://github.com/Kilo-Org/kilocode/commit/46e4dd47e524d79ddd40c57ad633b13fc6b6bcec) - Reload individual Cloud workspaces and reconnect their session streams from the workspace menu.

- [#16279](https://github.com/Kilo-Org/kilocode/pull/16279) [`46e4dd4`](https://github.com/Kilo-Org/kilocode/commit/46e4dd47e524d79ddd40c57ad633b13fc6b6bcec) - Make failed Cloud turns retryable and avoid treating recoverable setup steps as workspace failures.

- [#16343](https://github.com/Kilo-Org/kilocode/pull/16343) [`00a5d30`](https://github.com/Kilo-Org/kilocode/commit/00a5d30cf76f2a826bdfb305fea631beb9d2ce76) - Keep Agent Manager sections collapsed when their contents change, skip pull request polling for hidden worktrees unless their editor is visible, and underline the selected section.

- [#16241](https://github.com/Kilo-Org/kilocode/pull/16241) [`37d6024`](https://github.com/Kilo-Org/kilocode/commit/37d602483c338cba749fd68b9e4be2c61554bb82) - Show a recording badge on the prompt dictation button so it is visible that the microphone is recording instead of looking idle.

- [#16250](https://github.com/Kilo-Org/kilocode/pull/16250) [`49c8ff7`](https://github.com/Kilo-Org/kilocode/commit/49c8ff793da0b99491efe156098a253017b27a03) - Keep a new Agent Manager worktree from inheriting a previous worktree's merged pull request badge or conversations when a branch name is reused.

## 7.9.0

### Minor Changes

- [#16182](https://github.com/Kilo-Org/kilocode/pull/16182) [`c9212a6`](https://github.com/Kilo-Org/kilocode/commit/c9212a6158e00ffea059582f7307c96ca17c8a7f) - Move Agent Manager worktrees and Cloud tasks between sections, choose a section when creating tasks with the current tree selection prefilled, and dictate prompts in the creation dialogs.

- [#16100](https://github.com/Kilo-Org/kilocode/pull/16100) [`ac9f2e3`](https://github.com/Kilo-Org/kilocode/commit/ac9f2e3b625f40eee6700cf2f1541e8b9f053b42) - Organize local and Cloud workspaces in a unified Agent Manager list with reorderable, color-coded sections and keep the primary checkout pinned at the top.

- [#15599](https://github.com/Kilo-Org/kilocode/pull/15599) [`c153a86`](https://github.com/Kilo-Org/kilocode/commit/c153a86705ad856843960f1339c5b973e56f56ce) - Create local and Cloud tasks from a unified Add menu in the JetBrains Agent Manager. Group Cloud workspaces, open them in the correct organization in your browser, close and reopen sessions, and delete whole workspaces with progress and retry. Allow Cloud workspaces without a profile, preselect and mark personal and organization default profiles, switch back to the default profile, show a standard border around the dialog prompt, and create a Cloud workspace with an empty prompt. Show submitted prompts immediately, show preparation progress while a Cloud workspace starts, wait for preparation to finish before loading chat history, and keep Cloud-generated session titles in sync in both the session header and the workspace list. Keep newly created Cloud workspaces visible while discovery catches up, and remove deleted ones immediately. Report setup failures with command output and retry even when chat history is unavailable, and show Cloud load failures in plain language with Retry for transient errors instead of Dismiss for permanent errors.

- [#16021](https://github.com/Kilo-Org/kilocode/pull/16021) [`73c4f3a`](https://github.com/Kilo-Org/kilocode/commit/73c4f3a6a88fcf380908ac5fc8c53abaff952d52) - Search conversation text in the chat transcript with the IDE Find shortcut and native Find bar.

- [#16138](https://github.com/Kilo-Org/kilocode/pull/16138) [`0652bf5`](https://github.com/Kilo-Org/kilocode/commit/0652bf515a1c3d378bba6da04c498b2ec44684d8) - Dictate prompts in JetBrains IDEs using the microphone button or a configurable start/stop shortcut.

### Patch Changes

- [#16096](https://github.com/Kilo-Org/kilocode/pull/16096) [`bfb2db1`](https://github.com/Kilo-Org/kilocode/commit/bfb2db11d71a98c153e8803f2aeda28d372d6198) - Keep Agent Manager branch labels and pull request badges in sync when a checkout switches branches outside the list.

- [#16103](https://github.com/Kilo-Org/kilocode/pull/16103) [`edb25bf`](https://github.com/Kilo-Org/kilocode/commit/edb25bf64f2802877d82907dca1c812475521150) - Prevent errors when editing branch searches in the worktree dialog, and preserve the search text and caret when suggestions open.

- [#15599](https://github.com/Kilo-Org/kilocode/pull/15599) [`89e06d1`](https://github.com/Kilo-Org/kilocode/commit/89e06d1d3a1070378bc354b6a299e9ad7523648b) - Open the New Cloud Workspace dialog immediately while profiles load in the background, and remember non-default profile selections per repository in IDE settings. Show the organization or personal default in the profile picker; the Set as default action is temporarily unavailable until organization profiles can be saved as personal defaults.

- [#15599](https://github.com/Kilo-Org/kilocode/pull/15599) [`babbfcb`](https://github.com/Kilo-Org/kilocode/commit/babbfcb2df8cc4f297f47d7ba285beda2480a007) - Unify the Cloud workspace editor with local worktrees: start new Cloud sessions from the same New Session row (no prompt dialog), share one title across the tree row, editor tab, header, and status bar, delete Cloud workspaces from the tree with the standard Delete shortcut, and keep the Starting badge instead of showing "not available" while a sandbox boots.

- [#16103](https://github.com/Kilo-Org/kilocode/pull/16103) [`a7964d3`](https://github.com/Kilo-Org/kilocode/commit/a7964d3a0a237f8923c623a4022470b18fee37e8) - Prevent session background painting errors while editor color schemes initialize or reload, while preserving custom editor backgrounds and theme updates.

- [#15599](https://github.com/Kilo-Org/kilocode/pull/15599) [`92a8ea2`](https://github.com/Kilo-Org/kilocode/commit/92a8ea20c9594bbbb79b82a484996773d7636127) - Hide local MCP sign-in warnings from JetBrains Cloud sessions.

- [#16103](https://github.com/Kilo-Org/kilocode/pull/16103) [`a387dfa`](https://github.com/Kilo-Org/kilocode/commit/a387dfad5ae7b05964f1364da794226be5e13114) - Prevent IDE freezes when a Cloud workspace has no open sessions and keep session-history requests from blocking IDE background work.

- [#16076](https://github.com/Kilo-Org/kilocode/pull/16076) [`90e5ea5`](https://github.com/Kilo-Org/kilocode/commit/90e5ea57d464451ec41c78ba7baa8c73464c5e12) - Fix the JetBrains plugin so Marketplace publishing passes plugin verification again.

- [#16103](https://github.com/Kilo-Org/kilocode/pull/16103) [`d3d201d`](https://github.com/Kilo-Org/kilocode/commit/d3d201d9bcc214e46a6a833e3dd3afbd03c844bb) - Prevent markdown hover and scrolling errors when mixed-direction text contains paths, URLs, or dotted names, while preserving word wrapping and link highlighting.

- [#16103](https://github.com/Kilo-Org/kilocode/pull/16103) [`08d725a`](https://github.com/Kilo-Org/kilocode/commit/08d725a75096662f8c684fb9ebc47055ecccf8fc) - Keep the Windows CLI connection working when optional native process cleanup is unavailable.

- [#16103](https://github.com/Kilo-Org/kilocode/pull/16103) [`d3d201d`](https://github.com/Kilo-Org/kilocode/commit/d3d201d9bcc214e46a6a833e3dd3afbd03c844bb) - Prevent overlay hover errors when display configuration changes or the pointer position is unavailable.

- [#16103](https://github.com/Kilo-Org/kilocode/pull/16103) [`d91b019`](https://github.com/Kilo-Org/kilocode/commit/d91b019219fe0065dcf66234bf6af6b187becec9) - Prevent prompt editing and paste errors after the input editor is recreated, and preserve mention and command highlighting across editor changes.

- [#16103](https://github.com/Kilo-Org/kilocode/pull/16103) [`3d043b8`](https://github.com/Kilo-Org/kilocode/commit/3d043b8b0c6112f80ae7b37c03bac85af3cccd59) - Prevent tool-window setup errors when Kilo Code is disabled or uninstalled by safely skipping unavailable telemetry and honoring cancellation.

- [#16181](https://github.com/Kilo-Org/kilocode/pull/16181) [`2233d32`](https://github.com/Kilo-Org/kilocode/commit/2233d32ad7b7342f2630b9949f98207729dd08cb) - Fix worktree creation getting stuck during background refreshes. Preserve creation prompts and their selected mode and model through failures, reopening, and IDE restarts.

## 7.9.0

### Minor Changes

- [#15886](https://github.com/Kilo-Org/kilocode/pull/15886) [`912b83e`](https://github.com/Kilo-Org/kilocode/commit/912b83eb8b037d9e30da23a0218fe3eff3481de0) - Highlight the pull request badge, status glyphs, change summary, and row menu when the pointer hovers them in worktree rows.

- [#15820](https://github.com/Kilo-Org/kilocode/pull/15820) [`073f573`](https://github.com/Kilo-Org/kilocode/commit/073f573d56b899d1b6d090b60d6ca890b510ab63) - Add "Update from Base" to the worktree row menu so a worktree agent fetches and merges its saved base branch, preserving uncommitted work without using Git stash.

### Patch Changes

- [#15883](https://github.com/Kilo-Org/kilocode/pull/15883) [`b1c7d56`](https://github.com/Kilo-Org/kilocode/commit/b1c7d56727637ead8505df3f07839d39f52f2b90) - Show the prompt navigator rail even with a single prompt, select the hovered prompt when it opens, keep its row in view through popup resizes, and list answered questions with their header and a preview of the answers. Answered question cards now start expanded, expand automatically when reached from the prompt navigator, and have an "Expand question blocks" transcript setting.

## 7.9.0

### Minor Changes

- [#15510](https://github.com/Kilo-Org/kilocode/pull/15510) [`20db8f7`](https://github.com/Kilo-Org/kilocode/commit/20db8f72c472842aa42e8b36644f73960e59b7e8) - Organize Agent Manager worktrees in a collapsible tree with responsive updates and reliable menus, hover actions, and drag-and-drop selection.

  Keep expand/collapse controls working with alternative IDE themes.

### Patch Changes

- [#15510](https://github.com/Kilo-Org/kilocode/pull/15510) [`79bb45d`](https://github.com/Kilo-Org/kilocode/commit/79bb45db4016e4b48bae077af6d7630be4cea170) - Align worktree tree rows with list cells: top-level selections start and end on the same outer insets as the worktree list, children indent one native level, and the trailing row menu keeps the list's gap to the selection edge.

- [#15510](https://github.com/Kilo-Org/kilocode/pull/15510) [`fe89a9c`](https://github.com/Kilo-Org/kilocode/commit/fe89a9c8f836bd2a29db3ffbcc12dbc833cfc4b9) - Animate running indicators smoothly in lists and worktree trees using one shared clock that repaints only visible animated rows and stops when idle.

- [#15510](https://github.com/Kilo-Org/kilocode/pull/15510) [`52e82f4`](https://github.com/Kilo-Org/kilocode/commit/52e82f42215a9102e8a491ac2474afd9dc428bf2) - Fix worktree tree rendering crashes when switching to Agents or opening worktree sessions.

- [#15510](https://github.com/Kilo-Org/kilocode/pull/15510) [`7cb8c60`](https://github.com/Kilo-Org/kilocode/commit/7cb8c60f7ff3d330d73bbd7f7055bb95a35ce0f9) - Align worktree tree row icons and text with the disclosure control at every display scale.

- [#15510](https://github.com/Kilo-Org/kilocode/pull/15510) [`6e42c11`](https://github.com/Kilo-Org/kilocode/commit/6e42c1136637228b59c708ab92f1443895871949) - Dismiss hover popups and tooltips around Agent Manager worktree drags and reset drag-scoped hover state once the drag ends.

- [#15597](https://github.com/Kilo-Org/kilocode/pull/15597) [`a44b770`](https://github.com/Kilo-Org/kilocode/commit/a44b770c22e3f9a05e96189597290e03621d22ba) - Expose concise user and assistant message summaries to JetBrains accessibility and UI automation tools.

## 7.9.0

### Minor Changes

- [#15531](https://github.com/Kilo-Org/kilocode/pull/15531) [`de87d2f`](https://github.com/Kilo-Org/kilocode/commit/de87d2f4e13964cd915495451bb8e301ab0bade0) - Continue Cloud sessions directly from Agent Manager with live transcripts, preparation progress, permission and question prompts, and reliable stream recovery. Cloud workspace editors now match local worktree editors, show clear compute and activity status, and support refreshing Cloud workspaces from the row menu.

## 7.8.16

### Patch Changes

- [#14625](https://github.com/Kilo-Org/kilocode/pull/14625) [`fb484d7`](https://github.com/Kilo-Org/kilocode/commit/fb484d77b995848a3ccc7c6c4d29aaae032303e4) Thanks [@maphew](https://github.com/maphew)! - Fix stale lockfile entries slipping through CI unnoticed.

## 7.8.16

### Patch Changes

- [#15295](https://github.com/Kilo-Org/kilocode/pull/15295) [`0cc464f`](https://github.com/Kilo-Org/kilocode/commit/0cc464f3e9203442a3b09912382a6245dfaa94ad) - Keep the prompt navigation popup open when hovering between the timeline stripes, and scroll the list to the hovered prompt, including the last one.

- [#15365](https://github.com/Kilo-Org/kilocode/pull/15365) [`3ef6b23`](https://github.com/Kilo-Org/kilocode/commit/3ef6b235245296e783bb49f71ed987d94442020b) - Preserve session activity events received immediately after the JetBrains backend starts.

## 7.8.15

### Patch Changes

- [#15204](https://github.com/Kilo-Org/kilocode/pull/15204) [`b3c52ec`](https://github.com/Kilo-Org/kilocode/commit/b3c52ecf08539cd796436953056b8ada1977ca0d) - Fetch the latest base branch when creating JetBrains worktrees.

## 7.8.13

### Patch Changes

- [#15112](https://github.com/Kilo-Org/kilocode/pull/15112) [`3cb7685`](https://github.com/Kilo-Org/kilocode/commit/3cb7685900ca5bc5adc337c797c18cc16cb8ebe6) - Use the primary brand yellow for the JetBrains plugin icon and in-app Kilo logos.

- [#15179](https://github.com/Kilo-Org/kilocode/pull/15179) [`90791a0`](https://github.com/Kilo-Org/kilocode/commit/90791a055fd4108f5a042f16ba54771de089a96d) - Prevent editor context ignore-file loading from blocking the JetBrains UI thread.

## 7.8.10

### Patch Changes

- [#15033](https://github.com/Kilo-Org/kilocode/pull/15033) [`3e2ff35`](https://github.com/Kilo-Org/kilocode/commit/3e2ff35dd55b76764f00629b3bf76653dbb1769e) - In the chat, show an inline notice explaining when an attached file could not be read, keep the Stop button available while a session is running even when the prompt box holds a draft, drop a draft restored after a non-fatal send error once the message turns out to be saved, and restore the prompt text and all attachments when reverting a message.

- [#15036](https://github.com/Kilo-Org/kilocode/pull/15036) [`cd7c29e`](https://github.com/Kilo-Org/kilocode/commit/cd7c29ef65b4a4a137708a890e7d592aacf3f19c) - Auto-expand terminal, reasoning, and other tool blocks only for a live block in the actively streaming turn. Opening a session no longer expands blocks from history, and a long transcript now loads without blocking the UI.

- [#15058](https://github.com/Kilo-Org/kilocode/pull/15058) [`b8d12a1`](https://github.com/Kilo-Org/kilocode/commit/b8d12a119969af4a95f04f8b1c2d8bdc1852a365) - Opt in to the JetBrains Marketplace error handler so crashes and freezes attributed to the plugin are reported and surfaced on the plugin's Marketplace page.

- [#15057](https://github.com/Kilo-Org/kilocode/pull/15057) [`00698f3`](https://github.com/Kilo-Org/kilocode/commit/00698f3ba2401662eeaad74e82dea2a591dd100c) - Recover a session that is stuck on "Considering next steps" after finishing a plan, by re-reading the pending prompt when the session view misses it.

- [#15012](https://github.com/Kilo-Org/kilocode/pull/15012) [`bf714d4`](https://github.com/Kilo-Org/kilocode/commit/bf714d4e17754c0ecfdcbfc10c340c1b037ed175) - Keep existing sessions visible when the plugin runs a pre-release Kilo CLI, instead of starting from an empty session history.

- [#15047](https://github.com/Kilo-Org/kilocode/pull/15047) [`fdb634f`](https://github.com/Kilo-Org/kilocode/commit/fdb634f535409e8a35d6eeb165cc15c123e9d66e) - Keep MCP sign-in from resetting

  Automatic OAuth recovery no longer clears stored credentials another session just refreshed, and signing in to a remote MCP server now updates the authentication warning in every open session instead of only the one that started it. The optional MCP stream probe is also restricted to its own endpoint so it cannot rewrite OAuth metadata or token responses.

## 7.9.0

### Minor Changes

- [#14967](https://github.com/Kilo-Org/kilocode/pull/14967) [`856b016`](https://github.com/Kilo-Org/kilocode/commit/856b01616082c141b3859d2626c31e0e96b21f64) - Show each agent's assigned model in Agent Behavior settings and let you change it from a dropdown on the row, and open an agent for editing by double-clicking it.

- [#14667](https://github.com/Kilo-Org/kilocode/pull/14667) [`d6ca872`](https://github.com/Kilo-Org/kilocode/commit/d6ca872683311bad384c738fc79adbbf00da83dd) - Sign in to remote MCP servers from JetBrains. MCP Settings now highlights servers that need authentication, only shows actions valid for the current connection state, keeps selected-row actions visible when focus moves elsewhere, shows the real sign-in error, lets you cancel an in-progress sign-in without losing credentials you already had, and offers a copyable authorization URL when a browser cannot be opened automatically. Sign-in opens the browser on your own machine, so it also works in remote development. Installing an MCP server from the Marketplace that needs sign-in now offers to start it right away, and the prompt shows a session-issues menu with a sign-in action when a configured MCP server needs authentication. Removing either half of a Marketplace MCP and companion-skill bundle from MCP or Skills Settings now confirms and removes the whole bundle. Remote MCP servers that require a pre-registered OAuth client can now be configured directly from the edit dialog.

- [#14694](https://github.com/Kilo-Org/kilocode/pull/14694) [`1ab3cd2`](https://github.com/Kilo-Org/kilocode/commit/1ab3cd262cafe59f6d17ff379cc916d68511915a) - Add a prompt navigator to the chat transcript for jumping between prompts.

- [#14665](https://github.com/Kilo-Org/kilocode/pull/14665) [`644326e`](https://github.com/Kilo-Org/kilocode/commit/644326e2296acdcf1fdbda83b22967ef3afed26e) - Add a JetBrains Transcript settings page with a live transcript preview, controlling how reasoning, terminal commands, code edits, MCP and generic tools, approval reasons, and collapsed-card hover previews appear. Preferences apply to open chats when the page is saved.

### Patch Changes

- [#14967](https://github.com/Kilo-Org/kilocode/pull/14967) [`adc2007`](https://github.com/Kilo-Org/kilocode/commit/adc2007025b2a67e4eb8d8512851d0e7c0a1f692) - Keep the agent list and default-agent picker populated after applying Agent Behavior settings, instead of blanking them until the next manual refresh.

- [#14940](https://github.com/Kilo-Org/kilocode/pull/14940) [`745fdb7`](https://github.com/Kilo-Org/kilocode/commit/745fdb72ebacae69c560059c39f63e97e00d6e58) - Fix the MCP sign-in indicator in the chat composer staying stuck after removing the server, and let you cancel a pending MCP sign-in directly from that indicator instead of waiting it out.

- [#14970](https://github.com/Kilo-Org/kilocode/pull/14970) [`296b9de`](https://github.com/Kilo-Org/kilocode/commit/296b9de6e54dacabfb85c128fbc3c51fc342cfd0) - Respect `permission` settings from global and project `kilo.jsonc` in the JetBrains plugin. Edits now follow your configured `permission.edit` value instead of being forced to ask, and the Auto-Approve settings page reflects the effective level.

- [#15002](https://github.com/Kilo-Org/kilocode/pull/15002) [`df81430`](https://github.com/Kilo-Org/kilocode/commit/df814309efb43ace90526392493e178f5d4f829a) - Show the full Core submenu in the prompt bar's "more" menu, with Reload Core Settings, Restart, Reinstall, and the Core version and architecture, matching the tool window menu.

- [#14968](https://github.com/Kilo-Org/kilocode/pull/14968) [`3933e3f`](https://github.com/Kilo-Org/kilocode/commit/3933e3f89c361d639cca829661d21395f90eb436) - Fix resetting a mode's model so it stays reset instead of snapping back to a previously saved model on the next mode switch or new session.

- [#14966](https://github.com/Kilo-Org/kilocode/pull/14966) [`1991d3d`](https://github.com/Kilo-Org/kilocode/commit/1991d3da3235b61906eee62bfe64b58dae182b28) - Restore the session list after reconnecting to Kilo, instead of leaving it empty until a new session is started.

- [#14935](https://github.com/Kilo-Org/kilocode/pull/14935) [`a7d0b50`](https://github.com/Kilo-Org/kilocode/commit/a7d0b5055cef1262e7a1d9db1fe5a55c94e0cd4a) - Jump to a step in the chat history by clicking its bar in the session timeline, and improve prompt navigation with a correctly sized popup and a gutter marker on the selected prompt

- [#14902](https://github.com/Kilo-Org/kilocode/pull/14902) [`9965e0a`](https://github.com/Kilo-Org/kilocode/commit/9965e0ad2ea009507dea39ea1b6e1309d2ab8e5a) - Show a worktree's pull request badge as soon as the agent that opened the pull request stops, instead of up to ten minutes later

- [#14776](https://github.com/Kilo-Org/kilocode/pull/14776) [`225c393`](https://github.com/Kilo-Org/kilocode/commit/225c393f4130bac0d2730e099c54144b8d44e235) - Fix SVG and other non-raster image attachments failing the whole prompt instead of being read as source. Fix a rejected or failed send losing the typed message with no way to recover it, and add a Dismiss action to standalone error cards that have no transcript tail to retry.

## 7.9.0

### Minor Changes

- [#14666](https://github.com/Kilo-Org/kilocode/pull/14666) [`205e34a`](https://github.com/Kilo-Org/kilocode/commit/205e34a5ceac90019a76e035647680bb11bb25a0) - Support reloading Core settings from `/reload` and the session and tool window menus, and warn that restarting or reinstalling Core cancels active sessions.

- [#14512](https://github.com/Kilo-Org/kilocode/pull/14512) [`b3da592`](https://github.com/Kilo-Org/kilocode/commit/b3da592cf524a8a99a75c6a1a325e9d5aecc5f2e) - Explain why file checkpoints weren't restored after a revert and add complete Checkpoints settings. JetBrains users can manage snapshots and machine-wide automatic session cleanup, choose a retention period, inspect cleanup progress and results, and manually run cleanup even when automatic cleanup is disabled.

- [#14622](https://github.com/Kilo-Org/kilocode/pull/14622) [`83c1d0f`](https://github.com/Kilo-Org/kilocode/commit/83c1d0fff714490f93b512767baa98c15c5087da) - Render Kilo Swarm board messages as stacked Markdown with agent identities and full syntax highlighting.

### Patch Changes

- [#14548](https://github.com/Kilo-Org/kilocode/pull/14548) [`c5c36fc`](https://github.com/Kilo-Org/kilocode/commit/c5c36fc8a20bf76544e7c55cf2fe3bb98c29f714) - Make background-agent previews toggle their strip and add transcript-style hover feedback to agent and todo strips.

- [#14648](https://github.com/Kilo-Org/kilocode/pull/14648) [`8e1eebc`](https://github.com/Kilo-Org/kilocode/commit/8e1eebc59452de57ccb5cb986ac0991629d9e0bb) - Show a combined MCP and Skill badge for JetBrains marketplace servers that include companion skills.

- [#14642](https://github.com/Kilo-Org/kilocode/pull/14642) [`9350ea8`](https://github.com/Kilo-Org/kilocode/commit/9350ea8211f521c16111fa4946ccbae59036d2b1) - Rename the JetBrains Workflows settings page to Commands and add expandable explanations with documentation links to every Agent Behavior sub-page.

- [#14663](https://github.com/Kilo-Org/kilocode/pull/14663) [`5f2747e`](https://github.com/Kilo-Org/kilocode/commit/5f2747efb6396b5e8037c57d199b2258fc4ed57c) - Show questions and permission requests correctly when they arrive while another session is open.

- [#14583](https://github.com/Kilo-Org/kilocode/pull/14583) [`ecdddc4`](https://github.com/Kilo-Org/kilocode/commit/ecdddc4219bb74ebec9e9900bfafa8ddd6feb55e) - Keep orphan process cleanup attributed to the last active worktree run when stops overlap.

- [#14583](https://github.com/Kilo-Org/kilocode/pull/14583) [`a91a3ad`](https://github.com/Kilo-Org/kilocode/commit/a91a3add011a6cd4394bfcb7c7f46f24976e3e8d) - Keep model and reasoning selections isolated to their JetBrains chat session.

- [#14670](https://github.com/Kilo-Org/kilocode/pull/14670) [`93dd50a`](https://github.com/Kilo-Org/kilocode/commit/93dd50acab004c872670c1b67aaa23836c7bf8ec) - Submit JetBrains chat dialogs with Command+Enter from any focused dialog control.

## 7.8.0

### Minor Changes

- [#14525](https://github.com/Kilo-Org/kilocode/pull/14525) [`de7df7d`](https://github.com/Kilo-Org/kilocode/commit/de7df7d6b9f63eccb49bbd7cc3d2f3071abc0647) - Show included skills and their install destination before installing a marketplace MCP server, and remove only the skills owned by that installation.

## 7.7.10

### Patch Changes

- [#14515](https://github.com/Kilo-Org/kilocode/pull/14515) [`dfa67d0`](https://github.com/Kilo-Org/kilocode/commit/dfa67d022ac7d63a75a8bd863a34a209b0fe8ce6) - Fix a runtime exception thrown when switching editor tabs while the Kilo Code plugin is being reloaded or unloaded.

- [#14520](https://github.com/Kilo-Org/kilocode/pull/14520) [`ceb83ea`](https://github.com/Kilo-Org/kilocode/commit/ceb83ea1a5f8ec32526f0100404d8384c29c050a) - Speed up switching between JetBrains session and worktree editor tabs, and reduce Agent Manager list repaint cost while sessions are running.

## 7.8.0

### Minor Changes

- [#14438](https://github.com/Kilo-Org/kilocode/pull/14438) [`cf07d9c`](https://github.com/Kilo-Org/kilocode/commit/cf07d9c6c97e80d59c61803231bb416ef9e15967) - Preview background agents in the collapsed session header and summarize agents that do not fit.

- [#14452](https://github.com/Kilo-Org/kilocode/pull/14452) [`2c79e26`](https://github.com/Kilo-Org/kilocode/commit/2c79e263f5eb4e9a3e86d0a89d46590ee38ec229) - Wrap full message bodies in the Swarm board instead of clipping them to one line, keep the board open when opening an agent from it, and add a "Copy all" action that copies the entire board history as plain text.

### Patch Changes

- [#14472](https://github.com/Kilo-Org/kilocode/pull/14472) [`e0022c6`](https://github.com/Kilo-Org/kilocode/commit/e0022c687b5224bbe7146b712e1820dc001e72f3) - Fix the JetBrains shared board dialog layout when resizing and remove redundant message hover tooltips.

- [#14474](https://github.com/Kilo-Org/kilocode/pull/14474) [`be65f5e`](https://github.com/Kilo-Org/kilocode/commit/be65f5e40c55dd03566d16becfbf2bd1ef0e88fb) - Keep Agent Manager attention badges in sync with resolved prompts, surface sandbox escalation permissions, and center status glyphs.

- [#14457](https://github.com/Kilo-Org/kilocode/pull/14457) [`3adc432`](https://github.com/Kilo-Org/kilocode/commit/3adc432d3a3c9bdba71d23b84fd08d6daceb3488) - Fix removed model IDs reappearing on a custom OpenAI-compatible provider after saving or restarting, and save edits to a workspace-scoped custom provider back to the workspace config instead of the global one.

- [#14434](https://github.com/Kilo-Org/kilocode/pull/14434) [`9fd9bb7`](https://github.com/Kilo-Org/kilocode/commit/9fd9bb754410709fe498d439fb861b7b8f680049) - Explicitly identify selected editor code sent as automatic context, so prompts like "explain this", "fix this code", or "use the selection" reliably target the selected range instead of being ambiguous.

- [#14471](https://github.com/Kilo-Org/kilocode/pull/14471) [`7ce49cc`](https://github.com/Kilo-Org/kilocode/commit/7ce49ccfadc911c5776cbd1af994d0fc005cb242) - Add missing JetBrains release locale keys and guard localized bundles against stale entries.

- [#14439](https://github.com/Kilo-Org/kilocode/pull/14439) [`d2727d2`](https://github.com/Kilo-Org/kilocode/commit/d2727d2df31f911fceb5a1f31a71c12bcd310266) - Prevent JetBrains chat code blocks from crashing when generated content contains CRLF or mixed line endings.

- [#14368](https://github.com/Kilo-Org/kilocode/pull/14368) [`dca646a`](https://github.com/Kilo-Org/kilocode/commit/dca646a16dd091a06a187e9ba7f703ab06c04f68) - Add Copy Path and Reveal in Finder/Explorer actions to the notification shown when deleting a worktree is blocked by a nested worktree

- [#14440](https://github.com/Kilo-Org/kilocode/pull/14440) [`0800c04`](https://github.com/Kilo-Org/kilocode/commit/0800c04549cfac5bf36e861b8046a9190f4fd3e7) - Restore pending permission and question cards after a backend reconnect, so a completed plan no longer gets stuck showing "Considering next steps" when its follow-up question was missed during the reconnect.

- [#14435](https://github.com/Kilo-Org/kilocode/pull/14435) [`4dd6905`](https://github.com/Kilo-Org/kilocode/commit/4dd6905165a12eab690fdfd7a7dfda398d49c1c9) - Wrap long retry and offline status messages in narrow JetBrains session views.

- [#14441](https://github.com/Kilo-Org/kilocode/pull/14441) [`e2db8e1`](https://github.com/Kilo-Org/kilocode/commit/e2db8e17eea47c291979a14bd03a040ee54eb31b) - Use the normal session mode, model, and reasoning defaults when creating a worktree.

- [#14473](https://github.com/Kilo-Org/kilocode/pull/14473) [`51cc307`](https://github.com/Kilo-Org/kilocode/commit/51cc3076c3f867d72f52cace32f241371f4ded13) - Keep JetBrains worktree session tabs responsive by deferring and batching transcript updates accumulated while a tab is hidden.

## 7.7.7

### Patch Changes

- [#14365](https://github.com/Kilo-Org/kilocode/pull/14365) [`4486af2`](https://github.com/Kilo-Org/kilocode/commit/4486af2a952ac5c31b4ed44f5a85751b1e04fe22) - Even out the padding on the Kilo tool window's "New Session" and "New Worktree" buttons, and animate the active session's centered progress text with a shimmer effect.

- [#14305](https://github.com/Kilo-Org/kilocode/pull/14305) [`122d849`](https://github.com/Kilo-Org/kilocode/commit/122d849f6fecdd0406dd932f3e944a068ce9fe5e) - Stop a single slow GitHub CLI lookup from hiding Agent Manager pull request badges and warning that gh is not answering. Repositories with many worktrees also spend far fewer `gh` calls per refresh.

- [#14306](https://github.com/Kilo-Org/kilocode/pull/14306) [`9de800f`](https://github.com/Kilo-Org/kilocode/commit/9de800f4368e4e7ac5b9bbbb150162e4d3e6ad1b) - Run npm, yarn, pnpm, and bun script configurations in a worktree from the Agent Manager Run popup, and explain unsupported configurations in a "Not Supported" submenu instead of omitting them silently.

- [#14306](https://github.com/Kilo-Org/kilocode/pull/14306) [`b099533`](https://github.com/Kilo-Org/kilocode/commit/b099533fd1e9f2ed4f8c087afa6558c71352a414) - Show the worktree's own log files in the Run tool window when running a configuration from the Agent Manager, instead of tailing the main checkout's stale files.

## 7.8.0

### Minor Changes

- [#14253](https://github.com/Kilo-Org/kilocode/pull/14253) [`de6397c`](https://github.com/Kilo-Org/kilocode/commit/de6397cb8f4ba4b5b3ed6ae31743cf7ff94cbb0d) - Add Kilo Swarm support: a toggle in Agent Behavior settings, readable board messages in the transcript, and a board viewer opened from the session header or the session menu that pages through messages, jumps to a participating subagent, and can reset the board.

- [#14252](https://github.com/Kilo-Org/kilocode/pull/14252) [`25ac477`](https://github.com/Kilo-Org/kilocode/commit/25ac477330ee37554a3db1ce96bb311831005fa3) - Browse and install marketplace agents, MCP servers, and skills from JetBrains Settings under Kilo Code -> Marketplace, jump straight to User Profile or Marketplace from the tool window menu, and reach Marketplace from the Agents, MCP Servers, and Skills settings pages.

- [#14255](https://github.com/Kilo-Org/kilocode/pull/14255) [`4881829`](https://github.com/Kilo-Org/kilocode/commit/4881829c38d41ae92671508784d3523ece54a8fe) - Leftover worktree folders now show a count and total size in the warning banner, with a "Resolve…" action that opens a dialog listing each folder's path, size, and whether it still holds a git checkout. While the total is still being measured the banner says so, and if the measurement fails it reports the count alone instead of claiming 0 B. Measuring stops as soon as you start a delete, or whenever the folder list changes, rather than walking folders that are on their way out, and then re-measures whatever is left. The dialog's explanation starts collapsed to its first paragraph behind a "Show more" link, and its checkboxes are drawn the way each IDE draws its own. Deletion runs in the background so the UI never freezes, folders that still contain a checkout are unchecked by default, and a completion notification reports how many were removed. Worktree deletion is also more thorough: JetBrains now tears down backend state and removes the snapshot repository for a deleted worktree the same way VS Code already does, and a directory that reappears immediately after deletion is cleaned up once more automatically.

## 7.8.0

### Minor Changes

- [#14137](https://github.com/Kilo-Org/kilocode/pull/14137) [`91040bc`](https://github.com/Kilo-Org/kilocode/commit/91040bcff4995784ad36ad9dcaa6f8d1bbb2b652) - Report worktree problems accurately and repair them: stale entries are cleaned up on their own, a deleted worktree can be restored from its branch or removed while keeping its sessions, leftover folders are listed with a cleanup action, and a failed status check now says so instead of showing a worktree as unchanged. Pull request lookups no longer stall on an unresponsive GitHub CLI, a single broken worktree no longer slows down the others, and deleting a worktree while its status is being checked no longer hides review and CI badges on every other worktree until the IDE restarts. The cleanup notice now marks leftover folders that still contain a git checkout and warns that they may hold uncommitted work, and removing a stale worktree entry no longer fails when its terminals cannot be stopped. New "Show Worktree Diagnostics" command in VS Code and "Copy report" action in JetBrains settings.

### Patch Changes

- [#14205](https://github.com/Kilo-Org/kilocode/pull/14205) [`42dddd0`](https://github.com/Kilo-Org/kilocode/commit/42dddd0ae3650cf117adad0b93646f0a3d65234c) - Collapse a pasted block into a `[Pasted ~N lines]` placeholder at 15 lines or 4000 characters instead of 5 lines or 800 characters, matching the VS Code composer so ordinary snippets are no longer folded too early.

- [#14137](https://github.com/Kilo-Org/kilocode/pull/14137) [`dead6df`](https://github.com/Kilo-Org/kilocode/commit/dead6df706f6a7817e8783045ad1417cbe0194c3) - Explain why a pull request import failed instead of showing raw git output, recover automatically from stale remote branch refs, and refuse pull request URLs that belong to a different repository.

- [#14137](https://github.com/Kilo-Org/kilocode/pull/14137) [`664be7d`](https://github.com/Kilo-Org/kilocode/commit/664be7d755a5f130280a21fea4972297464c2634) - Reorganize the worktree row context menu into clearer groups (rename; open in browser; diff actions; copy actions; setup script actions; delete) and shorten several action labels.

## 7.6.3

### Patch Changes

- [#13889](https://github.com/Kilo-Org/kilocode/pull/13889) [`a30a196`](https://github.com/Kilo-Org/kilocode/commit/a30a1962db25356fdffbdef6e77793dcf69af4be) - Fold large pasted text into a `[Pasted ~N lines]` placeholder you can click to unfold and fold back from the gutter. Each paste folds independently, and sent messages fold the same way in the transcript.

## 7.6.0

### Minor Changes

- [#13800](https://github.com/Kilo-Org/kilocode/pull/13800) [`de5bdbe`](https://github.com/Kilo-Org/kilocode/commit/de5bdbe448f4b5baf5dfd29f54aa6b07acfa9642) - Exclude Kilo-managed agent worktrees from the containing project's index, so a large `.kilo/worktrees` checkout no longer doubles indexing time or shows duplicate results in Search Everywhere. Toggle "Index agent worktrees" in Kilo Settings → Advanced to opt back in. Opening a worktree as its own project still indexes it fully.

- [#13766](https://github.com/Kilo-Org/kilocode/pull/13766) [`399a1a5`](https://github.com/Kilo-Org/kilocode/commit/399a1a5396ef3cff1c7d2ba41e18a6306ed00839) - Fork a session from the worktree editor: "Fork Session" now leads the session list's row menu, sits in the session's right-click and prompt menus, and appears on every prompt bubble's hover toolbar so you can branch off from any earlier message. The fork keeps the conversation so far, opens next to its source, and starts with a note telling the agent it is a fork and which directory it now works in.

- [#13712](https://github.com/Kilo-Org/kilocode/pull/13712) [`4b604f8`](https://github.com/Kilo-Org/kilocode/commit/4b604f843fa8e5cd4fde190f016294e11949c510) - Show how many pull request review conversations are still unresolved. A comment glyph with its count leads the review and CI indicators on Agent Manager worktree rows, in the pull request header, and in the row hover popup, so a branch waiting on replies is visible without opening GitHub.

  Make every element of the pull request header clickable with a hover highlight — the state badge, the title, and each verdict — and do the same for the verdict lines in the worktree row popup, which now open the pull request or its checks and explain what a click does.

- [#13712](https://github.com/Kilo-Org/kilocode/pull/13712) [`1e76cdc`](https://github.com/Kilo-Org/kilocode/commit/1e76cdcf3c77d61001abe55024052c3e0715cca9) - Show the run indicator on an Agent Manager worktree row while a process is running in that worktree, so a running dev server or build is visible without opening the worktree.

- [#13761](https://github.com/Kilo-Org/kilocode/pull/13761) [`0554e98`](https://github.com/Kilo-Org/kilocode/commit/0554e987e7e04288eb1face51f08a8bb87193b1a) - Run the project's Spring Boot, Application, and Kotlin run configurations in a worktree. The worktree Build/Run popup now lists them alongside Gradle tasks and marks which build system will execute them, so a Spring Boot app runs the worktree's own code instead of reporting "No supported run configurations". Frameworks that refuse to be built by Gradle still run, as a plain application, and say which of their settings could not come along.

  Stopping such a run terminates the application gracefully, and offers Kill for an application that outlives its build. Removing a worktree no longer leaves its application running.

### Patch Changes

- [#13765](https://github.com/Kilo-Org/kilocode/pull/13765) [`63d7aad`](https://github.com/Kilo-Org/kilocode/commit/63d7aadb8213f2be54e26be9128714c092fa2c41) - Stop the attention badge flickering and sticking on Agent Manager worktrees while a session runs through auto-approved edits.

- [#13712](https://github.com/Kilo-Org/kilocode/pull/13712) [`048b6db`](https://github.com/Kilo-Org/kilocode/commit/048b6db81870569c55c8491be61e31541a113f22) - Fade list row titles and descriptions into the row background where they do not fit, instead of ending them in an ellipsis. Applies to every list built on the shared row renderer, including the Agent Manager worktree list, the session list, and the settings lists. Turn it off with the `kilo.list.fade` registry key to leave the text cut at the row edge instead.

- [#13712](https://github.com/Kilo-Org/kilocode/pull/13712) [`0408414`](https://github.com/Kilo-Org/kilocode/commit/040841417a6c2c3318ad2e2ff49ea7312ab623f7) - Mark worktrees whose pull request no longer merges into its base branch. The changes-vs-base badge gets a red circle behind its trailing edge and its tooltip leads with the conflict, in the Agent Manager list, the worktree session header, and the chat PR header. The row hover popup adds a line for it that opens the pull request. Read from GitHub alongside the review and CI verdicts, so no extra `gh` call.

- [#13797](https://github.com/Kilo-Org/kilocode/pull/13797) [`13ca51d`](https://github.com/Kilo-Org/kilocode/commit/13ca51d80b388738c7f50e7d1707664a1b47ccac) - Render session dialog cards — questions, permission requests, login prompts, error outcomes, and the revert banner — on a filled card surface instead of an outline only, so they stand out from the chat backdrop in every theme.

## 7.6.0

### Minor Changes

- [#13764](https://github.com/Kilo-Org/kilocode/pull/13764) [`17c915b`](https://github.com/Kilo-Org/kilocode/commit/17c915b2a0687dc1dfe977c45bfedf2dc92b5db0) - Cycle Kilo mode, model, and reasoning effort from the chat with Ctrl+1, Ctrl+2, and Ctrl+3, and reset the model override with Ctrl+0. The same Ctrl shortcuts apply on macOS, they show up in the prompt bar's tooltips, and they can be rebound from Settings > Keymap.

## 7.6.0

### Minor Changes

- [#13756](https://github.com/Kilo-Org/kilocode/pull/13756) [`f20ab7f`](https://github.com/Kilo-Org/kilocode/commit/f20ab7f885955c43ba97eaed1d335c920660dfeb) - Move a session into a new worktree directly from the base checkout's worktree editor tab: a "Move to Worktree" entry now leads its session list's row menu, and sessions there get the same New Worktree / Move to Worktree toolbar above the prompt that the tool window shows. The tab's header now also reports the base checkout's uncommitted changes, the ones a move would carry.

## 7.6.0

### Minor Changes

- [#13566](https://github.com/Kilo-Org/kilocode/pull/13566) [`024733e`](https://github.com/Kilo-Org/kilocode/commit/024733efef372d12c9bdfb92cbec954f756cd2a5) - Add an Integrations settings page with a GitHub toggle. Turning it off stops Kilo from running the GitHub CLI, hides pull request badges and pull request import, and can be done straight from the gh warning banner.

- [#13569](https://github.com/Kilo-Org/kilocode/pull/13569) [`57b0d10`](https://github.com/Kilo-Org/kilocode/commit/57b0d1085de54cd392938f6830f85c428a885f2a) - Render all Mermaid diagram types natively in JetBrains chat: class, state, ER, gantt, pie, user journey, quadrant, requirement, git graph, C4, mindmap, timeline, sankey, XY chart, block, packet, kanban, architecture, radar, and treemap now join flowcharts and sequence diagrams.

- [#13588](https://github.com/Kilo-Org/kilocode/pull/13588) [`4216744`](https://github.com/Kilo-Org/kilocode/commit/4216744051eea4dedf981925f439564f2a81085d) - Move the v5 settings migration out of the cramped chat sidebar into a dedicated setup flow: a compact card in the session lists what needs attention with Later, Skip All, and Start, and Start opens a wider dialog with a step list on the left and the setup UI on the right, with per-step Later, Skip, and Run controls. This also lays the groundwork for future onboarding steps beyond v5 migration.

- [#13552](https://github.com/Kilo-Org/kilocode/pull/13552) [`ba3613d`](https://github.com/Kilo-Org/kilocode/commit/ba3613d9808adbfbe19dd9ab104fbd123b2a4d7e) - Add a right-click menu to the chat session with actions you previously had to hunt for: stop the running turn, toggle auto-approve, compare the branch against its base, open the pull request in your browser, copy the pull request reference or the session id, and share the session. Open a menu above the new "more" button on the prompt bar to access auto-approve, branch comparisons, pull request actions, session IDs, and sharing without right-clicking. Sharing creates a public link to the conversation, copies it to the clipboard, and offers to open it; sharing can be revoked from either menu. Preserve existing share links when reopening sessions. The pull request actions now also work in Agent Manager worktree session tabs, which previously had no branch actions at all.

- [#13633](https://github.com/Kilo-Org/kilocode/pull/13633) [`cfbe25e`](https://github.com/Kilo-Org/kilocode/commit/cfbe25e2ecac69ca931b4c9530b58a513e1fa0bb) - Add copy actions to the Agent Manager worktree row menu: copy the branch name, copy the path of the branch's worktree, and copy the pull request reference as title plus link. The copy actions are available on every row, including your main checkout, which previously offered no row actions at all.

- [#13628](https://github.com/Kilo-Org/kilocode/pull/13628) [`7e5ddc0`](https://github.com/Kilo-Org/kilocode/commit/7e5ddc0ae8c5fa3ff8ac86df1bb4670ff0fef623) - Show pull request review and CI status on each worktree row in the Agent Manager. The title line now carries a review verdict (approved or changes requested) followed by a build verdict (passed, failed, or running), with counts in the tooltip and a click through to the pull request or its checks.

- [#13628](https://github.com/Kilo-Org/kilocode/pull/13628) [`aebd040`](https://github.com/Kilo-Org/kilocode/commit/aebd040a8057d1e78a8a0baa6c9d620ee28d547b) - Hovering a worktree row in the Agent Manager now shows its full pull request detail beside the row: title, number and state, review and CI verdicts with counts, and both committed and uncommitted change counts. The popup opens on the side with more room and never covers the list.

- [#13278](https://github.com/Kilo-Org/kilocode/pull/13278) [`db41227`](https://github.com/Kilo-Org/kilocode/commit/db412273e586f3cca959b4ba58083aabd83bbd2f) - Run IDE run configurations per worktree from the JetBrains Agent Manager: the worktree editor header gains a Run dropdown that starts supported run configurations (Gradle and command-line style types) inside the worktree, shows and stops running processes, and opens their output in the Run tool window. Build and Rebuild actions compile the worktree with the project's build tool. Stopping behaves like the IDE's own Stop button, including a second press that force-kills processes that support it. The popup hints to open the worktree in a new frame for full run and debug support.

- [#13566](https://github.com/Kilo-Org/kilocode/pull/13566) [`db6d5a5`](https://github.com/Kilo-Org/kilocode/commit/db6d5a5cbcead752856341d32b8ed6fd23116e2f) - Run the worktree setup script (`.kilo/setup-script`) in a terminal when a new worktree is created, and add actions to open, create, or run it from the worktree row menu.

- [#13566](https://github.com/Kilo-Org/kilocode/pull/13566) [`e6de1eb`](https://github.com/Kilo-Org/kilocode/commit/e6de1ebfa3148ecc285629e00e1862116ea8ed24) - Show committed changes against the base branch on Agent Manager worktree rows, and split uncommitted changes into their own comparison in the worktree session editor header

### Patch Changes

- [#13678](https://github.com/Kilo-Org/kilocode/pull/13678) [`d64bec0`](https://github.com/Kilo-Org/kilocode/commit/d64bec02dd87ab6477d693d52d3b2776553a9936) - Keep Kilo's actions available while the IDE builds its indexes. Session history, worktree, and worktree session menu items no longer grey out during indexing, and their toolbar buttons no longer report that they are waiting for analysis.

- [#13635](https://github.com/Kilo-Org/kilocode/pull/13635) [`037ae10`](https://github.com/Kilo-Org/kilocode/commit/037ae10ccdb15cbabf1b79885e78aab6a610e821) - Fix Agent Manager and history list rows not resizing correctly when zooming the IDE interface in or out

- [#13586](https://github.com/Kilo-Org/kilocode/pull/13586) [`ad5cf21`](https://github.com/Kilo-Org/kilocode/commit/ad5cf21c0c21a413808fae1524c5c9256bbfe1b2) - Use the configured API key environment variable (or an already-saved key) when selecting models for a custom OpenAI-compatible provider, instead of requiring the key to be retyped every time. Also allow removing custom providers that authenticate through an environment variable, and stop a cleared environment variable from lingering in the saved configuration.

- [#13633](https://github.com/Kilo-Org/kilocode/pull/13633) [`a67b3b9`](https://github.com/Kilo-Org/kilocode/commit/a67b3b9be5dde8a3a3c2c1493cf54aca3f4b8f0d) - Center the "No changes" message in the diff editor instead of pinning it to the left edge.

- [#13588](https://github.com/Kilo-Org/kilocode/pull/13588) [`7fcbacc`](https://github.com/Kilo-Org/kilocode/commit/7fcbaccc3e4bc6a4dbf4062ff63b0a69b064d210) - Fix the v5 settings migration rerun action leaving the chat stuck on a loading spinner after the migration setup had previously been postponed with Later.

- [#13628](https://github.com/Kilo-Org/kilocode/pull/13628) [`af2c45a`](https://github.com/Kilo-Org/kilocode/commit/af2c45aa27bcdd1e7d5bdbf356dcd280378abd23) - Show pull request and gh authorization changes right after you come back to the IDE. Returning from a long absence now reloads immediately instead of waiting out the poll, refreshes that arrive during a burst of window or tab switches are no longer dropped, and closing a dialog no longer triggers a needless lookup. A newly created worktree also gets its pull request badge without waiting for the cache to expire.

- [#13628](https://github.com/Kilo-Org/kilocode/pull/13628) [`fc8077b`](https://github.com/Kilo-Org/kilocode/commit/fc8077b5124bdeca092554db9963264bfa7b55ca) - Explain it when GitHub rate limits your token instead of silently dropping every pull request badge. Kilo now keeps the badges it already resolved, says why they stopped updating, slows its checks right down until the limit clears, and picks up on its own once it does.

- [#13566](https://github.com/Kilo-Org/kilocode/pull/13566) [`3402f45`](https://github.com/Kilo-Org/kilocode/commit/3402f450264138eef252bf192107632ff716508e) - Refresh GitHub state as soon as you return to the IDE or switch between the Chat and Agents tabs, so authorizing gh or merging a pull request elsewhere shows up without waiting for the next poll.

- [#13551](https://github.com/Kilo-Org/kilocode/pull/13551) [`1d6744e`](https://github.com/Kilo-Org/kilocode/commit/1d6744e63ef90463b118d7895a2fff3cbec162f7) - Make `http`/`https` URLs written inside backticks clickable in chat messages. Previously only bare URLs became links, so URLs rendered as inline code — release links, PR links, run URLs — were inert text.

- [#13566](https://github.com/Kilo-Org/kilocode/pull/13566) [`a68cb8a`](https://github.com/Kilo-Org/kilocode/commit/a68cb8a03610e22895ae478304a8a1201c52778f) - Fix switching chat mode cancelling running tasks in every open worktree, and explain any task Kilo stops on its own

  Picking a mode in the chat prompt used to be saved as the CLI's global default, which made the CLI reload and cancel every task that was running anywhere. The mode now stays in the IDE and travels with each message, and it is still remembered for new chats.

  When Kilo does stop a task without being asked — a settings or provider change, for example — the chat now shows why, offers Retry, and raises a notification, instead of quietly reporting "Stopped".

- [#13633](https://github.com/Kilo-Org/kilocode/pull/13633) [`a4f8242`](https://github.com/Kilo-Org/kilocode/commit/a4f824224d019da68edb49cfe457f3bade751979) - Keep the rename popup's confirm button live instead of greying it out, and close without a rename when the name is unchanged or blank. Rename and delete popups now point up at the middle of the row they act on instead of covering it.

- [#13278](https://github.com/Kilo-Org/kilocode/pull/13278) [`715e07f`](https://github.com/Kilo-Org/kilocode/commit/715e07fed61a02debae4660e6d2e6482c01b61dc) - Fix worktree stats, pull request badges, and GitHub CLI status not loading when the IDE runs in split mode or remote development.

- [#13636](https://github.com/Kilo-Org/kilocode/pull/13636) [`29b277c`](https://github.com/Kilo-Org/kilocode/commit/29b277c14b0f4677e2a613c2ff6502875e20735b) - Show a changes badge on Agent Manager worktree rows while the work is still uncommitted, instead of leaving the row blank until the first commit. Clicking it opens the uncommitted comparison, and the row detail popup now opens for worktrees that have no pull request yet.

- [#13278](https://github.com/Kilo-Org/kilocode/pull/13278) [`c65cb69`](https://github.com/Kilo-Org/kilocode/commit/c65cb694e421dca17a4f4613868b1fe610f23f27) - Relabel the worktree editor's Run button to Build/Run with a dropdown arrow, move Open next to it, and make Terminal an icon-only button.

- [#13628](https://github.com/Kilo-Org/kilocode/pull/13628) [`b6d02ec`](https://github.com/Kilo-Org/kilocode/commit/b6d02ece56a1462aff35067fae611bc1a5856e8b) - Wait longer before opening a worktree row's pull request popup in the Agent Manager, so moving the pointer across the list no longer flashes a popup for every row it passes.

- [#13676](https://github.com/Kilo-Org/kilocode/pull/13676) [`617cc7c`](https://github.com/Kilo-Org/kilocode/commit/617cc7cdb73b34957ff7f4bbc288fe9a06fcc569) - Only open the Agent Manager worktree hover popup for worktrees that have a pull request, instead of restating the change counts already shown on the row.

- [#13566](https://github.com/Kilo-Org/kilocode/pull/13566) [`3f2766f`](https://github.com/Kilo-Org/kilocode/commit/3f2766f28bba7c4e6062f2c3171d690442181d23) - Fix moving a session to a worktree so it reliably transfers all changes, including from a repository subdirectory, and clearly explains that unresolved merge conflicts must be resolved first instead of failing with a confusing git error.

## 7.6.0

### Minor Changes

- [#13521](https://github.com/Kilo-Org/kilocode/pull/13521) [`a453e2d`](https://github.com/Kilo-Org/kilocode/commit/a453e2d231fd2275d6a0ac84bb17e3e888e29abb) - Show a branch-aware tip on the empty session screen: suggest running work in a worktree with a link when you're on a plain checkout, and confirm isolation when you're already in one.

- [#13482](https://github.com/Kilo-Org/kilocode/pull/13482) [`ec94fdc`](https://github.com/Kilo-Org/kilocode/commit/ec94fdc791ea52fb1faee1ec21536fc58a2f29bf) - Stop treating a manually stopped session as a failure, and add a Retry action to failed turns. Pressing Stop now shows a short "Stopped" note instead of an error badge and attention dot. Retry continues the failed turn where it stopped, keeping the conversation and any file changes it already made, and runs with the model and effort selected at that moment — so switching away from an unavailable provider and pressing Retry picks the new one up. This includes failures that never produced a reply, such as missing provider credentials.

- [#13521](https://github.com/Kilo-Org/kilocode/pull/13521) [`dfaa30b`](https://github.com/Kilo-Org/kilocode/commit/dfaa30b0b0fc79d2d048da6b8c94039c9d94476f) - Add a toggle to show or hide the session list in a worktree editor tab. The choice is remembered per worktree, and while the list is hidden the toggle shows the session count or flags a session that needs your attention.

- [#13396](https://github.com/Kilo-Org/kilocode/pull/13396) [`b9d4d87`](https://github.com/Kilo-Org/kilocode/commit/b9d4d874f76c034626e628a29f50a82b028901d0) - Render Mermaid code fences as inline diagrams in JetBrains chat markdown, and open any diagram in its own editor tab with Diagram and Source views.

### Patch Changes

- [#13396](https://github.com/Kilo-Org/kilocode/pull/13396) [`54b7225`](https://github.com/Kilo-Org/kilocode/commit/54b7225c4d30775cd5918aa77e410fc55889221f) - Click a diagram in chat to open it in a resizable viewer window with zoom controls, trackpad pinch zoom, drag to pan, double click to fit and scrollbars. The diagram editor tab uses the same viewer. Copying a rendered diagram, from the viewer or from chat, now puts the picture on the clipboard.

- [#13520](https://github.com/Kilo-Org/kilocode/pull/13520) [`bac3e7a`](https://github.com/Kilo-Org/kilocode/commit/bac3e7a7a83bdcc0ec8b93ede2fa49adb88fd133) - Show why a turn failed instead of letting the session stop with no visible reason. The reason is written once, on the turn that failed, and Retry sits below it whenever that turn can be continued. Failures the conversation has already moved past no longer leave cards behind mid-transcript, and failed sessions are flagged in history, worktree rows, and their editor tab the same way an error or a pending question is.

- [#13520](https://github.com/Kilo-Org/kilocode/pull/13520) [`b3f68e0`](https://github.com/Kilo-Org/kilocode/commit/b3f68e0a2ac9ecf44e3dadfec54e41f6dd1f8273) - Show a warning when a provider ends a response without signalling that it finished, instead of quietly returning the session to idle. The warning also appears when reopening the session.

- [#13521](https://github.com/Kilo-Org/kilocode/pull/13521) [`d96b1b3`](https://github.com/Kilo-Org/kilocode/commit/d96b1b3c3d2a5424b0d5a5ecb299731cd1e88a37) - Label the Kilo tool window's create buttons as + Session and + Worktree with a compact plus icon.

- [#13440](https://github.com/Kilo-Org/kilocode/pull/13440) [`85e13e5`](https://github.com/Kilo-Org/kilocode/commit/85e13e59fcb7e9cdc4d717b50e9ef92ec3e54471) - Detect a worktree's pull request reliably in Agent Manager. Imported PRs — including PRs from forks — hand-made worktrees, and locally renamed branches now show their PR badge, the current repository row gets one too, and a freshly imported PR no longer waits out the status poll. Imported PR branches also get proper git tracking, so `git push` and `git pull` work in the new worktree.

- [#13440](https://github.com/Kilo-Org/kilocode/pull/13440) [`c3066e9`](https://github.com/Kilo-Org/kilocode/commit/c3066e988b0d8a0b56289f410f0f2a8de640fe3d) - Stop the New Worktree dialog from flashing the previous tab's content when switching between New, From PR, and From Branch.

- [#13525](https://github.com/Kilo-Org/kilocode/pull/13525) [`66e6871`](https://github.com/Kilo-Org/kilocode/commit/66e687169973e917e415a6401586a24cdcf6a79a) - Stop showing a false "Git is not installed" warning for worktrees that were deleted from disk

## 7.4.24

### Patch Changes

- [#13470](https://github.com/Kilo-Org/kilocode/pull/13470) [`17bef75`](https://github.com/Kilo-Org/kilocode/commit/17bef75509e6fc0b8199fb19bba0ebdafb21c223) - Stop showing a running badge for a session that was just deleted.

## 7.5.0

### Minor Changes

- [#13239](https://github.com/Kilo-Org/kilocode/pull/13239) [`3b8b18f`](https://github.com/Kilo-Org/kilocode/commit/3b8b18ff33d2a51b620859e5bc644424ed6d5ae2) - Add an Advanced settings page with a Logging section to configure diagnostic log level and message previews, reveal the log in your file manager, and download the backend log in remote development.

- [#13242](https://github.com/Kilo-Org/kilocode/pull/13242) [`d9b7f7c`](https://github.com/Kilo-Org/kilocode/commit/d9b7f7c6bc45693ffbbbbfcb4cd732b827e42576) - Show proposed file changes in permission prompts before approval.

- [#13240](https://github.com/Kilo-Org/kilocode/pull/13240) [`6bd3e4b`](https://github.com/Kilo-Org/kilocode/commit/6bd3e4b2c00235467aa0698e9290989ce926bab2) - Support opening, editing, and deleting workflows from JetBrains settings.

- [#13315](https://github.com/Kilo-Org/kilocode/pull/13315) [`59d1ec8`](https://github.com/Kilo-Org/kilocode/commit/59d1ec8a22b8fc055c988db365ec89fd3aa66c43) - Reorder Agent Manager worktrees by dragging them in the JetBrains plugin.

- [#13255](https://github.com/Kilo-Org/kilocode/pull/13255) [`cbd4b1c`](https://github.com/Kilo-Org/kilocode/commit/cbd4b1cbf3ead7a5311bd673e8d03b18b7129392) - Open sub-agent task sessions in read-only editor tabs from JetBrains task cards.

### Patch Changes

- [#13315](https://github.com/Kilo-Org/kilocode/pull/13315) [`ac98f5c`](https://github.com/Kilo-Org/kilocode/commit/ac98f5c77460d9627ccc3e6b1a9bc09bfd327bb3) - Show compact Agent Manager activity icons for running and waiting sessions while keeping idle rows aligned with a smaller idle dot.

- [#13315](https://github.com/Kilo-Org/kilocode/pull/13315) [`98928ae`](https://github.com/Kilo-Org/kilocode/commit/98928aeed0c10cfe82ca2011bc49b437008bb62c) - Offer Move to Worktree in the chat toolbar whenever the repository has local changes, even before the chat has a session — the worktree gets your changes and starts its own session. New Worktree from the chat toolbar now opens its dialog first and only switches to Agents once you confirm, and the dialog opens narrower.

- [#13315](https://github.com/Kilo-Org/kilocode/pull/13315) [`e9f56d4`](https://github.com/Kilo-Org/kilocode/commit/e9f56d48afb1a9117f102ebfd680077012af1452) - Keep session header popups beside the chat by choosing the roomier left or right side and sizing them so IntelliJ does not flip them above or below.

- [#13315](https://github.com/Kilo-Org/kilocode/pull/13315) [`d24cedd`](https://github.com/Kilo-Org/kilocode/commit/d24cedd170353033b7886ed27359c378f0990df5) - Use regular PR title text and vertically center the PR badge in the JetBrains chat tool window.

- [#13315](https://github.com/Kilo-Org/kilocode/pull/13315) [`32573a0`](https://github.com/Kilo-Org/kilocode/commit/32573a0a1d94c4369ce5ee8a69b9e11c1cbf5e8d) - Show the chat New Worktree and Move to Worktree actions only while the session is idle, and keep the transcript pinned to the newest message when that row appears or disappears.

- [#13315](https://github.com/Kilo-Org/kilocode/pull/13315) [`f73f947`](https://github.com/Kilo-Org/kilocode/commit/f73f9474ec9ee893ac58fca0b65d55009d451daf) - Add standard horizontal padding to the empty chat recent sessions list.

- [#13315](https://github.com/Kilo-Org/kilocode/pull/13315) [`31b7297`](https://github.com/Kilo-Org/kilocode/commit/31b7297dd05264e4b665ad3d2248e11ecc9a8ae1) - Keep list descriptions muted while their row is selected, mute the worktree row icons to match the description text, and paint the running spinner in the neutral icon grey so it stays legible in light and dark themes.

- [#13315](https://github.com/Kilo-Org/kilocode/pull/13315) [`f60e8dc`](https://github.com/Kilo-Org/kilocode/commit/f60e8dc84165fc4bbdd13a04218265fdb13da545) - Keep settings, history, and session lists on the same row and scroll position when they refresh, and select the neighbouring row after a delete.

- [#13315](https://github.com/Kilo-Org/kilocode/pull/13315) [`07d2189`](https://github.com/Kilo-Org/kilocode/commit/07d2189d319c47e78e70ed428b96abe4fd33de18) - Keep Agent Manager worktree selection stable when reordering worktrees and switching tabs.

- [#13239](https://github.com/Kilo-Org/kilocode/pull/13239) [`f292625`](https://github.com/Kilo-Org/kilocode/commit/f292625b6d264040e1379b606336631f1ca93e2f) - Use `kilo.log` as the active JetBrains plugin diagnostic log, rotate old logs to `kilo.log.0` and `kilo.log.1`, and delete legacy `kilo-dev.log*` files when logging starts.

- [#13315](https://github.com/Kilo-Org/kilocode/pull/13315) [`082b38b`](https://github.com/Kilo-Org/kilocode/commit/082b38b2349aaf5b02f22dadf4bec2eff228c4c0) - Fix an IDE freeze when a chat session reports an error, which could hang the whole IDE while opening a worktree session editor.

- [#13315](https://github.com/Kilo-Org/kilocode/pull/13315) [`34a7eb3`](https://github.com/Kilo-Org/kilocode/commit/34a7eb34a1b9ea945a613ef0df1685676dc479a6) - Use the Kilo running spinner across session progress indicators.

- [#13287](https://github.com/Kilo-Org/kilocode/pull/13287) [`09a08fb`](https://github.com/Kilo-Org/kilocode/commit/09a08fbac6073f67abd1360be329f29cdf1218b5) - Keep the slash-command completion popup open while typing quickly and reopen it if it closes mid-token, so fast typing filters commands instead of dismissing the list. Refresh the popup when server commands finish loading, and return focus to the prompt after picking a model, agent, or reasoning option from a slash command.

- [#13242](https://github.com/Kilo-Org/kilocode/pull/13242) [`94c01f2`](https://github.com/Kilo-Org/kilocode/commit/94c01f28565fe7b17b956250fbbf0cb3165c9afd) - Show why and how each tool call was allowed. Expanded tool cards (edits, shell commands, and every other tool) now display a shield footer such as "Auto-approved by your global config", including the matched rule or agent and an outside-workspace note. A new "Show approval reason on tool cards" toggle at the bottom of Auto-Approve settings (on by default) controls the footer.

- [#13315](https://github.com/Kilo-Org/kilocode/pull/13315) [`2aee16b`](https://github.com/Kilo-Org/kilocode/commit/2aee16b2ebbf4d9c607840e29f83755fd444fd9f) - Show the JetBrains tool window Chat and Agents views as tabs with shorter labels.

- [#13423](https://github.com/Kilo-Org/kilocode/pull/13423) [`047c989`](https://github.com/Kilo-Org/kilocode/commit/047c9893a209aee6d0c0df98fbdf07325c69af6b) - Show worktree session titles in regular weight, keep the account switcher hidden when a new worktree starts with a prompt, add new worktrees at the top of the Agent Manager list, keep the running indicator on worktree rows when a stopped session is resumed, mark failed and waiting sessions on their worktree row and in session lists, keep the Agents tab notification dot up until every session that needs you is resolved, and keep session card popups inside the visible session view while pointing at their card.

- [#13423](https://github.com/Kilo-Org/kilocode/pull/13423) [`a5f62bc`](https://github.com/Kilo-Org/kilocode/commit/a5f62bc2dbfd5f857eaaab51003941c18c0a779a) - Keep the PR badge in the JetBrains Agent Manager worktree list clickable and aligned with the rest of the row.

- [#13315](https://github.com/Kilo-Org/kilocode/pull/13315) [`34a7eb3`](https://github.com/Kilo-Org/kilocode/commit/34a7eb34a1b9ea945a613ef0df1685676dc479a6) - Show branch icons on Agent Manager worktree rows again, and mark the current checkout with a local machine icon.

- [#13431](https://github.com/Kilo-Org/kilocode/pull/13431) [`2127b8b`](https://github.com/Kilo-Org/kilocode/commit/2127b8b4ebb379ab5734dcf989e4817423655f13) - Keep JetBrains Agent Manager worktrees in the main repository storage, prevent nested worktree deletion from removing child worktrees, and show a clear missing-folder error for deleted workspaces.

- [#13315](https://github.com/Kilo-Org/kilocode/pull/13315) [`d4f869d`](https://github.com/Kilo-Org/kilocode/commit/d4f869d971a20e1a254e7994de4d40093609b10f) - Scope chat session history to the worktree you have open, so a worktree no longer lists sessions from the main checkout or sibling worktrees, and show sessions started in another project frame in Agent Manager as they happen.

- [#13423](https://github.com/Kilo-Org/kilocode/pull/13423) [`80e8213`](https://github.com/Kilo-Org/kilocode/commit/80e82130cd3f40af5ae5977bec9245f5404fd4c7) - Let session overlays such as the connection banner take the pointer over from the transcript beneath them, so a covered card no longer stays hovered or keeps its popup open behind the overlay.

- [#13423](https://github.com/Kilo-Org/kilocode/pull/13423) [`e1e0f75`](https://github.com/Kilo-Org/kilocode/commit/e1e0f7538142b9c86e09d7af6e5c803acac37db3) - Render Agent Manager worktree list labels in normal weight with quieter idle icons, tint monochrome row icons to the selection foreground while leaving status icons colored, and clear a deleted session's question/error status from the session list, worktree list, and tab attention dot.

- [#13315](https://github.com/Kilo-Org/kilocode/pull/13315) [`0161c3a`](https://github.com/Kilo-Org/kilocode/commit/0161c3a4baf1c710e96dc60de58927f629c940c5) - Improve JetBrains Agent Manager session status badges, selection persistence, and PR badge theming.

- [#13217](https://github.com/Kilo-Org/kilocode/pull/13217) [`254acc9`](https://github.com/Kilo-Org/kilocode/commit/254acc92a4fdf782404e7fb807a0bbea5e7b3287) - Avoid showing JetBrains internal error popups when Kilo workspace data fails to load, and include HTTP status and response details in diagnostics.

- [#13315](https://github.com/Kilo-Org/kilocode/pull/13315) [`3e152b7`](https://github.com/Kilo-Org/kilocode/commit/3e152b75fd98ac2cf5f56ddbfa0b94b017b12e45) - Show the current branch first in Agent Manager and replace worktree activity tags with status icons. Running, question, and error activity now share one color between the row icon and the text badge, add an error state, and surface a notification dot on the Agents tab when a session needs attention.

- [#13315](https://github.com/Kilo-Org/kilocode/pull/13315) [`d94f2bf`](https://github.com/Kilo-Org/kilocode/commit/d94f2bf1c944129054dda983ff1df3d50ddced90) - Report failures when moving a chat into a worktree instead of leaving the row stuck, clean up worktrees left by a failed move, and stop clicks in empty list space from selecting the last row.

- [#13315](https://github.com/Kilo-Org/kilocode/pull/13315) [`ce5a71e`](https://github.com/Kilo-Org/kilocode/commit/ce5a71e5f07fb3ab50f4215278f6e2a1557ef148) - Show worktree creation and move progress in the Agent Manager row instead of the chat dock.

## 7.5.0

### Minor Changes

- [#13092](https://github.com/Kilo-Org/kilocode/pull/13092) [`1500843`](https://github.com/Kilo-Org/kilocode/commit/1500843a342d66b56bc64ac26fa6f9d60e7d255f) - Show the collapsed hover preview on more transcript cards: grep, glob, other tool calls, and to-dos now open the same popup that shell and diffs use.

- [#12433](https://github.com/Kilo-Org/kilocode/pull/12433) [`46eac53`](https://github.com/Kilo-Org/kilocode/commit/46eac53716dd4c5eb31e782f55f08bcf13772ad7) - Reveal rename and delete buttons on hover in JetBrains session history, rename sessions through an inline popover instead of a modal dialog, and move the selection to the neighbouring session after deleting the selected one.

- [#12433](https://github.com/Kilo-Org/kilocode/pull/12433) [`b1a8893`](https://github.com/Kilo-Org/kilocode/commit/b1a8893f142807085c4312efac62379fbcc953d5) - Show provider errors and interrupted or failed turns in the JetBrains chat instead of returning silently to idle.

- [#12433](https://github.com/Kilo-Org/kilocode/pull/12433) [`919d312`](https://github.com/Kilo-Org/kilocode/commit/919d312fa4e14f44f0ad88283bbf60a1bb8a79a0) - Show an activity badge on each Agent Manager worktree row, reflecting whether that worktree's sessions are running or waiting on a question or permission — even when the worktree's editor tab is not open.

- [#12433](https://github.com/Kilo-Org/kilocode/pull/12433) [`a678e54`](https://github.com/Kilo-Org/kilocode/commit/a678e549f5381db7625cc61e0897e9cb54465595) - Name Agent Manager worktrees from the first session's title. When a worktree still uses its default branch name, the title the agent generates for its first session becomes the worktree name — updating both the worktree list and the editor live as the name arrives. Placeholder session names are ignored so only the real agent title is adopted, and worktrees you have renamed yourself are left untouched. The worktree session list now also shows agent-generated session titles as they stream in.

- [#12433](https://github.com/Kilo-Org/kilocode/pull/12433) [`4100415`](https://github.com/Kilo-Org/kilocode/commit/4100415acab6efaacf438ccb0648e29acd7b22a2) - Show worktree change counts, ahead/behind counts, and pull request badges in JetBrains Agent Manager worktree rows and editor headers.

- [#12433](https://github.com/Kilo-Org/kilocode/pull/12433) [`106b5f4`](https://github.com/Kilo-Org/kilocode/commit/106b5f4d5aea047e21a0ddc923d98e49c78ccef8) - Add an "Open worktree in new window" button to the Agent Manager worktree toolbar that opens the worktree directory in a new IDE frame. The project is opened on the backend/host, so it also works in remote development.

- [#12433](https://github.com/Kilo-Org/kilocode/pull/12433) [`b6bd9f2`](https://github.com/Kilo-Org/kilocode/commit/b6bd9f224c8c7dda632bfa16f961211f66f49a25) - Support managing sessions directly from Agent Manager worktree editor tabs, start a new session when opening an empty worktree editor, and hide non-Agent-Manager git worktrees from the worktree list.

- [#12433](https://github.com/Kilo-Org/kilocode/pull/12433) [`1d964e0`](https://github.com/Kilo-Org/kilocode/commit/1d964e08254bf06de4c395bcc63a71b12f37142b) - Add a Terminal button to the Agent Manager worktree header that opens (or focuses) a terminal in the worktree's directory, reusing one terminal tab per worktree. The terminal tab is labelled with the same worktree name shown in the worktree list and editor tab, and it updates when the worktree is renamed or its pull request changes. The worktree header actions now use flat, hoverable toolbar buttons, and the branch-changes badge shows the changed-file count and lines added/removed, opening the branch diff when clicked.

- [#12433](https://github.com/Kilo-Org/kilocode/pull/12433) [`d522ff8`](https://github.com/Kilo-Org/kilocode/commit/d522ff80e25e220c46cda6ed621e29025c302259) - Support renaming Agent Manager worktrees and worktree sessions from the JetBrains plugin.

### Patch Changes

- [#12433](https://github.com/Kilo-Org/kilocode/pull/12433) [`f3d1134`](https://github.com/Kilo-Org/kilocode/commit/f3d11341c4b6d47a047e7f04dd46817e64a77bb1) - Use equal-height rows by default in Agent Manager and settings lists, keeping variable-height rows only for provider settings.

- [#13092](https://github.com/Kilo-Org/kilocode/pull/13092) [`e8a40e1`](https://github.com/Kilo-Org/kilocode/commit/e8a40e1502c03a996d1452c2c9cf49c99f288e83) - Remove borders around JetBrains prompt bubbles and markdown code surfaces, and round the collapsed card hover highlight and markdown code blocks to match the prompt bubble.

- [#12433](https://github.com/Kilo-Org/kilocode/pull/12433) [`8db5a8c`](https://github.com/Kilo-Org/kilocode/commit/8db5a8c5c962bcbd3093e7561e224350d3a11f4c) - Center JetBrains session content at a 98-column readable width on wide panels.

- [#12433](https://github.com/Kilo-Org/kilocode/pull/12433) [`579245d`](https://github.com/Kilo-Org/kilocode/commit/579245d8f24310f93a923f3a630922141341a386) - Use the standard prompt with mode, model, and effort controls when creating new worktrees.

- [#12433](https://github.com/Kilo-Org/kilocode/pull/12433) [`d1ae907`](https://github.com/Kilo-Org/kilocode/commit/d1ae907746e0fc74c1f7f85d933db4214665fd3c) - Show worktree row actions in a hover menu instead of inline rename and delete buttons.

- [#12433](https://github.com/Kilo-Org/kilocode/pull/12433) [`430306e`](https://github.com/Kilo-Org/kilocode/commit/430306e37dc26b87c57df77c34f9c9f9b76dffb0) - Show synchronized Agent Manager and worktree editor banners when Git or GitHub CLI PR status checks need installation or authorization.

- [#12433](https://github.com/Kilo-Org/kilocode/pull/12433) [`aafde0b`](https://github.com/Kilo-Org/kilocode/commit/aafde0bf7e1b3263aacbff3a9c476af89dc2929d) - Show Agent Manager row actions only while hovering worktree and session rows.

- [#13092](https://github.com/Kilo-Org/kilocode/pull/13092) [`3e617c1`](https://github.com/Kilo-Org/kilocode/commit/3e617c12aa6204e3aea48ef692f1e5b6b3c35dfb) - Fix action button border artifacts in JetBrains Islands Light session dialogs.

- [#12433](https://github.com/Kilo-Org/kilocode/pull/12433) [`aadf773`](https://github.com/Kilo-Org/kilocode/commit/aadf773f281c837bf53a1978bb9d0ccc4ea5e707) - Show a Beta badge on the Agent Manager tool window tab.

- [#12433](https://github.com/Kilo-Org/kilocode/pull/12433) [`89532bb`](https://github.com/Kilo-Org/kilocode/commit/89532bb897102ca64369a67dd62513e72d92828b) - Show pull request titles and clearer multi-line badge tooltips in the Agent Manager worktree list.

- [#12433](https://github.com/Kilo-Org/kilocode/pull/12433) [`b2015b8`](https://github.com/Kilo-Org/kilocode/commit/b2015b864208601aa290a1c05c7eb1384e0e7034) - Keep the JetBrains plugin connected when the optional profile request returns Bad Request.

- [#13092](https://github.com/Kilo-Org/kilocode/pull/13092) [`06fc620`](https://github.com/Kilo-Org/kilocode/commit/06fc620ba01cd725345d4bc457a1acb67a65a820) - Refresh the session UI colors around three tunable roles — session background, code-block background (shared by code blocks, the prompt bubble, and the input), and foreground — and apply them correctly on first paint instead of only after switching themes.

- [#13092](https://github.com/Kilo-Org/kilocode/pull/13092) [`340172a`](https://github.com/Kilo-Org/kilocode/commit/340172af19bff6d31840984da600d4849b6db231) - Use a unified secondary text style for JetBrains session UI labels.

- [#12433](https://github.com/Kilo-Org/kilocode/pull/12433) [`e5193c5`](https://github.com/Kilo-Org/kilocode/commit/e5193c5493fb9b76e899aee7cb35ad7af9bf637a) - Fix the Agent Manager panel showing a deleted worktree again after switching tabs when the git removal did not actually succeed. Locked worktrees are now marked in the list, the delete dialog asks for explicit confirmation before force-removing a locked worktree, a failed deletion shows a notification with a one-click force-delete retry, and selecting a worktree opens a dedicated worktree session editor tab.

- [#12433](https://github.com/Kilo-Org/kilocode/pull/12433) [`38e8220`](https://github.com/Kilo-Org/kilocode/commit/38e822042c2fe9ee074f72a4001e8e2852e6ba9c) - Move the JetBrains Agent Manager selection to the neighbouring worktree after deleting the one on screen, instead of jumping unpredictably.

- [#12433](https://github.com/Kilo-Org/kilocode/pull/12433) [`319d1f4`](https://github.com/Kilo-Org/kilocode/commit/319d1f485917266cc4a56d620c903afa2e96125d) - Improve Agent Manager worktree activity refreshes and keep worktree list filtering responsive.

- [#12433](https://github.com/Kilo-Org/kilocode/pull/12433) [`15efe98`](https://github.com/Kilo-Org/kilocode/commit/15efe98cb8a36859acbd8aaac31b22d31d94d36e) - Match IntelliJ Project view open and focus behavior for Agent Manager worktrees and sessions.

- [#12433](https://github.com/Kilo-Org/kilocode/pull/12433) [`916548a`](https://github.com/Kilo-Org/kilocode/commit/916548a8cc55b69f9a9f08341db4569f6f7dcaeb) - Keep JetBrains Agent Manager worktrees in a stable creation order after switching panels or reloading.

- [#12433](https://github.com/Kilo-Org/kilocode/pull/12433) [`5b0acee`](https://github.com/Kilo-Org/kilocode/commit/5b0acee0167aa333895c611d6681a7ed40f7c777) - Show worktree sessions as deleting while removal is in progress and notify when deletion fails.

- [#12433](https://github.com/Kilo-Org/kilocode/pull/12433) [`a89936b`](https://github.com/Kilo-Org/kilocode/commit/a89936bf8e197358b8be6ce40a319a75d3478ae1) - Use the shared active list for session history rows with hover-revealed local delete actions.

- [#13092](https://github.com/Kilo-Org/kilocode/pull/13092) [`ff8e470`](https://github.com/Kilo-Org/kilocode/commit/ff8e47030057f6d3191ca4c1c26d374dceb4d8ff) - Always outline JetBrains prompt bubbles and use a rounder prompt bubble shape.

- [#12433](https://github.com/Kilo-Org/kilocode/pull/12433) [`a417b22`](https://github.com/Kilo-Org/kilocode/commit/a417b220fa75ceef14c2653afff2b227bb78757f) - Polish the JetBrains session prompt background, editor-tab focus ring, and centered jump-to-bottom button alignment.

- [#12433](https://github.com/Kilo-Org/kilocode/pull/12433) [`f5ff70e`](https://github.com/Kilo-Org/kilocode/commit/f5ff70ea3b26c9eb7994193cb9f8371691bdd73c) - Improve the New Worktree base branch selector with fuzzy matching, default fallback, and validation for unknown branches.

- [#13092](https://github.com/Kilo-Org/kilocode/pull/13092) [`9f1afe1`](https://github.com/Kilo-Org/kilocode/commit/9f1afe1057b0c15f9e123d992a7503d284d544df) - Refine transcript card spacing, plan-ready styling, and diff scrollbar layout, and remove the stray stripe and gap left by empty messages at the top of turns.

- [#12433](https://github.com/Kilo-Org/kilocode/pull/12433) [`c22ca3a`](https://github.com/Kilo-Org/kilocode/commit/c22ca3ab7bac81b638d1441f5ef52459e287e6c5) - Keep JetBrains chat sessions pinned to the bottom during viewport resizes, expandable view changes, and action dialog reveals when already following the transcript.

- [#13092](https://github.com/Kilo-Org/kilocode/pull/13092) [`706a3c3`](https://github.com/Kilo-Org/kilocode/commit/706a3c3ce74110f2c0433b7a416ee9ddc02770a4) - Keep JetBrains session prompts visible in themes where the panel and editor backgrounds match.

- [#13092](https://github.com/Kilo-Org/kilocode/pull/13092) [`0209c64`](https://github.com/Kilo-Org/kilocode/commit/0209c649fdf918b17b4e578dd70bc38befa5cd24) - Improve JetBrains session card header clicks and align raised content backgrounds with the editor surface.

- [#13092](https://github.com/Kilo-Org/kilocode/pull/13092) [`bf0c6c7`](https://github.com/Kilo-Org/kilocode/commit/bf0c6c7a9ecec955c0b367bcec722b28d00c49d6) - Keep JetBrains session status and copy controls visually bounded to the transcript area.

- [#13215](https://github.com/Kilo-Org/kilocode/pull/13215) [`ae3eb9b`](https://github.com/Kilo-Org/kilocode/commit/ae3eb9b405c4992cc3da9bbcb273e242887ca2ed) - Show the empty session panel for empty JetBrains worktree sessions.

- [#13092](https://github.com/Kilo-Org/kilocode/pull/13092) [`5496466`](https://github.com/Kilo-Org/kilocode/commit/5496466bff9a3a3e1e5cd9b964a1e3d61fb6130e) - Render the JetBrains session backdrop consistently and keep transcript hover backgrounds from getting stuck.

- [#12433](https://github.com/Kilo-Org/kilocode/pull/12433) [`5ab0ba2`](https://github.com/Kilo-Org/kilocode/commit/5ab0ba24b3934a04ad9dc02b0fc67cc888a34c0c) - Keep the Agent Manager worktree selection in sync with the active editor tab.

- [#12433](https://github.com/Kilo-Org/kilocode/pull/12433) [`89163e7`](https://github.com/Kilo-Org/kilocode/commit/89163e7e02bdf86b4c0f19bc6eba93e08d105afc) - Show Agent Manager worktree sessions with History-style activity badges, relative timestamps, and date sections.

## 7.5.0

### Minor Changes

- [#13015](https://github.com/Kilo-Org/kilocode/pull/13015) [`62923ad`](https://github.com/Kilo-Org/kilocode/commit/62923adb518371d1659ea65e5519768e4abf231b) - Include the active editor file, open files, visible files, and selected text in JetBrains chat context by default, with a Context settings toggle to disable it. Files matched by `.kilocodeignore` (or `.gitignore` plus `.env` files) are excluded, and the default shell is reported to the agent.

- [#12895](https://github.com/Kilo-Org/kilocode/pull/12895) [`a340d61`](https://github.com/Kilo-Org/kilocode/commit/a340d61716b6fdec89943bff438c151b513fd1f3) - Log whether the JetBrains plugin downloads Core or uses the bundled/cached version, and mark the Core version shown in the popup as "Bundled" when it wasn't downloaded.

### Patch Changes

- [#13040](https://github.com/Kilo-Org/kilocode/pull/13040) [`48c4a4a`](https://github.com/Kilo-Org/kilocode/commit/48c4a4af227572011bf44c172ab0ae86e0c2a429) - Ignore negative pricing entries from model catalogs and handle unpriced models gracefully in UI price formatting.

- [#12861](https://github.com/Kilo-Org/kilocode/pull/12861) [`a957cc3`](https://github.com/Kilo-Org/kilocode/commit/a957cc38031823ae923d5bf7cc406543e19124c6) - Avoid GitHub API rate-limit failures when the JetBrains plugin downloads the pinned Kilo CLI.

- [#12869](https://github.com/Kilo-Org/kilocode/pull/12869) [`cee2e36`](https://github.com/Kilo-Org/kilocode/commit/cee2e369f80ac5e8baa949ab7c789dcec831d886) - Fix dropping files into the JetBrains prompt so code files are added as readable file references and drops anywhere in the session panel feed the prompt attachments.

- [#13015](https://github.com/Kilo-Org/kilocode/pull/13015) [`74470aa`](https://github.com/Kilo-Org/kilocode/commit/74470aa8611cdb48e3dc6c2e0deaa027b9af46f9) - Render prompt attachments inside the sent message bubble with file chips, image previews, and selection-aware file opening.

- [#12862](https://github.com/Kilo-Org/kilocode/pull/12862) [`c47cfec`](https://github.com/Kilo-Org/kilocode/commit/c47cfeceebcd6b2ae5c0d416bde00f7e57449df8) - Improve JetBrains session transcript layout, icons, reverted-change summaries, and multi-hunk diff rendering.

- [#12909](https://github.com/Kilo-Org/kilocode/pull/12909) [`5e60473`](https://github.com/Kilo-Org/kilocode/commit/5e60473e768325ce4109ef1c07106e392b49427f) - Improve slash command completion to match separators, camel-case humps, and contained command names.

## 7.4.18

### Patch Changes

- [#12746](https://github.com/Kilo-Org/kilocode/pull/12746) [`1a506a7`](https://github.com/Kilo-Org/kilocode/commit/1a506a712c43d317a5a34b250df16845b641eff8) - Keep the JetBrains prompt send/stop button in sync when attachments are added or removed while a session is busy.

- [#12746](https://github.com/Kilo-Org/kilocode/pull/12746) [`64f0373`](https://github.com/Kilo-Org/kilocode/commit/64f0373056b75546a015816dc0f18b1e380ad93f) - Fix JetBrains diff views to show compact workspace-relative file paths and keep added-file content visible in large branch diffs.

- [#12746](https://github.com/Kilo-Org/kilocode/pull/12746) [`c1f6a75`](https://github.com/Kilo-Org/kilocode/commit/c1f6a75377b438edfc5c3b5dd85ebdc301302e7a) - Fix JetBrains chat transcripts rendering cropped when opening existing sessions.

## 7.5.0

### Minor Changes

- [#12612](https://github.com/Kilo-Org/kilocode/pull/12612) [`a103f4a`](https://github.com/Kilo-Org/kilocode/commit/a103f4abf91c2d3192c11f18d4a56f54b0dafe25) - Improve JetBrains session change tracking: show the files each assistant turn modified with expandable per-file diffs, open inline and branch diffs in a refreshable diff viewer, and surface branch changes in the session header.

## 7.5.0

### Minor Changes

- [#12518](https://github.com/Kilo-Org/kilocode/pull/12518) [`452d0eb`](https://github.com/Kilo-Org/kilocode/commit/452d0eb55f740e951cfd906375e22cf97250144c) - Publish a signed GitHub-hosted JetBrains plugin build with the CLI bundled for offline installation.

### Patch Changes

- [#12571](https://github.com/Kilo-Org/kilocode/pull/12571) [`9950739`](https://github.com/Kilo-Org/kilocode/commit/9950739e36b40a682c0a25173e62f5236e60f81a) - Allow sending prompts while a session is busy and show queued prompts with a remove action.

## 7.4.16

### Patch Changes

- [#12491](https://github.com/Kilo-Org/kilocode/pull/12491) [`2b13e7d`](https://github.com/Kilo-Org/kilocode/commit/2b13e7da2a6a776baeb2d797cd5aaeb07a526c0b) - Improve JetBrains diff previews by hiding hunk headers and adding full-path tooltips to clickable file links.

- [#12491](https://github.com/Kilo-Org/kilocode/pull/12491) [`5c526f1`](https://github.com/Kilo-Org/kilocode/commit/5c526f140b78b13608ad3855532f5215c0b29675) - Render edit tool results with a clickable file target and a highlighted, simplified diff view.

- [#12491](https://github.com/Kilo-Org/kilocode/pull/12491) [`73942c3`](https://github.com/Kilo-Org/kilocode/commit/73942c3f262dda53030d748e6c08f84db2384253) - Open edit tool file links directly when multiple files share the same name.

- [#12491](https://github.com/Kilo-Org/kilocode/pull/12491) [`dd31044`](https://github.com/Kilo-Org/kilocode/commit/dd3104400840e1b4641097bf892e25dfccfd592d) - Render multi-file apply_patch edits as a "Patch" with a file-count tag and one section per file, each showing a clickable filename link and its own changes badge aligned with the diff.

- [#12491](https://github.com/Kilo-Org/kilocode/pull/12491) [`79e606e`](https://github.com/Kilo-Org/kilocode/commit/79e606ebcbb15d20b5fde29d614f07270b1c0b3d) - Smooth out chat scrolling in large JetBrains sessions by only refreshing hover state for the message under the pointer.

- [#12491](https://github.com/Kilo-Org/kilocode/pull/12491) [`95ae0e0`](https://github.com/Kilo-Org/kilocode/commit/95ae0e0b3b066ec5ab60c36b7bcffb973a942872) - Improve chat scrolling performance in large JetBrains sessions.

- [#12491](https://github.com/Kilo-Org/kilocode/pull/12491) [`b2a3a8d`](https://github.com/Kilo-Org/kilocode/commit/b2a3a8dc10d5f579396e1bd76e16a0eef696bede) - Size edit and shell preview popovers to their content with a wider maximum width.

## 7.5.0

### Minor Changes

- [#12437](https://github.com/Kilo-Org/kilocode/pull/12437) [`af33ede`](https://github.com/Kilo-Org/kilocode/commit/af33eded9e4ac1988d218e911b5ff0d4e1b9d8b1) - Add Rules settings for instruction files and Claude Code compatibility. Fix cloud session history import failing with an HTTP 400 error.

- [#12416](https://github.com/Kilo-Org/kilocode/pull/12416) [`a9a9b78`](https://github.com/Kilo-Org/kilocode/commit/a9a9b78b97290e855cda3dd7118a429503802396) - Support viewing, opening, editing, deleting, and configuring JetBrains skill sources.

### Patch Changes

- [#12291](https://github.com/Kilo-Org/kilocode/pull/12291) [`0672375`](https://github.com/Kilo-Org/kilocode/commit/067237564a170e84bc60f42b50bcba99ba9fe0c3) - Improve the JetBrains permission dialog with clearer auto-approve rule actions, hints, and command styling.

- [#12291](https://github.com/Kilo-Org/kilocode/pull/12291) [`e9d0af5`](https://github.com/Kilo-Org/kilocode/commit/e9d0af577359e27728d4b47442d861ac2e5c6e1e) - Honor saved JetBrains bash permission rules when running with isolated dev storage.

## 7.4.12

### Patch Changes

- [#12191](https://github.com/Kilo-Org/kilocode/pull/12191) [`4d676b6`](https://github.com/Kilo-Org/kilocode/commit/4d676b68d2d0dd025c7d1a6684f49f3d03e9d12d) - Use Kilo Core for JetBrains @ file completion.

## 7.4.10

### Patch Changes

- [#12217](https://github.com/Kilo-Org/kilocode/pull/12217) [`d6b36a0`](https://github.com/Kilo-Org/kilocode/commit/d6b36a028cc0a4b7bfd158d75e287c110e2838f7) - Support editing custom OpenAI-compatible providers from JetBrains settings and replace their Disconnect action with Edit and Delete. Added or edited providers stay selected, and the custom provider dialog now closes after a successful save.

- [#12217](https://github.com/Kilo-Org/kilocode/pull/12217) [`6077c1c`](https://github.com/Kilo-Org/kilocode/commit/6077c1c3b36d4c5cd68f206fc146ca472d841c5e) - Fix adding a Custom OpenAI-Compatible Provider silently failing. The dialog now requires at least one model and reports save errors inline so you can correct your input and retry without re-entering the form.

- [#12217](https://github.com/Kilo-Org/kilocode/pull/12217) [`cae3270`](https://github.com/Kilo-Org/kilocode/commit/cae3270c9dacc4097a681539cf3e07cfadceaca7) - Match the model picker Close button styling to JetBrains dialog primary buttons.

- [#12217](https://github.com/Kilo-Org/kilocode/pull/12217) [`cae3270`](https://github.com/Kilo-Org/kilocode/commit/cae3270c9dacc4097a681539cf3e07cfadceaca7) - Use a trash icon for provider delete and show provider edit/delete actions on selection, matching the other settings lists.

## 7.4.6

### Patch Changes

- [#12215](https://github.com/Kilo-Org/kilocode/pull/12215) [`9f9509d`](https://github.com/Kilo-Org/kilocode/commit/9f9509dde55678c5f84b00741dca7f439237b467) - Scale the Kilo session UI with IntelliJ IDE zoom and presentation mode.

- [#12188](https://github.com/Kilo-Org/kilocode/pull/12188) [`349f972`](https://github.com/Kilo-Org/kilocode/commit/349f9723f55662ee4598d933c09264aae575df98) - Migrate legacy v5 markdown to-do lists into populated JetBrains To-dos cards.

- [#12188](https://github.com/Kilo-Org/kilocode/pull/12188) [`048a0ee`](https://github.com/Kilo-Org/kilocode/commit/048a0ee52e8a26930787e3d1fcf41b4a3b5bd57b) - Render tools from imported legacy v5 sessions in assistant turns instead of prompt bubbles.

- [#12188](https://github.com/Kilo-Org/kilocode/pull/12188) [`17b0b22`](https://github.com/Kilo-Org/kilocode/commit/17b0b22d4432276ac314a2bbe9751d52f765dd47) - Import legacy v5 JetBrains settings and sessions through the migration wizard.

- [#12188](https://github.com/Kilo-Org/kilocode/pull/12188) [`8a859e4`](https://github.com/Kilo-Org/kilocode/commit/8a859e49bdd0e15c9a3598945f48dbe1d48bc1b3) - Add a "Later" option to the legacy migration wizard that defers the prompt to the next startup, and stop reporting the language preference as migrated since it cannot be applied in this version.

- [#12214](https://github.com/Kilo-Org/kilocode/pull/12214) [`737993e`](https://github.com/Kilo-Org/kilocode/commit/737993e21c03f89ead970281915eeca5db0349ab) - Honor JetBrains certificate and proxy settings when downloading the CLI and fetching custom provider models.

- [#12180](https://github.com/Kilo-Org/kilocode/pull/12180) [`18e798e`](https://github.com/Kilo-Org/kilocode/commit/18e798e81cd3a6584c6820c9ac710ceac24d0a97) - Use the IntelliJ stop icon for the JetBrains prompt stop button.

- [#12180](https://github.com/Kilo-Org/kilocode/pull/12180) [`de06c40`](https://github.com/Kilo-Org/kilocode/commit/de06c407f91fd8131c6c703386b1684e3cf0e363) - Show elapsed time in the JetBrains progress footer while Kilo is working.

- [#12180](https://github.com/Kilo-Org/kilocode/pull/12180) [`b62105a`](https://github.com/Kilo-Org/kilocode/commit/b62105a6490b268526eca51ff139934f36d0d6b0) - Add a separator before the JetBrains prompt send button.

- [#12180](https://github.com/Kilo-Org/kilocode/pull/12180) [`b62105a`](https://github.com/Kilo-Org/kilocode/commit/b62105a6490b268526eca51ff139934f36d0d6b0) - Match the JetBrains prompt send-button right padding to the bottom padding.

- [#12180](https://github.com/Kilo-Org/kilocode/pull/12180) [`5c98a0d`](https://github.com/Kilo-Org/kilocode/commit/5c98a0d1d407efb06f92496fc66f1c823f12d577) - Fix JetBrains rollback and redo scrolling and align plan custom response font with the prompt input.

- [#12180](https://github.com/Kilo-Org/kilocode/pull/12180) [`18e798e`](https://github.com/Kilo-Org/kilocode/commit/18e798e81cd3a6584c6820c9ac710ceac24d0a97) - Match the JetBrains prompt send icon color to the scroll-to-bottom button across themes.

## 7.4.6

### Patch Changes

- [#12059](https://github.com/Kilo-Org/kilocode/pull/12059) [`42a4966`](https://github.com/Kilo-Org/kilocode/commit/42a49667a946a2f4f22df44b82aa5c3ff11f9aee) - Return keyboard focus to the JetBrains prompt after clicking inline session dialog actions.

- [#12105](https://github.com/Kilo-Org/kilocode/pull/12105) [`8ceeb0f`](https://github.com/Kilo-Org/kilocode/commit/8ceeb0fb990911f5dc4647f7f9d75b26f5ce0ec4) - Stop orphaned Kilo CLI processes when JetBrains IDEs close, including binaries that ignore graceful shutdown.

- [#12059](https://github.com/Kilo-Org/kilocode/pull/12059) [`39cec20`](https://github.com/Kilo-Org/kilocode/commit/39cec2063572368462acd3347bbf588991f366e2) - Refresh the JetBrains prompt input chrome when switching IDE themes.

- [#12059](https://github.com/Kilo-Org/kilocode/pull/12059) [`04a1aa1`](https://github.com/Kilo-Org/kilocode/commit/04a1aa1b123f1b64591786d32fd58a30019fe007) - Polish JetBrains prompt focus and copy toolbar positioning.

- [#12104](https://github.com/Kilo-Org/kilocode/pull/12104) [`c1b206b`](https://github.com/Kilo-Org/kilocode/commit/c1b206b161b8376355fdb2c16a7f4e972e7806fd) - Show rollback/redo progress inline (on the message and redo controls) with a cancel action instead of a full-screen loading overlay.

- [#12059](https://github.com/Kilo-Org/kilocode/pull/12059) [`7e7ab7e`](https://github.com/Kilo-Org/kilocode/commit/7e7ab7e795ca0922f16bfa549d088c23fe631c2f) - Support rollback and redo controls in JetBrains sessions and clarify when reverted changes can be redone.

- [#12059](https://github.com/Kilo-Org/kilocode/pull/12059) [`c1415d2`](https://github.com/Kilo-Org/kilocode/commit/c1415d2879bd7eb38910df43f7593cd641dbd343) - Clarify in JetBrains rollback that only the conversation was reverted when snapshots are disabled.

- [#12059](https://github.com/Kilo-Org/kilocode/pull/12059) [`eb8950c`](https://github.com/Kilo-Org/kilocode/commit/eb8950c1efc3386ebc479c09298187768c6e0cc5) - Polish JetBrains session message toolbar alignment, rollback icon, and copy tooltips.

- [#12059](https://github.com/Kilo-Org/kilocode/pull/12059) [`8ea3f10`](https://github.com/Kilo-Org/kilocode/commit/8ea3f10495e28c8a131b805d51f8f7524895148b) - Increase spacing before non-initial user prompts in the JetBrains session transcript.

## [Unreleased]

## [7.2.1] - 2026-12-28

### Added
- feat(cli): route hosted sessions through opaque local attachments by @kirillk in https://github.com/Kilo-Org/kilocode/pull/15358
- feat(agent-manager): let agents choose the worktree base branch by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/15482
- feat(cli): link custom router entries to platform benchmarks by @iscekic in https://github.com/Kilo-Org/kilocode/pull/15440
- feat: publish CLI as conda package via rattler-build by @zfralish in https://github.com/Kilo-Org/kilocode/pull/14465
- feat(cli): add hosted workspaces and cloud system feeds by @eshurakov in https://github.com/Kilo-Org/kilocode/pull/15509
- feat(jetbrains): add hosted Cloud sessions to Agent Manager by @kirillk in https://github.com/Kilo-Org/kilocode/pull/15531
- feat(jetbrains): label transcript messages for accessibility by @kirillk in https://github.com/Kilo-Org/kilocode/pull/15597
- feat(cli): publish an OpenShell variant of the Docker image by @DenisDupeyron in https://github.com/Kilo-Org/kilocode/pull/15640
- feat(vscode): add "Show Open Tabs" command by @sylwester-liljegren in https://github.com/Kilo-Org/kilocode/pull/14782
- feat(e2e): add IDE-neutral contracts and coordinator by @kirillk in https://github.com/Kilo-Org/kilocode/pull/15712
- feat(agent-manager): continue local worktrees in Cloud by @eshurakov in https://github.com/Kilo-Org/kilocode/pull/15703
- feat(jetbrains): organize worktrees in a shared active tree by @kirillk in https://github.com/Kilo-Org/kilocode/pull/15510
- feat(agent-manager): add Agent Manager splash by @jeremy0dell in https://github.com/Kilo-Org/kilocode/pull/15776
- feat(jetbrains): prove local and Cloud session open in e2e driver by @kirillk in https://github.com/Kilo-Org/kilocode/pull/15838
- feat(jetbrains): add Update from Base worktree action by @kirillk in https://github.com/Kilo-Org/kilocode/pull/15820
- feat(metrics): report marketplace installs and removals from the CLI for every client by @WebReflection in https://github.com/Kilo-Org/kilocode/pull/15905
- feat(jetbrains): highlight worktree row buttons on hover by @kirillk in https://github.com/Kilo-Org/kilocode/pull/15886
- feat(cli): expose hosted workspace profiles and empty creates by @kirillk in https://github.com/Kilo-Org/kilocode/pull/15929
- feat(jetbrains): add questions to prompt navigator by @kirillk in https://github.com/Kilo-Org/kilocode/pull/15883
- feat(jetbrains): add Cloud workspace management by @kirillk in https://github.com/Kilo-Org/kilocode/pull/15599
- feat(jetbrains): add transcript find by @kirillk in https://github.com/Kilo-Org/kilocode/pull/16021
- feat(jetbrains): add unified Agent Manager sections by @kirillk in https://github.com/Kilo-Org/kilocode/pull/16100
- feat(jetbrains): add dictation input by @kirillk in https://github.com/Kilo-Org/kilocode/pull/16138
- feat(jetbrains): organize Agent Manager sections and add dictation by @kirillk in https://github.com/Kilo-Org/kilocode/pull/16182
- feat(jetbrains): add section selection and voice input to dialogs by @kirillk in https://github.com/Kilo-Org/kilocode/pull/16174
- feat(cli): expose hosted workspace and linked-pr diffs by @kirillk in https://github.com/Kilo-Org/kilocode/pull/16198
- feat(ci): post to Slack when upstream has a v2 release that v2 lacks by @brunoagatao in https://github.com/Kilo-Org/kilocode/pull/16222
- feat(cli): expose hosted workspace pull request status by @kirillk in https://github.com/Kilo-Org/kilocode/pull/16184
- feat(cli): add the browser hub transport and native host install by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16274
- feat(agent-manager): show Cloud workspace PR status by @kirillk in https://github.com/Kilo-Org/kilocode/pull/16257
- feat(cli): add core telemetry level API by @kirillk in https://github.com/Kilo-Org/kilocode/pull/16342
- feat(jetbrains): add native Cloud workspace diffs by @kirillk in https://github.com/Kilo-Org/kilocode/pull/16284
- feat(cli): support additional repositories in Cloud workspaces by @kirillk in https://github.com/Kilo-Org/kilocode/pull/16465
- feat(secrets): export GitHub Actions secrets to Infisical by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16676
- feat(cli): add dormant UTS personal account commands by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16709
- feat(cli): browse Personal and Organization Cloud repositories by @kirillk in https://github.com/Kilo-Org/kilocode/pull/16704
- feat(jetbrains): run shell and compound configs in worktrees by @kirillk in https://github.com/Kilo-Org/kilocode/pull/16560
- feat(cli): support managed Kilo sign-in in serve by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16715
- feat(jetbrains): browse repositories in the active Cloud scope by @kirillk in https://github.com/Kilo-Org/kilocode/pull/16701
- feat(cli): prepare native UTS key custody by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16737
- feat(cli): add guided UTS reconnect for existing Kilo accounts by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16739
- feat(jetbrains): guided Reconnect Kilo for managed accounts by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16742
- feat(cli): enforce organization policy in Core v1 by @kirillk in https://github.com/Kilo-Org/kilocode/pull/16394
- feat(cli): managed Kilo catalog and inference over UTS by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16776
- feat(vscode): start sign-in from the IDE enrollment deep link by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16772
- feat(vscode): add the Reconnect Kilo action with post-profile confirmation by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16743
- feat(cli): connect presence with a scoped UTS token by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16788
- feat(cli): index with a scoped UTS Gateway token by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16789
- feat(cli): authorize organization permission policy reads with a scoped UTS grant by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16791
- feat(jetbrains): show voice recording controls above the prompt by @kirillk in https://github.com/Kilo-Org/kilocode/pull/16786
- feat(cli): enable remote with a scoped UTS token by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16790
- feat(cli): use scoped UTS tokens for hosted sessions and workspaces by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16792
- feat: remove autocomplete by @chrarnoldus in https://github.com/Kilo-Org/kilocode/pull/16698
- feat(cli): add personal remote sessions to the scoped roster by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16801
- feat(cli): enforce exclusive organization locks in Core by @kirillk in https://github.com/Kilo-Org/kilocode/pull/16787
- feat(vscode): respect organization policies in Core v1 clients by @kirillk in https://github.com/Kilo-Org/kilocode/pull/16877
- feat(cli): restore kilo cloud commands for managed accounts by @eshurakov in https://github.com/Kilo-Org/kilocode/pull/16892
- feat(cli): support headless device flow for select-organization by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16940
- feat(jetbrains): copy Markdown link addresses from chat by @kirillk in https://github.com/Kilo-Org/kilocode/pull/16879
- feat(cli): decode managed permission policy v2 by @kirillk in https://github.com/Kilo-Org/kilocode/pull/17109
- feat(cli): support organization-hosted sessions by @kirillk in https://github.com/Kilo-Org/kilocode/pull/17226
- feat(cli): enforce managed shell policy rules in Core v1 by @kirillk in https://github.com/Kilo-Org/kilocode/pull/17232
- feat(cli): enforce managed shell rules with a dedicated zsh parser by @kirillk in https://github.com/Kilo-Org/kilocode/pull/17257
- feat(provider): add Tinker Serving provider for v1 and v2 by @rgbkrk in https://github.com/Kilo-Org/kilocode/pull/17267
- feat(cli): enforce managed permissions on MCP and custom tools by @kirillk in https://github.com/Kilo-Org/kilocode/pull/17258
- feat(jetbrains): show background agents in the chat toolbar by @kirillk in https://github.com/Kilo-Org/kilocode/pull/17283
- feat(core): add display metadata fields to v2 model schema by @rgbkrk in https://github.com/Kilo-Org/kilocode/pull/17277
- feat(account): support RFC 9449 DPoP-Nonce retry in UTS client by @iscekic in https://github.com/Kilo-Org/kilocode/pull/17293
- feat: stop Kilo v1 once the machine has moved to v2 by @fpliger in https://github.com/Kilo-Org/kilocode/pull/17266
- feat(telemetry): track structured client flow failure events in kilo-telemetry by @iscekic in https://github.com/Kilo-Org/kilocode/pull/17505
- feat(jetbrains): honor managed permissions and one-time approvals by @kirillk in https://github.com/Kilo-Org/kilocode/pull/17483
- feat(env): onboard docs Vercel env vars into centralized env-config by @iscekic in https://github.com/Kilo-Org/kilocode/pull/17508
- feat(cli): handle organization policy in TUI by @kirillk in https://github.com/Kilo-Org/kilocode/pull/17509
- feat(permission): separate approval provenance from managed revalidation by @kirillk in https://github.com/Kilo-Org/kilocode/pull/17536
- feat(e2e): add shared Docker runner and managed-policy contract by @kirillk in https://github.com/Kilo-Org/kilocode/pull/17539
- feat(jetbrains): add lab consent bootstrap and auto-accept by @kirillk in https://github.com/Kilo-Org/kilocode/pull/17540
- feat(cli): adopt shared runner for TUI managed-policy lab by @kirillk in https://github.com/Kilo-Org/kilocode/pull/17549
- feat(vscode): add headless Docker runner for managed-policy E2E by @kirillk in https://github.com/Kilo-Org/kilocode/pull/17551
- feat(cli): expose saved workspace environments in session host by @kirillk in https://github.com/Kilo-Org/kilocode/pull/17576
- feat(jetbrains): allow single cloud-codeowners approval for RC releases by @iscekic in https://github.com/Kilo-Org/kilocode/pull/17580
- feat(jetbrains): select saved Cloud environment during workspace creation by @kirillk in https://github.com/Kilo-Org/kilocode/pull/17611

### Fixed
- fix(cli): harden browser and MCP OAuth URL handling by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/15383
- fix(cli): block compromised eMudhra certificates by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/15365
- fix(ci): pass security alerts to jq as files by @brunoagatao in https://github.com/Kilo-Org/kilocode/pull/15406
- fix(vscode): keep transcript selection on copy in VS Code 1.143 by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/15472
- fix(cli): update fff to 0.10.5 to bound watcher work on file bursts by @chrarnoldus in https://github.com/Kilo-Org/kilocode/pull/15434
- fix(cli): compact at the configured threshold and stop compaction loops by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/15479
- fix(cli): revert fff bump to 0.9.4 to unbreak release cross-compile by @zfralish in https://github.com/Kilo-Org/kilocode/pull/15506
- fix(cli): disable binary relocation in conda recipe by @zfralish in https://github.com/Kilo-Org/kilocode/pull/15524
- fix(cli): fire scheduled tasks once across processes sharing a data directory by @iscekic in https://github.com/Kilo-Org/kilocode/pull/15516
- fix(cli): keep a reply that another Kilo process is still writing by @iscekic in https://github.com/Kilo-Org/kilocode/pull/15515
- fix(cli): keep the real exit code of a failed background job by @mardausdennis in https://github.com/Kilo-Org/kilocode/pull/15081
- fix(cli): give chunked compaction the normal output budget by @mardausdennis in https://github.com/Kilo-Org/kilocode/pull/14976
- fix(lockfile): regenerate bun.lock and guard workspace version drift by @maphew in https://github.com/Kilo-Org/kilocode/pull/14625
- fix(indexing): prune ignored directories and bound LanceDB index growth by @maphew in https://github.com/Kilo-Org/kilocode/pull/14706
- fix(cli): preserve the parent user-agent when loading npm config by @Uddoo in https://github.com/Kilo-Org/kilocode/pull/15274
- fix(security): make Dependabot catch-all groups the lowest-priority match by @WebReflection in https://github.com/Kilo-Org/kilocode/pull/15540
- fix(nix): restore Kilo overlay and evaluate it on main by @lambertjosh in https://github.com/Kilo-Org/kilocode/pull/15571
- fix(nix): replace Node 20 and patch shared Brotli by @lambertjosh in https://github.com/Kilo-Org/kilocode/pull/15569
- fix(vscode): update Playwright runtime to 1.64.1 by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/15739
- fix(vscode): images not shown on kilo by @WebReflection in https://github.com/Kilo-Org/kilocode/pull/15741
- fix(security): submit bun.lock and Gradle graphs so Dependabot alerts on them by @WebReflection in https://github.com/Kilo-Org/kilocode/pull/15793
- fix(metrics): count every marketplace install and align item keys across IDEs by @WebReflection in https://github.com/Kilo-Org/kilocode/pull/15904
- fix(cli): skip plugin tools whose args cannot convert to JSON Schema by @zfralish in https://github.com/Kilo-Org/kilocode/pull/15921
- fix(release): download raw bun.lock in JetBrains pin bump by @kirillk in https://github.com/Kilo-Org/kilocode/pull/15946
- fix(cli): exchange credentials for cloud agent control tokens by @eshurakov in https://github.com/Kilo-Org/kilocode/pull/15988
- fix(cli): keep questions open when background results arrive by @lambertjosh in https://github.com/Kilo-Org/kilocode/pull/15987
- fix(jetbrains): use public hover key instead of internal RenderingUtil call by @kirillk in https://github.com/Kilo-Org/kilocode/pull/16076
- fix(jetbrains): fix freezes and crashes reported from IDE logs by @kirillk in https://github.com/Kilo-Org/kilocode/pull/16103
- fix(jetbrains): keep Agent Manager branch state fresh by @kirillk in https://github.com/Kilo-Org/kilocode/pull/16096
- fix(jetbrains): resolve row menu children through ActionManager by @kirillk in https://github.com/Kilo-Org/kilocode/pull/16167
- fix(jetbrains): reconcile worktree creation and preserve prompts by @kirillk in https://github.com/Kilo-Org/kilocode/pull/16181
- fix(release): avoid argv limit in JetBrains pin bump PRs by @kirillk in https://github.com/Kilo-Org/kilocode/pull/16252
- fix(jetbrains): stop reused worktrees inheriting old history by @kirillk in https://github.com/Kilo-Org/kilocode/pull/16250
- fix(jetbrains): show recording indicator on dictation button by @kirillk in https://github.com/Kilo-Org/kilocode/pull/16241
- fix(jetbrains): recover and reload Cloud sessions by @kirillk in https://github.com/Kilo-Org/kilocode/pull/16279
- fix(jetbrains): preserve collapsed Agent Manager sections by @kirillk in https://github.com/Kilo-Org/kilocode/pull/16343
- fix(provider): keep Gemini anyOf free of sibling keywords from type arrays by @rgbkrk in https://github.com/Kilo-Org/kilocode/pull/16346
- fix(jetbrains): use core telemetry level API by @kirillk in https://github.com/Kilo-Org/kilocode/pull/16293
- fix(agent-manager): ignore repeated worktree delete keys by @ykakade in https://github.com/Kilo-Org/kilocode/pull/14982
- fix(cli): finish shell calls after foreground exit by @kirillk in https://github.com/Kilo-Org/kilocode/pull/16449
- fix(jetbrains): address agent exceptions and UI freezes by @kirillk in https://github.com/Kilo-Org/kilocode/pull/16393
- fix(jetbrains): adopt only the session a follow-up answer created by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16454
- fix(ci): bind JetBrains publish runs to the release PR merge commit by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16403
- fix(core-config): keep valid settings when a config value is invalid by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16417
- fix(jetbrains): report backend fetch failures by status and size by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16413
- fix(jetbrains): surface a refused permission or question answer by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16406
- fix(vscode): standardize the Brazilian Portuguese MCP settings wording by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16451
- fix(vscode): preserve session state and prompt attribution by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16455
- fix(core): report integration OAuth attempt state for closed handles by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16470
- fix(jetbrains-build): use a dedicated connector for release archive downloads by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16407
- fix(vscode): refresh the provider view when the panel project changes by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16452
- fix(jetbrains): clear Cloud session state when signing out by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16409
- fix(jetbrains): resolve legacy migration provider identity once by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16450
- fix(kilo-console): write a tool action alongside new permission patterns by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16415
- fix(vscode): scope the auto-approve setting to the user by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16453
- fix(vscode): share one continuation check across permission replies by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16414
- fix(jetbrains): keep Cloud permission cards on allow once and reject by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16471
- fix(account): keep a stored account active when another one is removed by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16473
- fix(core-config): honor the MCP working directory and provider selection in v1 config by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16475
- fix(core): serialize credential refresh per stored connection by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16402
- fix(jetbrains): apply the gateway provider rule and clear disables in every scope by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16408
- fix(core): apply the secret file read policy to the explore agent by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16476
- fix(account): store the console server with each account by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16477
- fix(core): type the in-flight integration OAuth attempt completion result by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16483
- fix(vscode): require a known workspace root for file mention attachments by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16485
- fix(apply_patch): include move destinations in edit approvals and path guards by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16498
- fix(jetbrains): scope hosted attachments to one organization by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16501
- fix(jetbrains): keep a migrated provider key in its declared credential shape by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16500
- fix(core): bind write approvals to the target file by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16474
- fix(vscode): show approval card text in an escaped display form by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16484
- fix(core-config): add request header lowering to v1 provider options by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16486
- fix(cli): apply cross-process turn ownership to failed-turn recovery by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16505
- fix(account): retain an organization selection across sign-ins by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16513
- fix(tui): move the redo boundary by conversation order by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16507
- fix(jetbrains): keep automatic cleanup off after a one-off pass by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16503
- fix(vscode): confirm each immediate settings write with the host by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16487
- fix(kilo-console): read an agent rule set into one map per tool by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16517
- fix(vscode): report the applied account context after an organization switch by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16488
- fix(jetbrains): map migrated mode groups to CLI permission keys by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16416
- fix(vscode): apply the environment-file level to shell readers by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16491
- fix(cli): apply permission rules to workflow and subagent tool calls by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16499
- fix(jetbrains): report a failed profile read after an account step by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16443
- fix(vscode): settle the settings save on the host's answer to it by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16519
- fix(cli): pause session-export uploads while the ingest credential is rejected by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16506
- fix(vscode): remove a saved permission rule from the prompt by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16479
- fix(providers): validate provider endpoint inputs and keep the gateway credential by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16480
- fix(ci): set persist-credentials on JetBrains release checkouts by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16524
- fix(core): keep the stored refresh secret across a ChatGPT token refresh by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16523
- fix(core-config): align v1 permission block migration actions by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16516
- fix(ci): install release signing and publishing tools at fixed versions by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16522
- fix(vscode): require a resolved session directory for session actions by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16515
- fix(tui): scope sync store writes to the current workspace selection by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16512
- fix(vscode): persist auto-approve before enabling and verify each answer by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16518
- fix(llm): compose Cloudflare AI Gateway and provider credentials by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16511
- fix(cli): spread typed Gemini schema nodes into anyOf/oneOf branches by @romulorosa in https://github.com/Kilo-Org/kilocode/pull/16540
- fix(jetbrains): show counts and fix Agent Manager section dragging by @kirillk in https://github.com/Kilo-Org/kilocode/pull/16528
- fix(jetbrains): remove Cloud compute badges from Agent Manager tree by @kirillk in https://github.com/Kilo-Org/kilocode/pull/16527
- fix: prompt to sign in again when Kilo rejects the stored login by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/16556
- fix: tell a rejected Kilo login apart from an outage by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/16564
- fix(ci): restore native Intel Mac checks by @lambertjosh in https://github.com/Kilo-Org/kilocode/pull/16599
- fix(ci): scope v1 CLI build token to draft release uploads by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/16605
- fix(ci): use the static IP runner for v1 publishing by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/16610
- fix(ci): make v1 release permissions read-only by default by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/16606
- fix(ci): pin actions used to sign and publish v1 releases by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/16607
- fix(ci): pause kilo-bench for v1 prereleases by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/16611
- fix(ci): isolate v1 CLI builds from draft release uploads by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/16609
- fix(ci): waive kilo-bench for all v1 releases by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/16637
- fix(vscode): route Agent Manager sign-in actions to Profile panel by @WebReflection in https://github.com/Kilo-Org/kilocode/pull/16569
- fix(vscode): reconcile Agent Manager session and activity state after disposal by @WebReflection in https://github.com/Kilo-Org/kilocode/pull/16568
- fix(ci): restore kilo-bench smoke tests for prereleases by @lambertjosh in https://github.com/Kilo-Org/kilocode/pull/16622
- fix(vscode): avoid 300x150 webview collapse glitch when switching tabs by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/16640
- fix(jetbrains): preserve the selected chat model provider by @kirillk in https://github.com/Kilo-Org/kilocode/pull/16674
- fix(core): wait for Windows lock directory handoff by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16711
- fix(jetbrains): restore Cloud v2 transcript replay and streaming by @kirillk in https://github.com/Kilo-Org/kilocode/pull/16700
- fix(vscode): retain unavailable external model selections by @kirillk in https://github.com/Kilo-Org/kilocode/pull/16673
- fix(jetbrains): improve Agent Manager section drops and counts by @kirillk in https://github.com/Kilo-Org/kilocode/pull/16705
- fix(jetbrains): finish the exact managed sign-in attempt by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16720
- fix(vscode): cancel the exact managed sign-in attempt by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16721
- fix(ci): restore Git LFS auth for JetBrains releases by @kirillk in https://github.com/Kilo-Org/kilocode/pull/16751
- fix(ci): report sanitized Kilo review failure reasons by @kirillk in https://github.com/Kilo-Org/kilocode/pull/16748
- fix(jetbrains): remove CI wait races in workspace and cloud refresh by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16729
- fix(cli): send the organization binding with session diffs by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16781
- fix(ci): raise and configure the Kilo review diff limit by @kirillk in https://github.com/Kilo-Org/kilocode/pull/16759
- fix(jetbrains): restore solid Agent Manager section backgrounds by @kirillk in https://github.com/Kilo-Org/kilocode/pull/16800
- fix(jetbrains): hide badges on empty Agent Manager sections by @kirillk in https://github.com/Kilo-Org/kilocode/pull/16811
- fix(cli): show why a cloud request was rejected by @eshurakov in https://github.com/Kilo-Org/kilocode/pull/16823
- fix(vscode): reply with cold-start error when opening enrollment without a client by @WebReflection in https://github.com/Kilo-Org/kilocode/pull/16826
- fix(deps): pin cross-spawn to a patched release by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16832
- fix(core): make process cleanup markers atomic and signal-ready by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16731
- fix(release): sign macOS CLI binaries before packaging by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16775
- fix(cli): complete managed Kilo device sign-in in the TUI by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16756
- fix(auth): restore organization selection and revocation refresh on managed accounts by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16907
- fix(ci): publish prebuilt docs to Vercel from Actions by @lambertjosh in https://github.com/Kilo-Org/kilocode/pull/16920
- fix(cli): report the selected organization in kilo profile by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16933
- fix(ci): publish docs via keyless Vercel OIDC by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16937
- fix(account): surface UTS OAuth error_description on access_denied by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16977
- fix(account,provider,vscode): single-key vault, silent org switch, per-window org isolation, and catalog fallback by @iscekic in https://github.com/Kilo-Org/kilocode/pull/17000
- fix(cli,tui,vscode): fix kilo account personal, post-signin org state, and TUI signed-out/already-signed-in UX by @iscekic in https://github.com/Kilo-Org/kilocode/pull/17003
- fix(account,cli,tui): read org balance via org-scoped profile token with personal fallback by @iscekic in https://github.com/Kilo-Org/kilocode/pull/17006
- fix(account,permission,vscode): cache managed policy reads, retry SQLite lock, surface keyring and login errors by @iscekic in https://github.com/Kilo-Org/kilocode/pull/17012
- fix(ci): run main Marketplace OIDC check on GitHub-hosted runner by @iscekic in https://github.com/Kilo-Org/kilocode/pull/17048
- fix(cli): show selected organization in kilo account status by @iscekic in https://github.com/Kilo-Org/kilocode/pull/17053
- fix(cli): restore the default organization on managed sign-in by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/17060
- fix(release): use the production worker timeout in CLI smoke tests by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/17087
- fix(vscode,cli): restore managed Cloud Sessions reads and surface errors by @iscekic in https://github.com/Kilo-Org/kilocode/pull/17169
- fix(jetbrains): scope instance disposal to the disposed directory by @kirillk in https://github.com/Kilo-Org/kilocode/pull/17196
- fix(cli): keep required organization policies blocked by @kirillk in https://github.com/Kilo-Org/kilocode/pull/17199
- fix(cli): restore anonymous kilo-auto/free while signed out by @iscekic in https://github.com/Kilo-Org/kilocode/pull/17203
- fix(jetbrains): sign release changelog commits by @kirillk in https://github.com/Kilo-Org/kilocode/pull/17218
- fix(jetbrains): load managed account profiles by @kirillk in https://github.com/Kilo-Org/kilocode/pull/17219
- fix(cli,vscode): persist account-bound window default org and fix post-login switch race by @iscekic in https://github.com/Kilo-Org/kilocode/pull/17224
- fix(account): seamless org switching with device challenges and CLI SSO UX by @iscekic in https://github.com/Kilo-Org/kilocode/pull/17245
- fix(account): allow BUILTIN\Administrators owner in Windows account store ACL check by @iscekic in https://github.com/Kilo-Org/kilocode/pull/17261
- fix(cli): enforce managed rules across PowerShell aliases by @kirillk in https://github.com/Kilo-Org/kilocode/pull/17255
- fix(account): unblock locked-SSO sign-in, browser switch cancel, TUI/CLI device fallbacks, and account help by @iscekic in https://github.com/Kilo-Org/kilocode/pull/17254
- fix(session): preserve imported cloud history in prompt queue scope and importAndSend by @iscekic in https://github.com/Kilo-Org/kilocode/pull/17265
- fix(cli): accept optional token_type in UTS /introspect response (RFC 7662) by @iscekic in https://github.com/Kilo-Org/kilocode/pull/17268
- fix(cli): enforce zsh denials for ANSI-C quoted options by @kirillk in https://github.com/Kilo-Org/kilocode/pull/17271
- fix(jetbrains): harden signed changelog updates by @kirillk in https://github.com/Kilo-Org/kilocode/pull/17298
- fix(cli): enforce MCP policy in code mode by @kirillk in https://github.com/Kilo-Org/kilocode/pull/17299
- fix(cli): explain managed policy refusals by @kirillk in https://github.com/Kilo-Org/kilocode/pull/17301
- fix(jetbrains): refine session toolbar controls by @kirillk in https://github.com/Kilo-Org/kilocode/pull/17327
- fix(docs): remove UTF-8 BOM from customize page frontmatter by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17419
- fix(docs): correct tool availability and document missing tools by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17426
- fix(vscode): surface managed policy refusals by @kirillk in https://github.com/Kilo-Org/kilocode/pull/17356
- fix(jetbrains): reauthorize hosted organization access by @kirillk in https://github.com/Kilo-Org/kilocode/pull/17344
- fix(account): repair v7.9.0 required-org records and stop wiping auth.json on refresh by @iscekic in https://github.com/Kilo-Org/kilocode/pull/17494
- fix(jetbrains): show active to-do title only while working by @kirillk in https://github.com/Kilo-Org/kilocode/pull/17498
- fix(auth): retire inactive local grants on login and expose VS Code sign-out by @iscekic in https://github.com/Kilo-Org/kilocode/pull/17500
- fix(vscode,cli): silence notifications 403 and forward active model to commit-message by @iscekic in https://github.com/Kilo-Org/kilocode/pull/17501
- fix(auth): serialize in-process account lock in FIFO order and improve VS Code profile loading/recovery by @iscekic in https://github.com/Kilo-Org/kilocode/pull/17504
- fix(remote): re-advertise attached viewer sessions after remote re-enable by @iscekic in https://github.com/Kilo-Org/kilocode/pull/17507
- fix(jetbrains): show public repository hint and scope profile links by @kirillk in https://github.com/Kilo-Org/kilocode/pull/17506
- fix(cli): claim cloud-synced pre-7.9.0 sessions for verified managed owner by @iscekic in https://github.com/Kilo-Org/kilocode/pull/17526
- fix(cli): use managed account for remote cloud session clone and bind ingest owner by @iscekic in https://github.com/Kilo-Org/kilocode/pull/17527
- fix(security): upgrade vite to 7.3.8 / 8.4.4 for CVE-2026-140097 by @WebReflection in https://github.com/Kilo-Org/kilocode/pull/17247
- fix(jetbrains): replace internal popup and disposable APIs by @kirillk in https://github.com/Kilo-Org/kilocode/pull/17535
- fix(jetbrains): ignore subagent errors in worktree activity by @kirillk in https://github.com/Kilo-Org/kilocode/pull/17537
- fix(cli): restore managed audio transcription by @kirillk in https://github.com/Kilo-Org/kilocode/pull/17574
- fix(jetbrains): allow RC release self-approval by @kirillk in https://github.com/Kilo-Org/kilocode/pull/17587
- fix(jetbrains): require one independent approval for stable releases by @kirillk in https://github.com/Kilo-Org/kilocode/pull/17604
- fix(jetbrains): show hosted turn failure details by @kirillk in https://github.com/Kilo-Org/kilocode/pull/17605
- fix(ci): fix v2-port-tracker UTS auth and switch default model to DeepSeek V4.1 Flash by @iscekic in https://github.com/Kilo-Org/kilocode/pull/17610
- fix(jetbrains): preserve focus during worktree creation by @kirillk in https://github.com/Kilo-Org/kilocode/pull/17616
- fix(jetbrains): keep prompt navigator popup scrolled to hovered row by @kirillk in https://github.com/Kilo-Org/kilocode/pull/17629
- fix(jetbrains): refresh Cloud environments and prove switching by @kirillk in https://github.com/Kilo-Org/kilocode/pull/17631

### Changed
- release(jetbrains): v7.1.12 by @kilo-maintainer[bot] in https://github.com/Kilo-Org/kilocode/pull/15375
- chore(metrics): Track MCP sign-in outcomes and catalog OAuth requirements by @WebReflection in https://github.com/Kilo-Org/kilocode/pull/15234
- docs: auto-sync vscode with merged PRs (through 2026-10-23) by @github-actions[bot] in https://github.com/Kilo-Org/kilocode/pull/15193
- docs: auto-sync other with merged PRs (through 2026-10-20) by @github-actions[bot] in https://github.com/Kilo-Org/kilocode/pull/15194
- chore(deps): vite updated due launch-editor dependabot alerts by @WebReflection in https://github.com/Kilo-Org/kilocode/pull/15412
- chore(deps): DOMPurify updated due dependabot alerts by @WebReflection in https://github.com/Kilo-Org/kilocode/pull/15410
- chore(deps): Next.JS updated due dependabot alerts by @WebReflection in https://github.com/Kilo-Org/kilocode/pull/15420
- chore(deps): Storybook updated due dependabot alerts by @WebReflection in https://github.com/Kilo-Org/kilocode/pull/15423
- docs: add GMI Cloud provider page by @kilo-code-bot[bot] in https://github.com/Kilo-Org/kilocode/pull/15432
- chore(deps): MCP TypeScript SDK updated due dependabot alerts by @WebReflection in https://github.com/Kilo-Org/kilocode/pull/15430
- chore(deps): Vitest updated due dependabot alerts by @WebReflection in https://github.com/Kilo-Org/kilocode/pull/15437
- docs: auto-sync gateway with merged PRs (through 2026-10-25) by @github-actions[bot] in https://github.com/Kilo-Org/kilocode/pull/15140
- chore(deps): upgrade zod in kilo-vscode to 4.6.6+ by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/15483
- docs: auto-sync gateway with merged PRs (through 2026-10-27) by @github-actions[bot] in https://github.com/Kilo-Org/kilocode/pull/15491
- docs: describe paid-credit expiry by @iscekic in https://github.com/Kilo-Org/kilocode/pull/15128
- docs: auto-sync cloud-mobile with merged PRs (through 2026-10-27) by @github-actions[bot] in https://github.com/Kilo-Org/kilocode/pull/15048
- chore(deps-dev): bump happy-dom from 20.8.9 to 21.0.4 in /packages/kilo-vscode by @dependabot[bot] in https://github.com/Kilo-Org/kilocode/pull/15477
- docs: document conda rc/main labels in RELEASING by @zfralish in https://github.com/Kilo-Org/kilocode/pull/15530
- chore(skills): add generic IntelliJ sandbox setup by @eshurakov in https://github.com/Kilo-Org/kilocode/pull/15535
- chore(jetbrains): bump CLI pin to v7.8.20 by @kilo-maintainer[bot] in https://github.com/Kilo-Org/kilocode/pull/15511
- chore(jetbrains): bump CLI pin to v7.8.22 by @kilo-maintainer[bot] in https://github.com/Kilo-Org/kilocode/pull/15529
- chore(jetbrains): bump commonmark to 0.30.1 by @WebReflection in https://github.com/Kilo-Org/kilocode/pull/15538
- chore(jetbrains): fail fast when Kotlin and the RPC compiler plugin diverge by @WebReflection in https://github.com/Kilo-Org/kilocode/pull/15546
- release(jetbrains): v7.2.1-rc.1 by @kilo-maintainer[bot] in https://github.com/Kilo-Org/kilocode/pull/15567
- docs(kilo-docs): update Kilo Desktop docs for 0.1.15 by @MihaelaStoica in https://github.com/Kilo-Org/kilocode/pull/15638
- docs: auto-sync cloud-web with merged PRs (through 2026-10-27) by @github-actions[bot] in https://github.com/Kilo-Org/kilocode/pull/14655
- docs(kilo-docs): replace dead Windsurf rules directory link by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/15663
- chore(jetbrains): bump gradle-wrapper from 9.8.1 to 9.8.2 in /packages/kilo-jetbrains in the jetbrains-minor-patch group across 1 directory by @dependabot[bot] in https://github.com/Kilo-Org/kilocode/pull/15549
- chore(jetbrains): bump the okhttp-minor-patch group in /packages/kilo-jetbrains with 3 updates by @dependabot[bot] in https://github.com/Kilo-Org/kilocode/pull/15614
- chore(jetbrains): bump the markdown-minor-patch group in /packages/kilo-jetbrains with 4 updates by @dependabot[bot] in https://github.com/Kilo-Org/kilocode/pull/15615
- chore(deps): bump glob from 13.0.5 to 14.0.2 in /packages/core by @dependabot[bot] in https://github.com/Kilo-Org/kilocode/pull/15678
- chore(deps): bump minimatch from 10.2.6 to 11.0.1 in /packages/opencode by @dependabot[bot] in https://github.com/Kilo-Org/kilocode/pull/15677
- chore(deps): glob updated due dependabot alerts by @WebReflection in https://github.com/Kilo-Org/kilocode/pull/15762
- chore(deps): axios updated due dependabot alerts by @WebReflection in https://github.com/Kilo-Org/kilocode/pull/15801
- chore(deps): xmldom updated due dependabot alerts by @WebReflection in https://github.com/Kilo-Org/kilocode/pull/15802
- chore(deps): undici updated due dependabot alerts by @WebReflection in https://github.com/Kilo-Org/kilocode/pull/15805
- chore(deps): fast-xml-parser and fast-uri updated due dependabot alerts by @WebReflection in https://github.com/Kilo-Org/kilocode/pull/15803
- chore(deps): seroval updated due dependabot alerts by @WebReflection in https://github.com/Kilo-Org/kilocode/pull/15811
- chore(deps): proxy-addr and shell-quote updated due dependabot alerts by @WebReflection in https://github.com/Kilo-Org/kilocode/pull/15816
- chore(deps): hono updated due dependabot alerts by @WebReflection in https://github.com/Kilo-Org/kilocode/pull/15819
- chore(deps): resolve remaining high audit advisories by @WebReflection in https://github.com/Kilo-Org/kilocode/pull/15821
- chore(deps): resolve remaining moderate and low audit advisories by @WebReflection in https://github.com/Kilo-Org/kilocode/pull/15830
- test(jetbrains): add split-mode UI e2e adapter by @kirillk in https://github.com/Kilo-Org/kilocode/pull/15822
- chore(deps): JetBrains build dependencies updated due dependabot alerts by @WebReflection in https://github.com/Kilo-Org/kilocode/pull/15842
- docs: note that main is not accepting new features by @gil-kilo in https://github.com/Kilo-Org/kilocode/pull/15824
- test(jetbrains): add headless local/cloud e2e runner by @kirillk in https://github.com/Kilo-Org/kilocode/pull/15873
- chore(test): raise default test timeout for client and httpapi-codegen by @gil-kilo in https://github.com/Kilo-Org/kilocode/pull/15879
- test(jetbrains): prove prompt streaming in both lanes by @kirillk in https://github.com/Kilo-Org/kilocode/pull/15877
- test(vscode): wait for RTL splash cards before measuring by @jeremy0dell in https://github.com/Kilo-Org/kilocode/pull/15887
- chore(jetbrains): bump org.kodein.di:kodein-di-jvm from 7.26.1 to 7.33.0 in /packages/kilo-jetbrains in the jetbrains-minor-patch group across 1 directory by @dependabot[bot] in https://github.com/Kilo-Org/kilocode/pull/15851
- chore(jetbrains): bump CLI pin to v7.8.28 by @kirillk in https://github.com/Kilo-Org/kilocode/pull/15945
- chore(jetbrains): ignore Kotlin minor bumps until RPC plugin supports 2.4 by @brunoagatao in https://github.com/Kilo-Org/kilocode/pull/16002
- release(jetbrains): v7.2.1-rc.2 by @kilo-maintainer[bot] in https://github.com/Kilo-Org/kilocode/pull/16066
- test(jetbrains): remove flaky timing from worktree tests by @kirillk in https://github.com/Kilo-Org/kilocode/pull/16084
- release(jetbrains): v7.2.1-rc.3 by @kilo-maintainer[bot] in https://github.com/Kilo-Org/kilocode/pull/16079
- docs: auto-sync gateway with merged PRs (through 2026-11-12) by @github-actions[bot] in https://github.com/Kilo-Org/kilocode/pull/15725
- docs: auto-sync cloud-web with merged PRs (through 2026-11-12) by @github-actions[bot] in https://github.com/Kilo-Org/kilocode/pull/15726
- [AISAGE-789] fix(cli): settle Kilo charge from usage.cost, upstream cost only for BYOK by @chrarnoldus in https://github.com/Kilo-Org/kilocode/pull/16098
- [AISAGE-706] fix(kilo-gateway): prefer reasoning_options over legacy variants by @chrarnoldus in https://github.com/Kilo-Org/kilocode/pull/16097
- [AISAGE-1089] feat(autocomplete): retire Mercury models and make Codestral the default by @chrarnoldus in https://github.com/Kilo-Org/kilocode/pull/16080
- docs: auto-sync gateway with merged PRs (through 2026-11-13) by @github-actions[bot] in https://github.com/Kilo-Org/kilocode/pull/16141
- release(jetbrains): v7.2.1-rc.5 by @kilo-maintainer[bot] in https://github.com/Kilo-Org/kilocode/pull/16164
- release(jetbrains): v7.2.1-rc.6 by @kilo-maintainer[bot] in https://github.com/Kilo-Org/kilocode/pull/16170
- docs(kilo-docs): update Kilo Desktop docs for 0.1.16 by @MihaelaStoica in https://github.com/Kilo-Org/kilocode/pull/16172
- docs: reference organization analytics API by @alexkgold in https://github.com/Kilo-Org/kilocode/pull/16162
- release(jetbrains): v7.2.1-rc.7 by @kilo-maintainer[bot] in https://github.com/Kilo-Org/kilocode/pull/16197
- chore(deps): hono updated due dependabot alerts by @WebReflection in https://github.com/Kilo-Org/kilocode/pull/16210
- chore(deps): node-forge updated due dependabot alerts by @WebReflection in https://github.com/Kilo-Org/kilocode/pull/16212
- chore(deps): fast-xml-parser updated due dependabot alerts by @WebReflection in https://github.com/Kilo-Org/kilocode/pull/16228
- chore(jetbrains): bump the markdown-minor-patch group across 1 directory with 4 updates by @dependabot[bot] in https://github.com/Kilo-Org/kilocode/pull/16052
- chore(jetbrains): bump org.jetbrains.intellij.platform from 2.19.0 to 2.20.0 in /packages/kilo-jetbrains in the intellij-minor-patch group across 1 directory by @dependabot[bot] in https://github.com/Kilo-Org/kilocode/pull/16048
- docs: refresh desktop guidance by @owenprice-anaconda in https://github.com/Kilo-Org/kilocode/pull/16242
- docs: redact desktop screenshot identifiers by @owenprice-anaconda in https://github.com/Kilo-Org/kilocode/pull/16243
- chore(jetbrains): bump CLI pin to v7.8.30 by @kirillk in https://github.com/Kilo-Org/kilocode/pull/16251
- docs: auto-sync cloud-web with merged PRs (through 2026-11-17) by @github-actions[bot] in https://github.com/Kilo-Org/kilocode/pull/16142
- docs(kilo-docs): clarify product telemetry controls by client by @lambertjosh in https://github.com/Kilo-Org/kilocode/pull/16254
- release(jetbrains): v7.2.1-rc.8 by @kilo-maintainer[bot] in https://github.com/Kilo-Org/kilocode/pull/16275
- revert: "feat(cli): add the browser hub transport and native host install" by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16278
- docs(kilo-docs): explain Claude sign-in and linked billing by @lambertjosh in https://github.com/Kilo-Org/kilocode/pull/16283
- docs(kilo-docs): update Kilo Desktop docs for 1.0.0 by @MihaelaStoica in https://github.com/Kilo-Org/kilocode/pull/16281
- docs: auto-sync cloud-mobile with merged PRs (through 2026-11-19) by @github-actions[bot] in https://github.com/Kilo-Org/kilocode/pull/15936
- chore(jetbrains): bump CLI pin to v7.8.31 by @kilo-maintainer[bot] in https://github.com/Kilo-Org/kilocode/pull/16384
- docs(jetbrains): document exception and freeze report locations by @kirillk in https://github.com/Kilo-Org/kilocode/pull/16381
- release(jetbrains): v7.2.1-rc.9 by @kilo-maintainer[bot] in https://github.com/Kilo-Org/kilocode/pull/16391
- ci: retry a release-watch sync until it completes by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16404
- refactor(docs-sync): declare the headless agent scope in the committed policy by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16405
- test(jetbrains): wait on observed state in four timing-sensitive tests by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16478
- test(vscode): repair two unit tests left stale by earlier changes by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16490
- test(vscode): repair two unit-test harnesses by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16495
- ci(nix-hashes): scope each job's repository permission to what it uses by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16520
- chore(ci): move v1 workflows to Blacksmith and retire screenshot CI by @lambertjosh in https://github.com/Kilo-Org/kilocode/pull/16580
- ci: drop unused secret pass-through and dead workflows by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16586
- ci: keep org and Kilo credentials out of fork-triggered workflows by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16587
- chore(vscode): use trusted publishing for Marketplace releases by @lambertjosh in https://github.com/Kilo-Org/kilocode/pull/16572
- ci(vscode): run Marketplace publishing in the release environment by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16596
- chore(vscode): use trusted publishing for Open VSX releases by @lambertjosh in https://github.com/Kilo-Org/kilocode/pull/16598
- chore(release): waive bench for the 7.8.34 prerelease by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/16603
- ci: scope CI credentials per job and build release jobs from a clean state by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16604
- ci(release): bind published files to producer digests and check the draft before publishing by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16616
- ci(release): describe signed Windows zips and upload every release asset before publishing by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16620
- ci: add the kilo-credentials action for STS secret bundles by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16621
- ci: add an STS bundle check to nix-hashes by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16625
- ci: read the maintainer app key from STS in nix-hashes and JetBrains prepare by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16629
- chore(release): pause conda publishing by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/16612
- docs(release): note that published releases are immutable by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16644
- ci: one-shot workflow to copy nine GitHub secrets to Infisical (delete after use) by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16647
- chore(jetbrains): bump CLI pin to v7.8.40 by @kilo-maintainer[bot] in https://github.com/Kilo-Org/kilocode/pull/16638
- ci: remove the one-shot secret copy workflow by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16653
- ci: update AUR and Homebrew from a release-keys job with STS credentials by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16651
- ci: push the release commit from a release-keys job and split the publish job by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16652
- ci: read the notifier and triage credentials from STS by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16654
- ci: stop passing the PostHog key to docs check builds by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16656
- ci: read the JetBrains release keys from STS by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16655
- ci(docs-sync): publish from a separate job with a checked handoff by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16658
- ci(docs-sync): read the publishing app key from sts by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16664
- ci: migrate supported Kilocode jobs to Blacksmith by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16685
- test(vscode): pin the CLI account contract and token-issuer pass-through by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16706
- ci: prefer the community sweep channel variable by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16678
- ci: keep the OpenCode release watcher credential-free by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16730
- test(cli): remove startup deadline from stdin regression by @kirillk in https://github.com/Kilo-Org/kilocode/pull/16740
- ci: run Kilo code reviews on Blacksmith by @kirillk in https://github.com/Kilo-Org/kilocode/pull/16735
- release(jetbrains): v7.2.1-rc.10 by @kilo-maintainer[bot] in https://github.com/Kilo-Org/kilocode/pull/16754
- chore(ci): remove the dormant OpenCode release-watch workflow by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16755
- release(jetbrains): v7.2.1-rc.11 by @kilo-maintainer[bot] in https://github.com/Kilo-Org/kilocode/pull/16783
- release(jetbrains): v7.2.1-rc.12 by @kilo-maintainer[bot] in https://github.com/Kilo-Org/kilocode/pull/16798
- release(jetbrains): v7.2.1-rc.13 by @kilo-maintainer[bot] in https://github.com/Kilo-Org/kilocode/pull/16808
- ci: exchange release smoke OIDC for scoped credentials by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16807
- release(jetbrains): v7.2.1-rc.14 by @kilo-maintainer[bot] in https://github.com/Kilo-Org/kilocode/pull/16813
- ci: remove the release smoke test by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16815
- ci: retire the dormant fork-triggered code reviewer by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16784
- docs(kilo-docs): fill Azure Foundry and BYOK provider gaps by @chrarnoldus in https://github.com/Kilo-Org/kilocode/pull/16827
- ci(sts): mint per-invocation 10m gateway tokens via STS and UTS for docs-sync and v2-port-tracker by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16828
- chore(ci): retire the step-1 GitHub secrets exporter by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16834
- chore(codeowners): own .github and drop unknown upstream owners by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16833
- ci(commits): create bot commits through the GitHub API so they are signed by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16835
- chore(deps): add weekly grouped GitHub Actions updates by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16836
- ci: pin GitHub Actions to full commit SHAs by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16830
- chore(codeowners): add kirillk and marius-kilocode as .github owners by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16843
- ci(sts): mint GitHub App tokens through STS in kilocode workflows by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16841
- revert(ci): mint GitHub App tokens through STS in kilocode workflows by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16845
- ci: pass workflow expressions to run steps through env by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16847
- ci(sts): re-apply STS GitHub App token minting in workflows by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16848
- chore(ci): remove KILOCODE_MAINTAINER_APP_KEY from the kilo-credentials action by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16855
- chore(sts): remove community-sweep Slack secret fallback and legacy disabled workflows by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16865
- ci(signing): read Azure Key Vault OIDC identifiers from repository vars by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16866
- refactor(auth): complete UTS-only cutover and fix CLI UTS regressions by @iscekic in https://github.com/Kilo-Org/kilocode/pull/16867
- docs(kilo-docs): update Kilo Desktop docs for 1.0.1 by @MihaelaStoica in https://github.com/Kilo-Org/kilocode/pull/16895
- docs(kilo-docs): list supported payment methods by @lambertjosh in https://github.com/Kilo-Org/kilocode/pull/16831
- docs(gateway): add third-party OAuth 2.1 integration guide by @iscekic in https://github.com/Kilo-Org/kilocode/pull/17011
- docs(kilo-docs): update Kilo Desktop docs for 1.0.2 by @MihaelaStoica in https://github.com/Kilo-Org/kilocode/pull/17010
- docs(gateway): note Kilo-assigned partner client IDs in OAuth 2.1 guide by @iscekic in https://github.com/Kilo-Org/kilocode/pull/17029
- docs(kilo-docs): add unlisted v2 docs skeleton and Day-1 guides by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/16954
- docs(kilo-docs): clarify credit fees and Desktop engine by @alexkgold in https://github.com/Kilo-Org/kilocode/pull/17005
- test(sdk-next): isolate embedded test location and disable background watchers by @WebReflection in https://github.com/Kilo-Org/kilocode/pull/17068
- chore(jetbrains): bump CLI pin to v7.9.0 by @kilo-maintainer[bot] in https://github.com/Kilo-Org/kilocode/pull/17097
- ci(release): use dedicated kilo-release-committer app for release-push by @iscekic in https://github.com/Kilo-Org/kilocode/pull/17091
- chore(sts): cut over STS actions and scripts to https://sts.kilo-sts.dev by @iscekic in https://github.com/Kilo-Org/kilocode/pull/17107
- release(jetbrains): v7.2.1-rc.15 by @kirillk in https://github.com/Kilo-Org/kilocode/pull/17210
- release(jetbrains): v7.2.1-rc.16 by @kilo-maintainer[bot] in https://github.com/Kilo-Org/kilocode/pull/17221
- docs(gateway): document Organization Service Accounts for OAuth 2.1, Workload OIDC, and bot keys by @iscekic in https://github.com/Kilo-Org/kilocode/pull/17249
- chore(jetbrains): bump CLI pin to v7.9.1 by @kilo-maintainer[bot] in https://github.com/Kilo-Org/kilocode/pull/17252
- docs(gateway): align public OAuth 2.1 guide with UTS compliance updates by @iscekic in https://github.com/Kilo-Org/kilocode/pull/17253
- chore(ci): temporarily disable jetbrains-pin job in publish workflow by @iscekic in https://github.com/Kilo-Org/kilocode/pull/17256
- release(jetbrains): v7.2.1-rc.17 by @kilo-maintainer[bot] in https://github.com/Kilo-Org/kilocode/pull/17264
- docs(mcp): update VS Code MCP guide settings UI, timeouts, and SSE config by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17273
- chore(docs): retire legacy docs-sync workflow in favor of kwf docs maintainer by @iscekic in https://github.com/Kilo-Org/kilocode/pull/17278
- docs(cli): use kilo account login in CLI quickstart by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17272
- docs(gateway): document UTS OpenID Connect Core 1.0 provider and CIMD updates by @iscekic in https://github.com/Kilo-Org/kilocode/pull/17279
- docs: correct small_model fallback and Kilo Gateway disable guidance by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17281
- chore(jetbrains): bump CLI pin to v7.9.3 by @kirillk in https://github.com/Kilo-Org/kilocode/pull/17282
- docs: document JetBrains product telemetry opt-out controls by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17284
- docs: align session history, CLI chat controls, and session goals with current behavior by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17285
- docs(desktop): document OS truststore override of machine-wide ssl_verify in Conda docs by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17288
- docs: fix default tool permissions and remove nonexistent todoread tool in How Tools Work by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17290
- docs(desktop): align local model coding tools and context length docs with behavior by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17289
- test(cli): wait for running tool part before snapshotting goal transcript by @rgbkrk in https://github.com/Kilo-Org/kilocode/pull/17275
- docs(kilo-docs): remove retired Auto-Triage page and add redirect by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17295
- docs(tools): align tool overview and semantic_search docs with runtime behavior by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17296
- test(schema): tighten Model.Fact and display metadata contract tests by @rgbkrk in https://github.com/Kilo-Org/kilocode/pull/17294
- docs(gateway): document PAR, RAR, RFC 9470, ID-JAG, and OIDC logout by @iscekic in https://github.com/Kilo-Org/kilocode/pull/17291
- docs: fix Cost Controls guide settings references, add Session Cost Alert, and resolve example contradictions by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17297
- docs(mcp): document Streamable HTTP transport and SSE deprecation by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17300
- docs(gateway): fix rate-limiting scope and credit purchase URL by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17302
- release(jetbrains): v7.2.1-rc.19 by @kilo-maintainer[bot] in https://github.com/Kilo-Org/kilocode/pull/17303
- docs(kilo-docs): fix relative links in What is MCP guide by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17304
- docs(getting-started): update Getting Started overview with live Cloud Agent web access and Kilo Desktop by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17305
- docs(getting-started): replace end-of-life Kilo Deploy link with Security Agent by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17307
- docs(auth): document organization switching, device-code SSO, and headless keyring fallback by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17306
- docs(desktop): document automatic compaction, workspace agents, and AGENTS.md in quickstart by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17310
- docs(collaborate): align team roles, seat rules, and audit logs with cloud behavior by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17309
- docs: explain GitHub IP allow lists for fixed egress by @eshurakov in https://github.com/Kilo-Org/kilocode/pull/17313
- docs(kilo-docs): sync BYOK providers and Vertex AI credentials by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17312
- docs(vscode): update What's New for codebase indexing and Auto-Approve by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17315
- docs(auto-model): document Platform routing mode and Custom routers by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17316
- docs(gateway): update TypeSafe System One model, routing, BYOK, and limit details by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17317
- docs(teams): update Organization Dashboard navigation and gateway availability docs by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17318
- docs(gateway): align authentication and auto-model docs with gateway behavior by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17319
- docs: update Model Access Controls with Advanced policies tab and Admin permissions by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17321
- docs(collaborate): remove obsolete verified-domain auto-join documentation by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17323
- docs: update Groups / Policies documentation for Admin role, UI labels, and managed permission policies by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17324
- test: verify managed policy release artifacts by @kirillk in https://github.com/Kilo-Org/kilocode/pull/17308
- docs(kilo-docs): document personal access tokens and organization bot keys for Kilo Gateway by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17326
- docs(kilo-docs): update minimum VS Code version in installation troubleshooting by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17325
- docs(faq): document CLI organization-switching commands and SSO challenge flow by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17329
- docs(gateway): document missing public AI Gateway API endpoints by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17328
- docs(mcp): update CLI default timeout and add logout and debug subcommands by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17330
- docs(kilo-docs): add Bitbucket Cloud Code Reviews documentation by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17331
- docs: replace legacy Architect mode references with Plan mode in cost efficiency guide by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17334
- docs(desktop): update Agent Behavior MCP filters, statuses, and Refresh tools by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17335
- docs: clarify voice transcription audio capture and remove unimplemented feature claims by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17337
- docs(gateway): align HTTP 402 and 429 error response schemas with live gateway payloads by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17338
- ci(release): streamline core and JetBrains release approvals by @iscekic in https://github.com/Kilo-Org/kilocode/pull/17336
- docs(kilo-docs): update Kilo Desktop docs for 1.0.3 by @MihaelaStoica in https://github.com/Kilo-Org/kilocode/pull/17343
- docs(kilo-docs): clarify gateway spending caps, rate limits, and errors by @chrarnoldus in https://github.com/Kilo-Org/kilocode/pull/17346
- docs(cli): document kilo account command and fix cloud start --org-id description by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17276
- Update model selection guidance for Plan mode and current output-limit configuration by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17347
- docs(collaborate): add Organization Service Accounts guide by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17348
- docs(auth): align organization sign-in and VS Code switching docs by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17350
- docs: correct Code Actions Agent Manager routing by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17351
- Sync Automate and MCP overview docs with current navigation and transports by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17353
- docs(kilo-docs): update Enhance Prompt, Git Commit Generation, and Task Todo List documentation by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17287
- docs(kilo-docs): fix broken local configuration import anchor by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17355
- Fix obsolete fork shared session CLI command in docs by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17354
- Correct Service Account spend-cap behavior and creation procedure by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17364
- Document SSO domain-closed team invitation and enablement rules by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17365
- docs(cli): clarify what `kilo run --auto` approves by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17366
- docs: Align adoption dashboard controls and score signals with current behavior by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17367
- docs: correct VS Code telemetry precedence and settings instructions by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17369
- Correct desktop local model default context length documentation by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17368
- docs: correct enterprise permission policy editor tabs and constraints by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17370
- Align Teams and Enterprise Model Access docs with current UI by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17371
- docs(desktop): document moved-to-Kilo-v2 blocking dialog in troubleshooting by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17372
- Document Kilo v1 stop behavior and restore steps after moving to v2 by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17373
- Fix broken Token Limits section anchor in custom models docs by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17374
- docs(oauth): document prompt=create, prompt_values_supported, acr claim, and resource_documentation by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17333
- docs(v2): correct permission action names in config docs by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17386
- docs(teams): reflect current organization trial and subscription flow by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17385
- docs(kilo-docs): fix permission rule order in .kilocodeignore examples by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17384
- docs: correct permission rule ordering examples and macOS case matching guidance by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17387
- docs(vertex): replace deprecated Claude model in CLI example by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17389
- docs(adoption-dashboard): correct score signals and dashboard controls by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17388
- docs(architecture): correct automation service inventory and security sync by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17390
- docs(ai-providers): document native v0 provider and current models by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17391
- docs(collaborate): qualify Teams plan pricing by billing cycle by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17393
- docs: correct message feedback privacy disclosure by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17395
- docs(kilo-docs): fix Ollama baseURL nesting and context window guidance by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17392
- docs(v2): correct permission, sandbox, and auto-approve docs by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17397
- docs(v2): align v2 overview and migration guide with shipped behavior by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17396
- docs(cloudflare): fix nonexistent kilo auth commands by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17398
- docs(gateway): fix OAuth, Gemini, transcription, and BYOK accuracy by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17394
- docs(ai-providers): correct Atomic Chat, Ollama, and OpenAI-compatible behavior by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17400
- docs(kilo-docs): fix stale v2 terminal config, env vars, and debug commands by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17399
- docs(gateway): align API reference with gateway request and auth contracts by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17402
- docs: correct SAP AI Core setup and capabilities by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17403
- docs(teams): align dashboard with shipped billing and UI by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17404
- docs(teams): correct sub-organization invitation parent-membership rule by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17407
- docs(v2): remove nonexistent config keys and align TUI settings by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17406
- docs(code-reviews): correct Bitbucket Cloud capabilities and prerequisites by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17410
- docs(v2): correct MCP timeout, compaction, and autoupdate mappings by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17412
- docs: correct Agent Manager review and worktree-close behavior by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17405
- docs(cli-runtime): correct daemon credential description by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17413
- docs(v2): correct migration guide facts for auth, memory, LSP, and subagent depth by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17409
- docs(v2): align config reference with live schema and loaders by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17415
- docs: correct required fields for custom model modalities and token limits by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17414
- docs(kilo-docs): correct JetBrains bundled CLI path and cache rules by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17416
- docs: update Vercel AI SDK examples for v6 APIs by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17417
- docs(kilo-docs): document missing enterprise audit log events by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17418
- docs(v2): correct enterprise policy and provider guidance by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17408
- docs: update prompt engineering guidance to current tools and agents by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17420
- docs(kilo-docs): correct provider credential storage and Mistral reasoning models by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17421
- docs(zenmux): fix VS Code setup and Vertex AI key example by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17422
- docs(kilo-docs): remove end-of-life Deploy page and add redirect by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17423
- docs(skills): reflect shipped Marketplace UI in skills guidance by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17424
- docs(vscode): correct telemetry precedence and Roo session import by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17427
- docs: align adoption dashboard scoring docs with implementation by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17425
- docs(desktop): correct config default and gitignored file guidance by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17431
- docs(automate): correct tool reference in how-tools-work by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17432
- docs: correct custom subagents UI availability callout by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17433
- docs(ai-providers): clarify Claude link sharing and Kilo credits fallback by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17430
- docs(kilo-docs): correct provider API key storage location by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17434
- docs(github): document the AI Model selector for GitHub bot by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17435
- docs(agent-manager): align PR badge color table with live badge rendering by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17437
- docs(kilo-docs): correct Past chats mention click behavior by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17436
- docs: note explicit model requirement for custom speech-to-text endpoint by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17439
- docs(agent-manager): correct settings labels and shortcut table by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17428
- docs(indexing): document Kilo provider and fix CLI status labels by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17438
- docs(mobile): correct settings paths and account rows by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17441
- docs: clarify error sound and notification behavior by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17440
- docs: fix outdated MCP server transport examples by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17443
- docs(ai-providers): update Kilo Code provider sign-in flow by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17445
- docs(semantic-search): correct VS Code indexing enablement requirement by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17448
- docs: correct plugin cache path and installation mechanism by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17447
- docs(xai): correct reasoning variants and reasoning block output by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17446
- docs(ai-providers): correct Vercel AI Gateway model and credential details by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17451
- docs(skills): correct skill name matching rules and error reference by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17449
- docs(browser-use): correct Playwright MCP browser tool names by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17452
- docs(bitbucket): document Bitbucket Cloud OAuth connection option by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17454
- docs(security-reviews): include organization admins in Security Agent permissions by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17453
- docs(kilo-docs): document Organization Auto routes and Edit Files restrictions by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17442
- docs(context): correct compaction pruning default and recent-token clamp by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17455
- docs: correct default plugin config file extension by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17456
- docs(faq): correct account selector terminology in credits billing FAQ by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17462
- docs(v2): correct v1 to v2 configuration key mappings by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17464
- docs(linear): document AI Model selector for Linear integration by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17465
- docs(kilo-docs): refresh xAI model examples and limits by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17467
- docs(kilo-docs): add Anaconda Desktop to local model providers by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17469
- docs(gateway): document balanced and custom router auto model IDs by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17468
- docs(github): describe single KiloConnect app installation by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17466
- docs: document auto-remediation approval setting by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17470
- docs: update Community Projects marketplace details and add page to navigation by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17471
- docs(kilo-docs): correct v2 CLI daemon and migration guidance by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17472
- docs(ai-providers): fix stale model IDs and Groq catalog docs by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17474
- docs(kilo-docs): clarify local session sync in Sessions & Sharing by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17473
- docs(kilo-docs): add JetBrains log capture and fix support contact by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17476
- chore(jetbrains): bump CLI pin to v7.10.0 by @kirillk in https://github.com/Kilo-Org/kilocode/pull/17480
- release(jetbrains): v7.2.1-rc.20 by @kilo-maintainer[bot] in https://github.com/Kilo-Org/kilocode/pull/17481
- docs(gateway): correct profile auth and Responses API stateful field limits by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17488
- docs(kilo-docs): document organization policy restrictions for local credentials and permissions by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17491
- docs(collaborate): document self-serve Enterprise seat pricing by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17487
- docs: include XDG state and sandbox dirs in full local reset by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17490
- docs: remove Unbound provider page and navigation link by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17485
- docs(cli): document kilo worktree command and subcommands by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17450
- docs(kilo-docs): document UTS loopback-only RFC 7591 dynamic client registration by @iscekic in https://github.com/Kilo-Org/kilocode/pull/17503
- release(jetbrains): v7.2.1-rc.21 by @kilo-maintainer[bot] in https://github.com/Kilo-Org/kilocode/pull/17516
- docs(mobile): correct organization roles, usage access, and settings rows by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17525
- docs(custom-models): note CLI enforcement of Disable client BYOK by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17519
- docs(desktop): cover organization authorization and account policy states by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17517
- docs(agents): document built-in /review command in agents overview by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17520
- docs(telemetry): document JetBrains organization-enforced telemetry disablement by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17523
- docs(gateway): remove retired FIM endpoint references by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17518
- docs(collaborate): align Teams auto routing and model access docs by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17521
- docs(vscode): correct background agent controls and document sign-out by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17524
- docs(jetbrains): document organization-managed permission policies by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17522
- release(jetbrains): v7.2.1-rc.22 by @kilo-maintainer[bot] in https://github.com/Kilo-Org/kilocode/pull/17528
- release(jetbrains): v7.2.1-rc.23 by @kilo-maintainer[bot] in https://github.com/Kilo-Org/kilocode/pull/17529
- release(jetbrains): v7.2.1-rc.24 by @kilo-maintainer[bot] in https://github.com/Kilo-Org/kilocode/pull/17534
- docs(kilo-docs): document managed permission pilot behavior by @kirillk in https://github.com/Kilo-Org/kilocode/pull/17545
- perf(ci): migrate Linux workflows to ARM64, rightsize helper jobs, and add PR concurrency cancellation by @iscekic in https://github.com/Kilo-Org/kilocode/pull/17548
- docs(gateway): clarify BYOK failover scope for non-chat and connected routes by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17558
- docs(gateway): correct auto model routing details by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17557
- docs(gateway): correct auto-routing preview example and error codes by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17556
- docs: clarify runtime auto-approve policy blocks and exclusions by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17561
- docs(mobile): document remote CLI session import restrictions by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17555
- docs(gateway): document organization guardrail credit requirement by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17553
- docs(tools): correct semantic_search output format description by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17562
- docs(desktop): correct sign-in guidance and document agent-opened tabs by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17559
- docs(kilo-docs): document Data collection card and router classifier disclosure by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17554
- docs(auto-model): correct per-request routing and custom router limits by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17566
- chore(deps): update dependencies for open high Dependabot alerts by @WebReflection in https://github.com/Kilo-Org/kilocode/pull/17564
- test(jetbrains): unify managed-policy VNC lab wrapper by @kirillk in https://github.com/Kilo-Org/kilocode/pull/17550
- test(e2e): run customer-feedback scenarios across all clients by @kirillk in https://github.com/Kilo-Org/kilocode/pull/17578
- chore(jetbrains): bump CLI pin to v7.11.3 by @kilo-maintainer[bot] in https://github.com/Kilo-Org/kilocode/pull/17581
- test(vscode): verify VS Code managed-policy matrix and diagnostics by @kirillk in https://github.com/Kilo-Org/kilocode/pull/17582
- release(jetbrains): v7.2.1-rc.25 by @kilo-maintainer[bot] in https://github.com/Kilo-Org/kilocode/pull/17583
- release(jetbrains): v7.2.1-rc.27 by @kilo-maintainer[bot] in https://github.com/Kilo-Org/kilocode/pull/17589
- docs(e2e): document headless client E2E labs and consent workflow by @kirillk in https://github.com/Kilo-Org/kilocode/pull/17586
- docs(jetbrains): document Cloud workspaces and voice input by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17594
- docs(desktop): document environment package bulk actions and update filter by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17598
- docs(enterprise): correct model access controls behavior by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17591
- docs(speech-to-text): document JetBrains voice input and scope VS Code requirements by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17592
- docs(slack): document model settings roles and defaults by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17597
- docs(enterprise): restrict audit log access to enterprise owners by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17593
- docs: document Agent Manager Continue in Cloud workflow by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17595
- docs: refresh JetBrains E2E baseline and record cross-client verification by @kirillk in https://github.com/Kilo-Org/kilocode/pull/17606
- docs(automate): document editor-tab Integrated Browser support for browser_open by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17620
- docs(jetbrains): document built-in diagnostic log actions by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17621
- docs: accurately describe shared session transcript and path rewriting by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17619
- docs: align team status and service account bot key instructions with UI by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17623
- release(jetbrains): v7.2.1-rc.28 by @kilo-maintainer[bot] in https://github.com/Kilo-Org/kilocode/pull/17628
- docs(ai-providers): correct Venice AI VS Code setup instructions by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17457
- docs(ai-providers): correct local Ollama and LM Studio setup guidance by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17635
- docs(v2): fix CLI commands, SDK packages, and server auth defaults by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17637
- docs(gateway): align OAuth guide with live UTS and AI Gateway behavior by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17636
- docs(kilo-docs): correct provider setup guidance and model examples by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17639
- docs(mobile): document shipped mobile features and Chat tab by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17638
- docs(gateway): update OIDC discovery signing algorithms and ID token claims by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17641
- docs(adoption-dashboard): correct Depth scoring guidance by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17642
- docs: remove end-of-life Kilo Deploy recommendation from adoption guide by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17645
- docs(security-agent): remove retired Kilo Deploy EOL banner from overview by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17648
- docs(ai-providers): correct Vercel AI Gateway model list guidance by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17649
- docs(skills): correct shared-pool loading and override precedence by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17644
- docs(customize): fix overview navigation links by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17650
- docs(desktop): correct moved-to-v2 troubleshooting dialog details by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17646
- docs(code-reviews): clarify repository selection for GitLab and Bitbucket by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17651
- docs(agent-manager): correct side terminal shortcut by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17655
- docs(teams): align dashboard usage and analytics section with current behavior by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17656
- docs: document missing v2 Kilo-specific config keys by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17658
- docs(adoption-dashboard): document distribution view and data states by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17654
- docs(ai-providers): document Vertex (Anthropic) provider and configuration differences by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17643
- docs(ai-providers): add Show more providers step to v0 VS Code setup by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17662
- docs: correct OIDC trust-policy max_ttl_seconds range to 60-3600 by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17652
- docs(security-agent): document All outcomes default and Analyzing filter by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17663
- docs(collaborate): direct Enterprise users to Overview tab for AI Adoption Score by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17666
- docs(teams): correct Member analytics access in role table by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17653
- docs(gateway): correct x-kilocode-mode header description by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17659
- docs(v2): correct migration and enterprise behavior claims by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17640
- docs: correct v2 agent model and variant mapping by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17665
- docs(gateway): correct API request body size limits by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17647
- docs(architecture): correct CLI runtime indexing auth and worktree behavior by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17667
- docs(providers): refresh model examples and provider setup links by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17674
- docs: fix Vertex AI VS Code provider setup steps by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17670
- docs(github): correct AI Model role requirement by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17677
- docs(architecture): correct Code Review limits and Bitbucket coverage by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17660
- docs: add Gas Town by Kilo to Code with AI overview by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17676
- docs(v2): correct v1/v2 config conflict precedence by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17675
- docs(ai-providers): align ChatGPT subscription labels with web UI by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17669
- docs(gateway): document kilo-auto/org Organization Auto tier by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17680
- docs(v2): distinguish VS Code Ctrl+Alt+A auto-approve from /auto-approve by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17679
- docs(teams): document all organization overview cards by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17664
- docs(community): clarify marketplace client support and add guide links by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17683
- docs(gateway): align API reference with gateway behavior by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17681
- docs(desktop): document subagent panes, strip, stop behavior, and prompt attribution by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17684
- docs(service-accounts): document MCP scope opt-in for ID-JAG and client_credentials by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17678
- docs(teams): clarify member access to organization custom modes by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17686
- docs: align style guide with Markdoc tags and page metadata by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17657
- docs: clarify anonymized per-user scores in Distribution view by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17690
- docs(mobile): align mobile guide with current app behavior by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17682
- docs(v2): document signed-out free Gateway models by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17685
- docs(contributing): align feature pages with shipped capabilities by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17661
- docs(agents): correct plan edit scope and model loading priority by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17694
- docs(quickstart): list all default approval prompts by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17673
- docs: document custom subagent variant option and model resolution order by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17672
- docs(indexing): clarify Kilo embedding provider authentication by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17695
- docs(kilo-docs): document Service Account lifecycle management and deletion effects by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17693
- docs(jetbrains): correct CLI packaging and environment defaults by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17687
- docs(v2): correct compaction migration guidance by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17697
- docs: correct custom instruction order and config example by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17696
- docs(teams): align organization overview with dashboard UI by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17691
- docs: correct KILO_DB behavior description by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17688
- docs: align semantic search states and repo tool permissions with runtime by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17701
- docs: correct sandbox escalation network access behavior by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17698
- docs(v2): correct config reload and TUI settings guidance by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17702
- docs(enterprise): clarify mode-specific rules are loaded globally in CLI by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17689
- docs: correct v2 local plugin path support by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17703
- docs: document VS Code per-project indexing consent requirement by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17692
- docs(v2): clarify project config reload behavior by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17705
- docs(customize): hoist shared content out of VS Code and CLI tabs by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17706
- docs(security-agent): align Security Reviews docs with live web and API behavior by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17710
- docs: correct Integrated Browser capabilities in browser-use guide by @kilo-kwf-publisher[bot] in https://github.com/Kilo-Org/kilocode/pull/17714


## [7.2.1-rc.28] - 2026-12-26

### Added

- Select a saved Cloud environment when creating a Cloud workspace in the JetBrains plugin, including an explicit None choice, with the remembered selection scoped and kept mutually exclusive with additional repositories.

### Fixed

- A failed hosted turn now shows its sanitized failure details in the outcome footer when no transcript failure card or terminal explains it; the compact retry footer stays when one already does.
- Creating a local or Cloud worktree only moves focus to its new editor when the editor and Agent Manager selection did not change during creation; otherwise the current editor and selection keep focus.

## [7.2.1-rc.27] - 2026-12-23

### Added

- Saved workspace environments are now exposed to hosted sessions, so a create request can select a saved environment instead of always starting from scratch.
- Managed audio transcription works again for signed-in users on CLI-backed clients.
- Organization policy approvals now distinguish organization-mandated approvals from local approvals that only need policy revalidation, so each one shows the right explanation and choices.

### Fixed

- A failed subagent session no longer marks its whole Agent Manager worktree as errored when the main session is healthy, and worktree status badges and the Agents tab attention dot reflect only root-session failures.
- The account popup and file editor no longer rely on internal IDE APIs that blocked plugin verification.

### Changed

- Bundled Kilo Core CLI updated to 7.11.3.

## [7.2.1-rc.25] - 2026-12-23

### Added

- Saved workspace environments are now exposed to hosted sessions, so a create request can select a saved environment instead of always starting from scratch.
- Managed audio transcription works again for signed-in users on CLI-backed clients.
- Organization policy approvals now distinguish organization-mandated approvals from local approvals that only need policy revalidation, so each one shows the right explanation and choices.

### Fixed

- A failed subagent session no longer marks its whole Agent Manager worktree as errored when the main session is healthy, and worktree status badges and the Agents tab attention dot reflect only root-session failures.
- The account popup and file editor no longer rely on internal IDE APIs that blocked plugin verification.

### Changed

- Bundled Kilo Core CLI updated to 7.11.3.

## [7.2.1-rc.24] - 2026-12-22

### Added

- JetBrains now honors organization-managed permissions, including one-time approvals for actions your organization requires you to approve each time. Organization policy notices explain managed permissions, disabled personal access, restricted local credentials, disabled optional telemetry, and organizations that disallow unrestricted mode or require manual approvals, and automatic mode selection is blocked when your organization does not allow it.
- Organization policy is reflected in the plugin's policy profile selection, account switcher, and Cloud workspace dialog. Unavailable policy profiles block opening a Cloud workspace, and session dollar amounts are hidden when your organization's policy does not allow showing them.
- The org-switch flow shows clear browser and device approval steps and specific messages for cancelled, expired, denied, rate-limited, or interrupted organization changes.
- The bundled Kilo Core CLI now applies organization policy in the TUI, including managed permissions and one-time approvals.

### Fixed

- Cloud sessions saved before v7.9.0 now stay with the managed account that owns them, and remote Cloud session clones use the managed account for authentication.
- The Cloud workspace repository picker now marks public repositories explicitly and the Manage profiles link opens the profile settings for the account you are signed in to.
- The chat toolbar highlights the active to-do title only while a turn is working.
- Signing in now retires inactive local Kilo grants instead of leaving the account stuck active, and account profile refresh and recovery handle failures more reliably.
- Managed-account records created on v7.9.0 with required organizations are repaired and background account refreshes no longer wipe legacy `auth.json` entries needed by other open editor windows.
- Remote viewer sessions are re-advertised to attached viewers after remote access is re-enabled or reconnects.
- Commit-message generation now forwards the active model, and expected notification `403` responses are no longer logged as errors.

### Changed

- Bundled Kilo Core CLI updated to 7.10.0.

## [7.2.1-rc.23] - 2026-12-22

Republishes 7.2.1-rc.22 with no code changes.

## [7.2.1-rc.22] - 2026-12-22

### Added

- JetBrains now honors organization-managed permissions, including one-time approvals for actions your organization requires you to approve each time. Organization policy notices explain managed permissions, disabled personal access, restricted local credentials, disabled optional telemetry, and organizations that disallow unrestricted mode or require manual approvals, and automatic mode selection is blocked when your organization does not allow it.
- Organization policy is reflected in the plugin's policy profile selection, account switcher, and Cloud workspace dialog. Unavailable policy profiles block opening a Cloud workspace, and session dollar amounts are hidden when your organization's policy does not allow showing them.
- The org-switch flow shows clear browser and device approval steps and specific messages for cancelled, expired, denied, rate-limited, or interrupted organization changes.
- The bundled Kilo Core CLI now applies organization policy in the TUI, including managed permissions and one-time approvals.

### Fixed

- Cloud sessions saved before v7.9.0 now stay with the managed account that owns them, and remote Cloud session clones use the managed account for authentication.
- The Cloud workspace repository picker now marks public repositories explicitly and the Manage profiles link opens the profile settings for the account you are signed in to.
- The chat toolbar highlights the active to-do title only while a turn is working.
- Signing in now retires inactive local Kilo grants instead of leaving the account stuck active, and account profile refresh and recovery handle failures more reliably.
- Managed-account records created on v7.9.0 with required organizations are repaired and background account refreshes no longer wipe legacy `auth.json` entries needed by other open editor windows.
- Remote viewer sessions are re-advertised to attached viewers after remote access is re-enabled or reconnects.
- Commit-message generation now forwards the active model, and expected notification `403` responses are no longer logged as errors.

### Changed

- Bundled Kilo Core CLI updated to 7.10.0.

## [7.2.1-rc.21] - 2026-12-21

### Added

- JetBrains now honors organization-managed permissions, including one-time approvals for actions your organization requires you to approve each time. Organization policy notices explain managed permissions, disabled personal access, restricted local credentials, disabled optional telemetry, and organizations that disallow unrestricted mode or require manual approvals, and automatic mode selection is blocked when your organization does not allow it.
- Organization policy is reflected in the plugin's policy profile selection, account switcher, and Cloud workspace dialog. Unavailable policy profiles block opening a Cloud workspace, and session dollar amounts are hidden when your organization's policy does not allow showing them.
- The org-switch flow shows clear browser and device approval steps and specific messages for cancelled, expired, denied, rate-limited, or interrupted organization changes.
- The bundled Kilo Core CLI now applies organization policy in the TUI, including managed permissions and one-time approvals.

### Fixed

- The Cloud workspace repository picker now marks public repositories explicitly and the Manage profiles link opens the profile settings for the account you are signed in to.
- The chat toolbar highlights the active to-do title only while a turn is working.
- Signing in now retires inactive local Kilo grants instead of leaving the account stuck active, and account profile refresh and recovery handle failures more reliably.
- Managed-account records created on v7.9.0 with required organizations are repaired and background account refreshes no longer wipe legacy `auth.json` entries needed by other open editor windows.
- Remote viewer sessions are re-advertised to attached viewers after remote access is re-enabled or reconnects.
- Commit-message generation now forwards the active model, and expected notification `403` responses are no longer logged as errors.

### Changed

- Bundled Kilo Core CLI updated to 7.10.0.

## [7.2.1-rc.20] - 2026-12-20

### Added

- A banner lets you renew organization access directly from a hosted session.

### Fixed

- To-do and background-agent popups now use available IDE space to show longer titles and more items.
- Completed to-dos now clear when the session accepts your next prompt, including queued prompts.

### Changed

- Updated Kilo Core from 7.9.3 to 7.10.0, with clearer explanations when organization policies block an action.

## [7.2.1-rc.19] - 2026-12-18

### Fixed

- Enforce organization-managed MCP policy in experimental code mode, so scripted MCP calls are evaluated per call at the same permission boundary as direct calls instead of refusing all scripts.
- Retry DPoP-authenticated account requests once when the server responds with a `DPoP-Nonce` challenge (RFC 9449).

## [7.2.1-rc.17] - 2026-12-17

### Added

- Use organization-bound credentials for organization-scoped Cloud sessions and workspaces.

### Fixed

- New windows open the organization you last selected while each workspace keeps its own selection, and switching organizations right after sign-in no longer fails while sign-in is finishing.
- Keep organization sign-in failures visible instead of treating them as a successful or silent sign-in.
- Allow Windows built-in Administrator and elevated administrator accounts to open the local account store when SQLite or credential files are owned by `BUILTIN\Administrators` under an owner-only DACL.

### Changed

- Enforce your organization's Bash and PowerShell rules. Refuse disabled shells and ask for approval or block execution when Kilo cannot safely analyze a command.
- Apply organization shell rules to PowerShell built-in aliases and their cmdlets without treating explicit executable names as aliases, preserving argument case across aliases.

## [7.2.1-rc.16] - 2026-12-16

### Fixed

- Load managed account profiles after the Kilo Core 7.9.0 response adds `clientContext` metadata, so signed-in JetBrains users no longer hit a core startup error.
- Scope worktree deletion so only the deleted directory's CLI instance is disposed; agents in other worktrees keep running and Agent Manager no longer flashes a global loading state.
- Keep sessions in a required organization blocked with an update prompt when the policy endpoint serves an unsupported managed version, instead of treating the account as personal.
- Restore signed-out anonymous Kilo Gateway access to `kilo-auto/free` and other free models after the 7.9.0 regression.

## [7.2.1-rc.15] - 2026-12-16

### Added

- Copy Markdown link addresses directly from the JetBrains chat context menu.

### Fixed

- Keep Kilo sign-in active with managed, short-lived credentials instead of the legacy device bearer that could repeatedly require reauthorization.
- Preserve the selected and default organization after sign-in, across silent organization switches, and independently in each IDE window.
- Show the correct personal or organization balance and selected account throughout profile, status, and account flows.
- Surface account authorization, keyring, and login failures with their useful server-provided details.
- Use signed macOS Kilo Core binaries to avoid runtime verification failures after download.

### Changed

- Update the pinned Kilo Core runtime from 7.8.40 to 7.9.0, including the managed account and UTS-only authentication architecture.

## [7.2.1-rc.14] - 2026-12-03

### Fixed

- Hide badges on empty Agent Manager sections.

## [7.2.1-rc.13] - 2026-12-03

### Fixed

- Restore solid, theme-matched backgrounds for Agent Manager section headers so they remain easy to distinguish from worktree rows, whether expanded or collapsed.

### Changed

## [7.2.1-rc.12] - 2026-12-03

### Added

- Voice input now shows a live microphone waveform and a Stop button above the prompt in chat and Agent Manager. After you stop recording, the prompt shows when transcription is in progress and inserts the transcript into your draft without sending it.

## [7.2.1-rc.11] - 2026-12-02

### Fixed

- Keep Cloud workspace status up to date during refreshes. Older refreshes no longer override newer requests, and open sessions keep receiving live updates.
- Prevent stale Cloud workspace activity from reappearing in Agent Manager after sign-out.
- Prevent in-flight HTTP requests from lingering when the plugin closes a backend connection.

## [7.2.1-rc.10] - 2026-12-02

### Added

- Run IntelliJ Shell Script and Compound configurations directly from Agent Manager worktrees, without reopening the project.
- Add authorized GitHub repositories to eligible organization Cloud workspaces from a searchable picker. The project repository remains the primary repository.

### Fixed

- Restore saved chat history and live responses in Cloud v2 sessions.
- Prevent IDE freezes during chat question updates and errors when deleting worktrees from Agent Manager.
- Keep the selected model provider when reopening a chat, even if more than one provider offers the same model.
- Switch to the correct new session after answering a plan follow-up, instead of opening an unrelated session.
- Show rejected permission or question replies and let users retry without losing their answers. Cloud permission cards now offer Allow Once and Reject without trying to save rules that Cloud workspaces do not support.
- Clear Cloud session state when signing out and keep workspace connections scoped to the selected organization.
- Prompt users to sign in again when Kilo rejects their login. If a profile refresh fails temporarily after sign-in or an organization switch, keep the current account visible and offer a retry.
- Clear provider disables across editable scopes when re-enabling a provider. Preserve provider keys, MCP permissions, and file restrictions more accurately when migrating legacy settings.
- Keep automatic session cleanup off after a one-off cleanup if it was disabled before.
- Apply configured permissions to workflow and subagent tool calls, and include moved-file destinations in edit approvals.
- Finish shell tool calls when the foreground command exits, even if a background process keeps its output pipes open. Preserve active responses when another Kilo process recovers a failed turn.
- Fix Gemini tool schemas that use multiple allowed types, and improve endpoint and credential handling for Google Vertex AI, Azure, and Cloudflare AI Gateway.

### Changed

- Show session counts in Agent Manager sections, make expanded sections easier to reorder, and simplify Cloud workspace status badges.
- Update the Kilo Core CLI from `7.8.31` to `7.8.40`.

## [7.2.1-rc.9] - 2026-11-19

### Added

- Added native Cloud workspace diffs, so Cloud sessions can show their changes in the IDE diff viewer.
- Agent Manager now shows pull request status for Cloud workspaces.
- Added a core telemetry level API so the plugin reports telemetry at the level configured in Kilo Core.
- Bundled Kilo Core CLI provides the new core telemetry level API.

### Fixed

- Fixed reused worktrees inheriting old history from previous sessions.
- Fixed Cloud sessions not recovering and reloading after reconnect.
- Fixed collapsed Agent Manager sections expanding again after a refresh.
- Fixed the dictation button not showing its recording indicator.
- Fixed Gemini type arrays leaving sibling keywords on `anyOf` in generated tool schemas.

### Changed

- Bundled Kilo Core CLI updated to 7.8.31.

## [7.2.1-rc.8] - 2026-11-17

### Added

- Cloud sessions now show status for the pull request linked to a hosted workspace, keeping partial or temporarily unavailable results distinct from having no pull request.
- Cloud sessions can review workspace changes: committed, uncommitted, and pull-request-published diffs are shown separately, with revision-checked file reads, an explicit refresh, and verified linked pull request patches in the native diff editor.

### Changed

- Bundled Kilo Core CLI updated to 7.8.30.
- Markdown rendering libraries updated to 0.32.0.

## [7.2.1-rc.7] - 2026-11-15

### Added

- Agent Manager worktrees can now be moved into an existing section from the row context menu with a new **Move To** submenu.
- New Worktree, branch/PR import, and Create Cloud Workspace dialogs offer a section picker, defaulting to the selected section or the selected workspace's parent so new tasks land where you are working.
- Both creation dialogs support prompt dictation, so you can speak the initial prompt instead of typing it.

### Fixed

- Successful worktree creations no longer stay stuck spinning or showing a temporary lock when a background reload discovers the checkout first.
- Initial prompts now keep their selected mode, model, and reasoning level through failures, reopening the session, and IDE restarts, without overwriting newer composer drafts.
- Failed or uncertain prompts are recovered as editable drafts instead of being silently lost.
- New Agent Manager rows are inserted at the top of their section, keeping the newest work in view.
- **Move To** is hidden when no other section exists, and worktree startup resumes after an IDE reconnect.
- Voice input no longer takes over the global action shortcut, and Create cannot discard an active recording or pending transcription.
- Section headers keep the selected background instead of flickering under hover and selection, and toggle on mouse release.

### Changed

- Agent Manager section headers now render as persistent structure: they ignore hover and stay on the selection background, making groups easier to scan.

## [7.2.1-rc.6] - 2026-11-13

### Added

- Voice dictation input in the prompt, with a configurable shortcut, speech model discovery, and clear recording limits.
- Agent Manager sections: group worktrees into color-coded sections you can drag to reorder.

### Fixed

- Fixed freezes and crashes reported from IDE logs, including hosted workspace freezes and uninitialized editor background lookups.
- Markdown and overlay hover could crash the IDE; both now render safely.
- Agent Manager branch state now stays in sync: superseded branch polls are ignored, PR badges refresh after accepted branch reloads, and branch picker popups no longer update while closing.
- Worktree placement is retained across transient branch reloads, and removed Agent Manager layout entries are pruned.
- Section drag targets are more stable while reordering.
- Prompt highlight ownership is preserved when multiple controllers handle the same prompt.
- Telemetry no longer fails during plugin unload, and unavailable Windows native cleanup no longer logs failures.
- Fixed a platform API usage that failed plugin verification, so releases publish again.

### Changed

- Kilo charges are now settled from `usage.cost`, with upstream cost used only for BYOK requests.
- Mercury autocomplete models are retired; Codestral is now the default autocomplete model.

## [7.2.1-rc.5] - 2026-11-13

### Added

- Voice dictation input in the prompt, with a configurable shortcut, speech model discovery, and clear recording limits.
- Agent Manager sections: group worktrees into color-coded sections you can drag to reorder.

### Fixed

- Fixed freezes and crashes reported from IDE logs, including hosted workspace freezes and uninitialized editor background lookups.
- Markdown and overlay hover could crash the IDE; both now render safely.
- Agent Manager branch state now stays in sync: superseded branch polls are ignored, PR badges refresh after accepted branch reloads, and branch picker popups no longer update while closing.
- Worktree placement is retained across transient branch reloads, and removed Agent Manager layout entries are pruned.
- Section drag targets are more stable while reordering.
- Prompt highlight ownership is preserved when multiple controllers handle the same prompt.
- Telemetry no longer fails during plugin unload, and unavailable Windows native cleanup no longer logs failures.

### Changed

- Kilo charges are now settled from `usage.cost`, with upstream cost used only for BYOK requests.
- Mercury autocomplete models are retired; Codestral is now the default autocomplete model.

## [7.2.1-rc.3] - 2026-11-11

### Added

- Cloud workspace management: create, switch, and delete Cloud (hosted) workspaces, remember the profile per repository, and apply organization profile defaults.
- Cloud sessions now share the worktree editor UI, with session titles and activity kept in sync and a running indicator for Cloud turns like local ones.
- Transcript find: search the session transcript with match highlighting and next/previous navigation that keeps working while a response is streaming.
- Worktrees are organized in a shared active tree, with an **Update from Base** action and row buttons that highlight on hover.
- Questions appear in the prompt navigator so pending agent questions are easier to find.
- Transcript messages are labeled for screen readers.

### Fixed

- The plugin now uses public platform APIs for tree hover painting, so Marketplace publishing passes plugin verification again.
- Cloud workspace delete confirmation is simplified, and **Set as default** is removed from the Cloud workspace dialog.
- Local MCP issues are hidden in Cloud sessions.
- Plugin tools whose arguments cannot be converted to JSON Schema no longer break tool loading.
- Questions stay open when background results arrive.
- Cloud agent control tokens are exchanged correctly from stored credentials.

### Changed

- Bundled Kilo Core CLI updated to 7.8.28.
- JetBrains and build dependencies updated (OkHttp, Markdown, Kodein DI, Gradle wrapper) with security floors for transitive build dependencies.

## [7.2.1-rc.2] - 2026-11-11

### Added

- Cloud workspace management: create, switch, and delete Cloud (hosted) workspaces, remember the profile per repository, and apply organization profile defaults.
- Cloud sessions now share the worktree editor UI, with session titles and activity kept in sync and a running indicator for Cloud turns like local ones.
- Transcript find: search the session transcript with match highlighting and next/previous navigation that keeps working while a response is streaming.
- Worktrees are organized in a shared active tree, with an **Update from Base** action and row buttons that highlight on hover.
- Questions appear in the prompt navigator so pending agent questions are easier to find.

### Fixed

- Plugin tools whose arguments cannot be converted to JSON Schema no longer break tool loading.
- Questions stay open when background results arrive.

### Changed

- Bundled Kilo Core CLI updated to 7.8.28.
- JetBrains and build dependencies updated (OkHttp, Markdown, Kodein DI, Gradle wrapper) with security floors for transitive build dependencies.

## [7.2.1-rc.1] - 2026-10-28

### Added

- Added hosted Kilo Cloud sessions to Agent Manager. Cloud workspaces now share the same editor chrome as local and worktree sessions, including session rows, date groups, badges, busy spinners, and refresh from the row menu.
- Cloud discovery now pages through every workspace for a repository, reports the canonical status vocabulary instead of showing healthy workspaces as unknown, and shows the hourly compute price in the workspace header.
- Linked custom router entries to platform benchmarks.
- Indexing now prunes ignored directories and bounds LanceDB index growth.

### Fixed

- Cloud sessions recover their streams after reconnects without leaving tools running or hiding wake progress, and preparation failures are surfaced with sanitized error details.
- Kept hosted stream ownership across restarts and retained transcript subscriptions when the first attachment fails transiently.
- Kept large Cloud repositories from bursting the CLI with concurrent workspace status reads.
- Aligned hosted prompts with the Cloud input contract.
- Established a session's event subscription before startup returns so early updates are not missed.
- Compaction now runs at the configured threshold and stops compaction loops, and chunked compaction gets the normal output budget.
- Scheduled tasks fire once across processes sharing a data directory.
- Kept a reply that another Kilo process is still writing, and preserved the real exit code of a failed background job.
- Restricted browser and MCP OAuth URLs to HTTP(S), and scoped the MCP SSE probe to its own request and redirects.
- Blocked compromised eMudhra certificates.
- Preserved the parent user-agent when loading npm config.

### Changed

- Bundled Kilo CLI pin updated to v7.8.22 (via v7.8.20).
- Updated commonmark to 0.30.1.

## [7.1.12] - 2026-10-22

### Added

- Added project-scoped agent usage aggregation to the bundled CLI, backed by a pageable agent usage HTTP API.
- Added custom auto routers with client models and local evals.
- Added a session host registry and Kilo Cloud session adapter.
- Agent Manager now fetches the base branch before creating new worktrees.

### Fixed

- Kept the prompt navigator in sync with the hovered stripe and stopped following the prompt after manual scrolling.
- Preserved MCP prompt content so server-provided prompts render correctly.
- Kept edit tools available to subagents of allowlist callers.
- Mapped audio formats correctly in custom router decision input.
- Ingested PR links without requiring remote control.

### Changed

- Bumped the bundled Kilo CLI pin to v7.8.15 (via v7.8.14).

## [7.1.11] - 2026-10-16

### Added

- List remote agents for the mobile app.
- Bundle Kilo CLI v7.8.13.

### Fixed

- Prevent editor context ignore-file loading from blocking the JetBrains UI thread.
- Guard deferred prompt dispatch.
- Keep worker console writes off the TUI frame.
- Refresh expired MCP OAuth tokens automatically.
- Preserve session status occurrence timing.
- Persist late OpenRouter reasoning details for replay.
- Make OpenAI-compatible tool content normalization opt-in.

### Changed

- Bump the Gradle wrapper to 9.8.1 and openapi-generator to 7.26.0.

## [7.1.10] - 2026-10-15

### Added

- Show and edit agent models from the agents list.
- Configure transcript display, with a live preview and localized settings.
- Reuse the Core submenu in the prompt bar menu.
- Opt in to the Marketplace error handler.
- Fork a remote session from a message in the CLI.
- Let glob search an opt-in allowlist of ignored paths.
- Bundle Kilo CLI v7.8.12.

### Fixed

- Restore session lists after a CLI reconnect.
- Stop overriding the user permission config.
- Clear MCP sign-in state when the server is removed.
- Make the model reset forget the saved per-mode pick.
- Navigate to transcript parts from the session timeline, and jump to a step when its timeline bar is clicked.
- Auto-expand transcript blocks only while live.
- Recover a missed pending prompt from backend activity.
- Surface unreadable attachments as an inline chat notice.
- Use the primary brand yellow for logos.
- Keep RC builds on the production session database.
- Report why a provider failed to load instead of hiding it.
- Preserve custom agents and edit permissions during delegation.
- Stop automatic MCP OAuth reset and sync auth badges.
- Handle non-UTF-8 ripgrep matches in grep.
- Stop glob and grep include patterns from bypassing `.gitignore`.
- Track Windows background jobs and runner identity natively, and reject stale parent links when stopping them.
- Require explicit user intent before starting Agent Manager sessions or worktrees.
- Expose a reserved command-name clash as `/goal:command`.
- Point cloud sessions at a permitted temp directory.
- Resolve bare model names for task subagents.
- Surface terminal compaction failures.
- Limit Z.ai thinking defaults to built-in providers.
- Avoid false frontmatter errors when saving command files.
- Bound serve shutdown after signals.
- Send tool-result images as user content for Bedrock GPT-6 models.
- Reuse the loaded transcript when pruning large payloads.
- Clean up MCP servers when their startup is interrupted.
- Improve the missing-binary error message for Windows ARM64.
- Retry retryable connection resets through the normal backoff path.
- Start the backend in Windows drive-root workspaces.

### Changed

- Route gateway traffic via `KILO_AI_GATEWAY_URL`.

## [7.1.10-rc.4] - 2026-10-14

### Added

- Opt in to the JetBrains Marketplace error handler so crashes and freezes attributed to the plugin are reported on the plugin's Marketplace page.
- Fork a remote session from a specific message, branching the conversation at that point.

### Fixed

- Show an inline notice in the chat when an attached file cannot be read.
- Expand transcript blocks only while a block is in the actively streaming turn, so opening a session no longer auto-expands history.
- Recover a session stuck on "Considering next steps" by re-reading the pending prompt when the session view misses it.
- Keep the prompt draft in step with the transcript and restore the prompt text and attachments when reverting a message.
- Keep MCP sign-in from resetting, sync the authentication warning across all open sessions, and stop the MCP stream probe from rewriting OAuth metadata.
- Stop glob and grep include patterns from bypassing `.gitignore`.
- Handle non-UTF-8 ripgrep matches in grep without failing.

### Changed

- Bundled Kilo CLI pin updated to v7.8.10.

## [7.1.10-rc.3] - 2026-10-13

### Added

- Let the glob tool search an opt-in allowlist of ignored paths.

### Fixed

- Track Windows background processes with a job object instead of polling PowerShell.
- Stop Windows background runners from adopting unrelated processes.
- Keep Windows stop requests until a trustworthy process walk confirms exit.
- Name a surviving leader in the unconfirmed stop warning.
- Keep Windows stop responsive during exit confirmation.

### Changed

- Bundled Kilo CLI pin remains v7.8.9.

## [7.1.10-rc.2] - 2026-10-13

### Added

- Show and edit agent models directly from the agents list.
- Configure the chat transcript display, with a live preview of your changes.
- Reuse the Core submenu in the prompt bar menu.
- Outline the turn a timeline jump lands on.

### Fixed

- Restore session lists after a CLI reconnect.
- Stop overriding your permission configuration.
- Clear MCP sign-in state when the server is removed.
- Make the model reset forget the saved per-mode pick.
- Jump to a step when its timeline bar is clicked.
- Surface terminal compaction failures instead of hiding them.
- Resolve bare model names for task subagents.
- Limit Z.ai thinking defaults to built-in providers.
- Retry retryable connection resets through the normal backoff path.
- Clean up MCP servers when their startup is interrupted.
- Avoid false frontmatter errors when saving command files.
- Bound serve shutdown after signals.
- Send tool-result images as user content for Bedrock GPT-6 models.
- Reuse the loaded transcript when pruning large payloads.
- Improve the missing-binary error message on Windows ARM64.
- Point cloud sessions at a permitted temp directory.
- Expose a reserved command-name clash as `/goal:command`.
- Require explicit user intent before starting Agent Manager sessions or worktrees.

### Changed

- Bumped the bundled Kilo CLI pin to v7.8.9.

## [7.1.9] - 2026-10-07

### Added

- Added a prompt navigator to the chat transcript for jumping between your sent prompts.
- Added MCP OAuth sign-in support, including recovery flows for expired or failed authorizations.
- Combined MCP and skill badges in the chat UI.
- Added a core settings reload action.
- Rendered agent board messages as markdown.

### Fixed

- Fixed hidden session questions not surfacing in the chat UI.
- Made chat dialogs submit with Cmd/Ctrl+Enter.
- Fixed spreadsheet date/time handling when reading xlsx and ods files.
- Finalized reasoning output before stream retries to avoid lost context.
- Kept storage usable after an interrupted first access.
- Prevented a rejected attachment from discarding the in-progress prompt.
- Gated prompt cache breakpoints to first-party OpenAI providers.

### Changed

- Renamed JetBrains workflows to commands.
- Split agent guidance documentation into skills.
- Bumped the bundled Kilo CLI pin to v7.8.8 (via v7.8.3 and v7.8.7 intermediate bumps).

## [7.1.9-rc.2] - 2026-10-07

### Added

- Add a prompt navigator to the chat transcript for jumping between your own prompts.
- Add MCP OAuth sign-in support, including recognizing recoverable auth failures and refreshing auth after a reset.
- Show a combined MCP and Skill badge for marketplace servers that include companion skills.

### Fixed

- Submit chat dialogs with Command+Enter from any focused dialog control.
- Refresh a worktree's pull request status when its agent stops.
- Prevent a rejected attachment from discarding the prompt you were composing.

### Changed

- Bump the bundled Kilo CLI pin from 7.8.1 to 7.8.8.
- Pin the Bun runtime and types to 1.4.2 for reproducible builds.

## [7.1.9-rc.1] - 2026-09-28

### Added

- Rename workflows to commands throughout the JetBrains plugin and improve the related settings presentation.
- Render agent board messages as Markdown.
- Unify goals with scheduling and timing tools so agents can coordinate long-running work more reliably.

### Fixed

- Recover from provider context-limit errors by compacting the conversation automatically.
- Preserve prompt cache breakpoints only for first-party OpenAI providers, avoiding incompatible requests to custom providers.
- Report scheduled sessions with their wake time instead of leaving them in a generic busy state.
- Pass the configured embedding dimension to OpenAI-compatible indexing providers.

## [7.1.8] - 2026-09-25

### Added

- Add Checkpoints settings for snapshots and automatic session cleanup, including manual cleanup controls and the latest cleanup result.
- Install companion skills when adding MCP servers from the marketplace.
- Publish CycloneDX software bills of materials alongside JetBrains release artifacts.
- Support MCP servers that use client ID metadata documents for OAuth registration.

### Fixed

- Avoid a crash when reloading or unloading the JetBrains plugin while editor history still references Kilo virtual files.
- Keep model selection isolated to each session, including overlapping agent runs and cleanup.
- Keep sub-agents that belong to an active chat during session cleanup.
- Make background-agent and todo strip headers expand, collapse, and highlight consistently while keeping expanded agent links actionable.
- Show specific revert guidance when snapshots are disabled, a checkpoint is unavailable, or the project is not a Git repository.

### Changed

- Reclaim database space after session cleanup and allow cleanup to be stopped.
- Speed up switching between worktree session editor tabs with long transcripts and reduce unnecessary Agent Manager list repainting.
- Trim single-line transcript labels more consistently with an ellipsis when they overflow.

## [7.1.8-rc.2] - 2026-09-25

### Added

- Add Checkpoints settings for snapshots and automatic session cleanup, including manual cleanup controls and the latest cleanup result.
- Publish CycloneDX software bills of materials alongside JetBrains release artifacts.

### Fixed

- Show specific revert guidance when snapshots are disabled, a checkpoint is unavailable, or the project is not a Git repository.
- Make background-agent and todo strip headers expand, collapse, and highlight consistently while keeping expanded agent links actionable.

### Changed

## [7.1.8-rc.1] - 2026-09-24

### Added

### Fixed

- Avoid a crash when reloading or unloading the JetBrains plugin while editor history still references Kilo virtual files.

### Changed

- Speed up switching between worktree session editor tabs with long transcripts and reduce unnecessary Agent Manager list repainting.
- Trim single-line transcript labels more consistently with an ellipsis when they overflow.

## [7.1.7] - 2026-09-23

### Added

- Fold and unfold large pasted text blocks directly from the prompt input and transcript.
- Add a Marketplace page to JetBrains settings for browsing, installing, and removing marketplace agents, MCP servers, and skills without leaving the IDE.
- Install Marketplace plugins from npm packages or from a git repository (for example `git:github.com/owner/repo@v1.2.3#subdir`).
- Add Kilo Swarm support to JetBrains, including an Agent Behavior toggle, readable board tool cards, and a board viewer for session collaboration.
- Add a cleanup flow for leftover Agent Manager worktree folders, with size reporting, git-checkout warnings, and safe removal from JetBrains.
- Add unique avatars for subagents and a background agents strip in the session header, with a collapsed preview so active work stays visible without expanding the panel.
- Add copy path and reveal actions when nested worktree deletion is blocked.
- Add CLI support for background process monitoring, session cron scheduling, pull request linking, and experimental self-context tools.

### Fixed

- Pause the working timer while waiting on a permission prompt or a question.
- Prevent snapshot progress from hanging a session.
- Keep diagnostics edits responsive during large edits.
- Warn when posting to the shared board targets a stopped subagent.
- Keep a session goal running when a new message arrives instead of dropping it.
- Only route auxiliary tasks to `kilo-auto/small` when using Kilo credentials.
- Stop looping on repeated malformed tool calls.
- Keep Keep Awake active while a wakeup is scheduled, and clear it when a session with pending wakeups is deleted.
- Speed up local recall searches and improve match ranking.
- Link sessions to their pull requests without a slow, timed `gh pr view` probe.
- Submit and cancel custom answers correctly in the question dialog.
- Format detailed code review findings as distinct sections.
- Collapse pasted text in JetBrains only after larger 15-line or 4000-character blocks, matching VS Code and avoiding over-folding ordinary snippets.
- Recover shared agent board reads when a stale or foreign cursor appears, instead of leaving a sub-agent stuck on repeated tool errors.
- Reduce unnecessary sandbox escalation prompts for read-only `git` and `gh` commands while keeping mutating commands protected.
- Stop a slow `gh` lookup from blanking PR badges.
- Make worktree runs use the worktree's own logs and npm configs.
- Wrap long session status messages instead of clipping them in the JetBrains UI.
- Normalize markdown line endings before rendering, preventing unexpected formatting breaks in JetBrains chat.
- Recover pending questions and permission prompts after reconnecting to an existing session.
- Use normal session model defaults when creating sessions in new worktrees.
- Ground selected-code prompts in the active editor selection so the agent receives the intended context.
- Remove deselected models from custom OpenAI-compatible providers, including delete-and-recreate flows and providers saved in another settings scope.
- Improve Swarm board readability by wrapping long messages, keeping the board open while navigating, and adding copy-all.
- Explain that file checkpoints require Git when a revert cannot restore files, showing "File checkpoints require a Git repository" instead of the generic "No file checkpoint was available" notice.
- Keep Agent Manager attention badges in sync with resolved prompts, surface sandbox escalation permissions, and center status glyphs.
- Keep JetBrains worktree session tabs responsive by deferring and batching transcript updates accumulated while a tab is hidden.
- Fix the JetBrains shared board dialog layout when resizing and remove redundant message hover tooltips.
- Add missing JetBrains release locale keys and guard localized bundles against stale entries.
- Fix git-hosted Marketplace plugins so `~/` repository paths resolve, a failed clone leaves no staging directory, POSIX paths with a backslash are preserved, and uninstalling a plugin deletes its cloned cache when no scope still uses it.

### Changed

- Speed up the first worktree snapshot by skipping unnecessary re-hashing of the checkout.
- Skip resolving the source project when moving sessions without changes, for faster session moves.

## [7.1.7-rc.5] - 2026-09-23

### Added

- Install Marketplace plugins from a git repository, using a git source such as `git:github.com/owner/repo@v1.2.3#subdir` so a plugin can be distributed without publishing to npm.
- Install plugins from the Kilo Marketplace via npm packages, alongside agents, skills, and MCP servers.

### Fixed

- Fix git-hosted Marketplace plugins so `~/` repository paths resolve, a failed clone leaves no staging directory, POSIX paths with a backslash are preserved, and uninstalling a plugin deletes its cloned cache when no scope still uses it. The plugin install dialog no longer describes every plugin as an npm plugin.
- Deliver plan completion questions to directory-scoped clients such as JetBrains without requiring a reconnect.
- Explain that file checkpoints require Git when a revert cannot restore files, showing "File checkpoints require a Git repository" instead of the generic "No file checkpoint was available" notice.
- Keep Agent Manager attention badges in sync with resolved prompts, surface sandbox escalation permissions, and center status glyphs.
- Keep JetBrains worktree session tabs responsive by deferring and batching transcript updates accumulated while a tab is hidden.
- Fix the JetBrains shared board dialog layout when resizing and remove redundant message hover tooltips.
- Add missing JetBrains release locale keys and guard localized bundles against stale entries.

### Changed

- Update the bundled JetBrains CLI pin to Kilo CLI v7.7.9.

## [7.1.7-rc.4] - 2026-09-22

### Added

- Preview background agents directly in the collapsed agent strip, so active work stays visible without expanding the panel.
- Add copy path and reveal actions when nested worktree deletion is blocked, making it easier to inspect and clean up the folder manually.
- Add CLI support for background process monitoring, session cron scheduling, pull request linking, and experimental self-context tools.

### Fixed

- Wrap long session status messages instead of clipping them in the JetBrains UI.
- Normalize markdown line endings before rendering, preventing unexpected formatting breaks in JetBrains chat.
- Recover pending questions and permission prompts after reconnecting to an existing session.
- Use normal session model defaults when creating sessions in new worktrees.
- Ground selected-code prompts in the active editor selection so the agent receives the intended context.
- Remove deselected models from custom OpenAI-compatible providers, including delete-and-recreate flows and providers saved in another settings scope.
- Improve Swarm board readability by wrapping long messages, keeping the board open while navigating, and adding copy-all.

### Changed

- Update the bundled JetBrains CLI pin to Kilo CLI v7.7.7, including the latest CLI runtime fixes from the OpenCode v1.18.20 merge.

## [7.1.7-rc.3] - 2026-09-21

### Added

- Added unique avatars for subagents and a background agents strip in the session header.
- Show scheduled/progress polish for session actions with a shimmering progress footer.

### Fixed

- Stopped a slow `gh` lookup from blanking PR badges.
- Made worktree runs use the worktree's own logs and npm configs.

## [7.1.7-rc.2] - 2026-09-17

### Added

- Add a Marketplace page to JetBrains settings for browsing, installing, and removing marketplace agents, MCP servers, and skills without leaving the IDE.
- Add Kilo Swarm support to JetBrains, including an Agent Behavior toggle, readable board tool cards, and a board viewer for session collaboration.
- Add a cleanup flow for leftover Agent Manager worktree folders, with size reporting, git-checkout warnings, and safe removal from JetBrains.

### Fixed

- Collapse pasted text in JetBrains only after larger 15-line or 4000-character blocks, matching VS Code and avoiding over-folding ordinary snippets.
- Recover shared agent board reads when a stale or foreign cursor appears, instead of leaving a sub-agent stuck on repeated tool errors.
- Clear stopped session status before publishing status events, so reload no longer stays blocked by a session that already finished.
- Reduce unnecessary sandbox escalation prompts for read-only `git` and `gh` commands while keeping mutating commands protected.

### Changed

## [7.1.7-rc.1] - 2026-09-15

### Added

- Fold and unfold large pasted text blocks directly from the prompt input and transcript.

### Fixed

- Pause the working timer while waiting on a permission prompt or a question.
- Prevent snapshot progress from hanging a session.
- Keep diagnostics edits responsive during large edits.
- Warn when posting to the shared board targets a stopped subagent.
- Keep a session goal running when a new message arrives instead of dropping it.
- Only route auxiliary tasks to `kilo-auto/small` when using Kilo credentials.
- Stop looping on repeated malformed tool calls.
- Keep Keep Awake active while a wakeup is scheduled, and clear it when a session with pending wakeups is deleted.
- Speed up local recall searches and improve match ranking.
- Link sessions to their pull requests without a slow, timed `gh pr view` probe.
- Submit and cancel custom answers correctly in the question dialog.
- Format detailed code review findings as distinct sections.

### Changed

- Speed up the first worktree snapshot by skipping unnecessary re-hashing of the checkout.
- Skip resolving the source project when moving sessions without changes, for faster session moves.
- Bump the bundled CLI to v7.7.2.

## [7.1.6] - 2026-09-08

### Added

- Move a session to a worktree directly from the worktree editor.
- Fork a session from the worktree editor.
- Add Ctrl+1/2/3/0 shortcuts to cycle mode, model, and reasoning effort.
- Exclude Kilo worktrees from IntelliJ project indexing.
- Run project run configurations delegated to Gradle inside a worktree.
- Surface pull request and run status in the Agent Manager worktree list.

### Fixed

- Refresh pull request badges app-wide when the IDE regains focus.
- Settle attention badges correctly during auto-approve.
- Fill session dialog cards with a raised surface instead of a flat background.
- Fixed config warnings being attributed to the IDE's working directory instead of the actual project, which could show a stray "home directory" warning banner.
- Fixed worktree deletion blocking the UI for large directories and failing when other worktrees were busy at the same time.
- Fixed the worktree session list unexpectedly expanding when starting or forking a session.
- Reduced CLI startup overhead on Windows.
- Sped up cold session loading.
- Fixed inference cost showing as $0 for OpenRouter BYOK sessions.

## [7.1.6-rc.3] - 2026-09-08

### Fixed

- Fixed config warnings being attributed to the IDE's working directory instead of the actual project, which could show a stray "home directory" warning banner.
- Fixed worktree deletion blocking the UI for large directories and failing when other worktrees were busy at the same time.
- Fixed the worktree session list unexpectedly expanding when starting or forking a session.
- Fixed `kilo run` returning a success exit code even when no assistant message was produced.
- Reduced CLI startup overhead on Windows.
- Sped up cold session loading.
- Fixed inference cost showing as $0 for OpenRouter BYOK sessions.

## [7.1.6-rc.2] - 2026-09-06

### Fixed

- Replace internal IntelliJ badge-icon APIs used for the worktree live-run indicator with a supported approach, fixing a plugin verification failure.

## [7.1.6-rc.1] - 2026-09-05

### Added

- Move a session to a worktree directly from the worktree editor.
- Fork a session from the worktree editor.
- Add Ctrl+1/2/3/0 shortcuts to cycle mode, model, and reasoning effort.
- Exclude Kilo worktrees from IntelliJ project indexing.
- Run project run configurations delegated to Gradle inside a worktree.
- Surface pull request and run status in the Agent Manager worktree list.
- Add task-scoped shared agent boards (Swarm), including agent identity, execution state, and preselected question answers.

### Fixed

- Refresh pull request badges app-wide when the IDE regains focus.
- Settle attention badges correctly during auto-approve.
- Fill session dialog cards with a raised surface instead of a flat background.

## [7.1.5] - 2026-09-01

### Fixed

- Keep Agent Manager run/action buttons available while the IDE is indexing, instead of disabling them and showing "waits for analysis" tooltips.

## [7.1.4] - 2026-09-01

### Added

- feat: keep background agents running when the main agent stops by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/13641
- feat(remote): advertise instance kind and process identity by @iscekic in https://github.com/Kilo-Org/kilocode/pull/13565
- feat(agent-manager): show CLI activity in terminal tabs and worktrees by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/13645
- feat(vscode): open all background agents from the toolbar by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/13665

### Fixed

- fix(vscode): preserve packaged Playwright runtime by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/13637
- fix(vscode): default Agent Manager terminals to the side panel by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/13630
- fix(agent-manager): preserve side panels across context switches by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/13610
- fix(vscode): show background agents collapse icon by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/13646
- fix(agent-manager): keep inspectors open on browser state updates by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/13650
- fix(cli): surface real tool name when tool call repair fails by @maphew in https://github.com/Kilo-Org/kilocode/pull/13446
- fix(vscode): keep finished background agents compact by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/13663
- fix(jetbrains): show a changes badge for uncommitted worktree work by @kirillk in https://github.com/Kilo-Org/kilocode/pull/13636
- fix(agent-manager): speed up long-session forks by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/13666
- fix(cli): wait for background continuations before headless exit by @lambertjosh in https://github.com/Kilo-Org/kilocode/pull/13623
- fix(jetbrains): rescale Agent Manager list rows on IDE zoom by @kirillk in https://github.com/Kilo-Org/kilocode/pull/13635
- fix(cli): remember bash permission migration by @noobezlol in https://github.com/Kilo-Org/kilocode/pull/12642
- fix(vscode): align answered question font with tool output by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/13667
- fix(jetbrains): open the worktree row popup only for pull requests by @kirillk in https://github.com/Kilo-Org/kilocode/pull/13676
- fix(cli): separate environment details from user prompt text by @maphew in https://github.com/Kilo-Org/kilocode/pull/13190

### Changed

- release(jetbrains): v7.1.3 by @kilo-maintainer[bot] in https://github.com/Kilo-Org/kilocode/pull/13634
- Undefined or null by @WebReflection in https://github.com/Kilo-Org/kilocode/pull/13639
- refactor(gateway): share device authorization HTTP requests by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/13642
- refactor(vscode): share terminal directory blocking by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/13644
- refactor(vscode): share context request bookkeeping by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/13643
- refactor(vscode): share not-found error detection by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/13647
- refactor(ui): share project-relative path formatting by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/13649
- refactor(cli): share common bash permission entries by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/13648
- refactor(vscode): share local activity indicator by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/13651
- refactor(kilo-console): remove duplicate remote MCP normalization by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/13653
- refactor(vscode): reuse Git directory resolver by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/13652
- refactor(vscode): share autocomplete FIM model selection by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/13655
- refactor(cli): reuse config overlay reader after updates by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/13654
- refactor(vscode): reuse Markdown fence formatting by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/13657
- refactor(vscode): share dropped mention text insertion by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/13656
- refactor(kilo-console): share CLI settings toggle by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/13658
- refactor(vscode): reuse metadata leaf validators by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/13660
- refactor(vscode): share context menu styles by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/13659
- refactor(kilo-console): share model picker choices by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/13661
- refactor(vscode): reuse script error formatting by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/13662
- refactor(kilo-console): share available provider selection by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/13664

## [7.1.3] - 2026-08-31

### Added

- Hover a worktree row to see its pull request details, review state, and CI status at a glance.
- Copy a worktree's branch name, path, or pull request reference (title plus link) from the worktree row menu.
- Guided onboarding on first launch, including a wizard that imports your Kilo v5 settings and providers.

### Fixed

- Selecting a model from a custom provider now resolves its API key environment variable correctly, and keeps custom headers when the variable is cleared.
- Pull request and GitHub status now refresh promptly when you return to the IDE, without flooding the backend with lookups.
- Keep showing a pull request when GitHub declines review details or the API budget is spent, instead of blanking the badges.
- Onboarding and the migration wizard stay usable if Skip or Later fails.
- Center the empty state in the diff editor.
- Worktree row popups no longer clip long pull request titles or jump while the list refreshes.

### Changed

- Refreshed the JetBrains Marketplace listing description.

## [7.1.2] - 2026-08-31

### Added

- Run and manage build/run configurations directly from the worktree editor.
- Render all Mermaid diagram types in chat, not just flowcharts.
- Add worktree transfer safety checks, unified change summaries, setup scripts, and GitHub integration controls.
- Add a session right-click menu with sharing actions.

### Fixed

- Stop showing a false "Git is not installed" warning for worktrees that were deleted from disk.
- Linkify URLs inside inline code in chat.
- Stop the mode picker from cancelling a running session.
- Reduce Kilo Core CLI startup initialization work.

### Changed

- Consolidate worktree change summaries into the Changes panel.

## [7.1.2-rc.1] - 2026-08-31

### Added

- Add a session right-click menu with sharing actions.
- Run and manage build/run configurations directly from the worktree editor.
- Render all Mermaid diagram types in chat, not just flowcharts.
- Add worktree transfer safety checks, unified change summaries, setup scripts, and GitHub integration controls.

### Fixed

- Stop showing a false "Git is not installed" warning for worktrees that were deleted from disk.
- Linkify URLs inside inline code in chat.
- Stop the mode picker from cancelling a running session.
- Reduce Kilo Core CLI startup initialization work.

### Changed

- Consolidate worktree change summaries into the Changes panel.

## [7.1.1] - 2026-08-28

### Added

- Render Mermaid diagrams directly in JetBrains chat, with editor-tab viewing, zoom, pan, fit-to-view, source view, and PNG copy support.
- Add clearer JetBrains worktree session empty states, labeled create actions, and a persisted toggle for showing or hiding the worktree session list.

### Fixed

- Retry failed JetBrains turns by continuing the original request, keeping transcript and workspace context intact instead of rolling back or appending a placeholder prompt.
- Surface JetBrains failed-turn errors more clearly and hide the failure card as soon as Retry starts.
- Prevent compaction recovery from replaying requests incorrectly, looping, or dropping pending tool progress in Kilo Core.
- Avoid unsafe indexing and checkpoint cleanup behavior in filesystem roots, home directories, and protected parent directories.
- Return real subagent results instead of empty task responses in Kilo Core.
- Avoid duplicated plan-mode permission rule stacking.

### Changed

- Update the pinned Kilo Core CLI used by JetBrains from 7.4.23 to 7.5.5.
- Improve JetBrains worktree session guidance with branch-aware copy and localized empty-state text.

## [7.1.1-rc.1] - 2026-08-27

### Added

- Open Mermaid diagrams in JetBrains editor tabs with zoom, pan, fit-to-view, source view, and PNG copy support.
- Add clearer JetBrains worktree session empty states, labeled create actions, and a persisted toggle for showing or hiding the worktree session list.

### Fixed

- Retry failed JetBrains turns by continuing the original request, keeping transcript and workspace context intact instead of rolling back or appending a placeholder prompt.
- Surface JetBrains failed-turn errors more clearly and hide the failure card as soon as Retry starts.
- Avoid duplicated plan-mode permission rule stacking in Kilo Core.

### Changed

- Update the pinned Kilo Core CLI used by JetBrains from 7.4.23 to 7.5.5.
- Improve JetBrains worktree session UX with branch-aware guidance and localized copy updates.

## [7.1.0] - 2026-08-26

### Added

- Add the JetBrains Agent Manager beta for creating, opening, organizing, renaming, deleting, and tracking worktree-based tasks and their sessions from the IDE.
- Show Agent Manager worktree activity, changes, ahead/behind, pull request, failure, and attention badges with clearer row actions, menus, tooltips, and drag-and-drop reordering.
- Add New, From PR, and From Branch tabs to the New Worktree dialog for clearer worktree creation and import flows.
- Add JetBrains logging settings with log reveal and backend log download actions for easier diagnostics.
- Add JetBrains workflow settings so workflows can be reviewed and managed from the plugin.
- Show permission-prompt diffs and approval reasons on JetBrains tool cards before acting on tool requests.
- Open sub-agent sessions in JetBrains editor tabs with live collapsed task previews.
- Add Retry to failed JetBrains chat turns so the original request can be rerun without retyping.

### Fixed

- Improve Agent Manager reliability by anchoring worktrees to the main repository storage, pruning stale metadata, hiding dead managed worktrees, refusing unmanaged paths, and preserving session history by worktree.
- Keep failed, stopped, deleted, resumed, and recovered JetBrains sessions represented correctly in chat, session lists, worktree rows, activity badges, and Agents-tab attention dots.
- Detect unsupported JetBrains remote workspaces and missing or moved worktree folders with clearer in-session states instead of ambiguous failures.
- Keep slash completion open and responsive while typing quickly.
- Stabilize JetBrains chat and Agent Manager layout, including header popups, PR badges, row spacing, hover popups, overlays, worktree tab painting, and dialog branch pickers.
- Preserve project-level snapshot disabling across restarts after choosing to disable snapshots from the slow-repo prompt.
- Keep Ask and Plan modes read-only even when broad permission rules are configured.
- Improve Kilo Core reliability for JetBrains by preserving output budgets, recovering reasoning-only incomplete responses, preserving Cerebras completion limits, restoring terminal startup, and removing duplicate skill catalog content from prompts.
- Fix Agent Manager session creation on strict providers and OpenAI Responses API models by allowing nullable tool fields and explicit provider selection.
- Clear empty failed assistant responses when sending a normal follow-up after a provider failure.

### Changed

- Update the pinned Kilo Core CLI used by JetBrains from 7.4.22 to 7.4.23.
- Improve Kilo Core cold and warm startup speed for JetBrains and other clients.
- Show failed-turn details in a clearer error card with the error kind and retry action, while manually stopped turns render as a muted "Stopped" note.
- Put new, imported, or moved Agent Manager worktrees at the top of the list unless manually reordered.
- Make Agent Manager rows visually quieter with regular-weight labels, subdued idle icons, and less stale deleted-session status.
- Remove the experimental agent requirements and task-aware output pruning features from the bundled Kilo Core runtime.
- Remove an unused JetBrains Compose compiler plugin dependency.

## [7.1.0-rc.5] - 2026-08-26

### Added

- Add separate New, From PR, and From Branch tabs to the JetBrains New Worktree dialog, replacing the old import radio buttons with clearer workflows.
- Add Retry to failed JetBrains chat turns so you can roll back the failed response and rerun the original request without retyping it.

### Fixed

- Stop showing error badges and Agents-tab attention dots after you manually stop a turn.
- Keep deleted sessions from briefly reappearing as running, failed, or waiting in session lists and Agent Manager activity badges.
- Prevent the New Worktree dialog from crashing when IntelliJ drops an editable branch picker editor during layout.
- Detect pull requests for imported worktrees more reliably and avoid worktree tab paint artifacts.
- Clear empty failed assistant responses when you send a normal follow-up after a provider failure.

### Changed

- Show failed-turn details in a clearer error card with the error kind and retry action, while stopped turns now render as a simple muted "Stopped" note.

## [7.1.0-rc.4] - 2026-08-25

### Added

- Let Agent Manager tasks choose both provider and model so similarly named models across providers can be selected reliably.
- Show clearer missing-folder states for deleted or moved JetBrains worktrees.

### Fixed

- Keep JetBrains Agent Manager worktrees anchored to the main repository's managed storage, preventing nested worktree data loss when the IDE is opened inside a linked worktree.
- Harden JetBrains worktree cleanup by pruning stale git metadata, hiding dead managed worktrees, refusing unmanaged paths, and blocking parent removal while nested worktrees are live.
- Surface failed JetBrains sessions consistently in worktree and session lists, and keep the Agents attention dot active until the problem is resolved.
- Restore running indicators when resuming sessions instead of leaving stale stopped or error state visible.
- Keep JetBrains session hover popups attached to the correct card, within the visible session area, and hidden behind blocking overlays.
- Keep worktree PR badges clickable after row reuse and layout changes.

### Changed

- Improve Kilo Core startup speed for JetBrains and other clients, especially default TUI launch and short-lived commands.
- Put new, imported, or moved JetBrains Agent Manager worktrees at the top of the list and keep that ordering across reloads unless manually reordered.
- Make JetBrains Agent Manager rows visually quieter with regular-weight labels, subdued idle icons, and pruning of stale deleted-session status.

## [7.1.0-rc.3] - 2026-08-24

### Added

- Add JetBrains logging settings with log reveal and backend log download actions for easier diagnostics.
- Add JetBrains workflow settings so workflows can be reviewed and managed from the plugin.
- Show permission-prompt diffs and approval reasons on JetBrains tool cards before acting on tool requests.
- Open sub-agent sessions in JetBrains editor tabs with live collapsed task previews.
- Improve JetBrains Agent Manager worktrees and chat with worktree branch/PR actions, drag-and-drop reordering, worktree progress, stable activity rows, and session-history scoping.

### Fixed

- Detect unsupported JetBrains remote workspaces and surface the problem in the session instead of failing ambiguously.
- Keep slash completion open and responsive while typing quickly.
- Prevent chat header popups, PR badges, row heights, row spacing, and worktree metadata from drifting out of alignment.
- Keep JetBrains worktree actions visible only when sessions are idle, and enable moving worktrees from local changes.
- Improve Core reliability for JetBrains by preserving output budgets, retrying reasoning-only incomplete responses, sending max-step instructions correctly, preserving Cerebras completion limits, and clarifying background task orchestration.

### Changed

- Bump the pinned Kilo Core CLI used by JetBrains releases to 7.4.23.
- Remove an unused JetBrains Compose compiler plugin dependency.

## [7.1.0-rc.2] - 2026-08-18

### Added

- Add the JetBrains Agent Manager beta for creating, opening, organizing, renaming, and deleting worktree-based tasks and their sessions from the IDE.
- Show worktree activity, change, ahead/behind, and pull request badges in Agent Manager, with clearer row actions, menus, and tooltips.
- Support opening Agent Manager worktrees in new windows and dedicated terminal tabs.

### Fixed

- Improve JetBrains chat readability and scrolling with centered readable width, refreshed prompt chrome, stable tail-follow behavior, and clearer failed-turn outcome cards.
- Unblock JetBrains release verification by replacing internal and override-only IntelliJ API usage with verifier-safe public API paths.
- Keep the migration wizard visible across reconnects and restore worktree session creation after migration completes.
- Show the intended empty session panel for empty persisted sessions instead of a blank transcript.
- Preserve recovered non-idle session states, including pending permission, pending question, retry, and offline states.
- Keep Ask and Plan modes read-only even when broad global permission rules are configured.
- Preserve project-level snapshot disabling across restarts after choosing to disable snapshots from the slow-repo prompt.
- Remove duplicated skill catalog content from Kilo Core prompts to reduce request size while preserving lazy skill loading.

### Changed

- Reuse the session modal layout for the JetBrains migration wizard.

## [7.1.0-rc.1] - 2026-08-18

### Added

- Add the JetBrains Agent Manager beta for creating, opening, organizing, renaming, and deleting worktree-based tasks and their sessions from the IDE.
- Show worktree activity, change, ahead/behind, and pull request badges in Agent Manager, with clearer row actions, menus, and tooltips.
- Support opening Agent Manager worktrees in new windows and dedicated terminal tabs.

### Fixed

- Improve JetBrains chat readability and scrolling with centered readable width, refreshed prompt chrome, stable tail-follow behavior, and clearer failed-turn outcome cards.
- Keep Ask and Plan modes read-only even when broad global permission rules are configured.
- Preserve project-level snapshot disabling across restarts after choosing to disable snapshots from the slow-repo prompt.

### Changed

## [7.0.16] - 2026-08-14

### Added

### Fixed

- Improve JetBrains chat readability with refreshed session surfaces, softer spacing, clearer prompt bubbles, and more consistent hover states.
- Make JetBrains CLI downloads more reliable by retrying transient failures and rate limits, and by avoiding authentication on public CLI asset fetches.

### Changed

- Update the JetBrains plugin CLI pin to Kilo Core 7.4.22.
- Refresh Kilo Core with upstream provider, model variant, and session runtime updates.

## [7.0.15] - 2026-08-10

### Added

- Include editor context in JetBrains prompts, including the active file, open and visible files, selected text, and shell context when available.
- Show selected text and attached files as prompt attachments in user messages, with clickable links back to source files and selections.
- Add a JetBrains Context setting to enable or disable automatic editor context.

### Fixed

- Avoid JetBrains prompt editor crashes during undo/redo bulk updates.
- Keep completed question and tool views in the correct JetBrains transcript position.
- Keep JetBrains chat pinned to the bottom when a turn finishes after modified-file updates.

## [7.0.14] - 2026-08-06

### Fixed

- Improve slash command matching in the JetBrains plugin so typed commands resolve more reliably.
- Avoid startup crashes when the Kilo CLI database is temporarily locked by another process.

## [7.0.13] - 2026-08-05

### Added

- Show the pinned Kilo Core version and whether JetBrains is using a downloaded or bundled CLI build.

### Fixed

- Avoid GitHub checksum API rate limits when JetBrains verifies downloaded Kilo Core CLI assets.
- Add dropped files as JetBrains file references so attachments are available to Kilo reliably.
- Stop eager Kilo Core file watchers when running from JetBrains to reduce unnecessary background work.
- Improve JetBrains session diff rendering, including full-file editor diffs, multi-hunk diffs, fallback handling, gutter line numbers, and session-scoped diff paths.
- Speed up local recall searches in Kilo Core.
- Omit persona details from generated session names.
- Make invalid tool-argument errors clearer and more actionable to the model.
- Handle SQLite lock errors more gracefully.

### Changed

- Bump the JetBrains CLI pin to Kilo CLI v7.4.20.
- Include upstream OpenCode updates through v1.17.13.
- Adopt upstream reasoning variant metadata from OpenCode v1.18.11.

## [7.0.13-rc.1] - 2026-08-05

### Added

- Show the pinned Kilo Core version and whether JetBrains is using a downloaded or bundled CLI build.
- Add JetBrains developer tooling for pinning, unpinning, and updating the bundled Kilo Core CLI used by the plugin.
- Support resuming Claude and Codex sessions through the bundled Kilo Core runtime.
- Add remote CLI file delivery support for attachment flows.

### Fixed

- Avoid GitHub checksum API rate limits when JetBrains verifies downloaded Kilo Core CLI assets.
- Add dropped files as JetBrains file references so attachments are available to Kilo reliably.
- Stop eager Kilo Core file watchers when running from JetBrains to reduce unnecessary background work.
- Improve JetBrains session diff rendering, including full-file editor diffs, multi-hunk diffs, fallback handling, gutter line numbers, and session-scoped diff paths.
- Preserve configured subagent routing in Kilo Core.
- Defer threshold compaction during active tool loops so long-running sessions do not compact at unsafe points.
- Speed up local recall searches in Kilo Core.
- Stop inline skill-shell documentation examples from triggering permission prompts.
- Omit persona details from generated session names.
- Skip Kilo Core startup work for informational commands.
- Make invalid tool-argument errors clearer and more actionable to the model.
- Allow explicit external markdown sources in Kilo Core.
- Handle SQLite lock errors more gracefully.

### Changed

- Bump the JetBrains CLI pin to Kilo CLI v7.4.20.
- Include upstream OpenCode updates through v1.17.13.
- Adopt upstream reasoning variant metadata from OpenCode v1.18.11.

## [7.0.12] - 2026-08-01

### Added

- Support sending another JetBrains prompt while a session is still running. Queued prompts now appear in the conversation and can be removed before Kilo starts processing them.
- Show verbatim skill commands and the skill name in JetBrains permission prompts so approvals are easier to review.
- Add improved session changes and diff review, including branch changes in the session header, richer diff navigation, and full-context file diffs.
- Support executing commands from skill context with batch approval.

### Fixed

- Keep JetBrains permission prompts deterministic, including queued permissions, compacted summaries, escaped skill names, and auto-approve transitions.
- Improve JetBrains diff review reliability by restoring toolbar actions, aligning file headers, bounding branch-diff patch loading, and preserving promoted permissions.
- Improve large branch diff performance by capping huge inline diff previews, compacting diff tree paths, and allowing horizontal scrolling for long file names.
- Reflow existing long chat sessions after they load so transcripts lay out at the correct width without needing to resize the tool window.
- Keep the prompt send/stop button synchronized when attachments are added, removed, or cleared while a session is busy.
- Reduce transcript restyling work during streaming so large sessions remain responsive.
- Prevent CLI agent loops from freezing when a provider stalls after response headers.
- Enforce permissions for shell commands that cannot be scanned by the parser, and fail closed for untrusted or malformed skill command batches.
- Keep session reverts atomic and make snapshot diffs more resilient on Windows.
- Surface provider stream error details more clearly and keep retry handling consistent for rate limits and response stream failures.
- Handle missing nested config unsets and remove unset config keys from layered config files.
- Reduce CLI startup time by deferring Kilo module loading and telemetry work.

### Changed

- Bump the JetBrains CLI pin to Kilo CLI v7.4.17.
- Include upstream OpenCode updates through v1.17.9.

## [7.0.12-rc.4] - 2026-08-01

### Fixed

- Improve large branch diff performance by capping huge inline diff previews, compacting diff tree paths, and allowing horizontal scrolling for long file names.
- Reflow existing long chat sessions after they load so transcripts lay out at the correct width without needing to resize the tool window.
- Keep the prompt send/stop button synchronized when attachments are added, removed, or cleared while a session is busy.
- Reduce transcript restyling work during streaming so large sessions remain responsive.
- Hide expanded diff folder badges and refresh diff tree layout correctly when folders are toggled.

## [7.0.12-rc.3] - 2026-07-31

### Added

- feat(agent-manager): add embedded side-panel terminal destination by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/12598
- feat(opencode): route websearch Exa through Kilo proxy by @IamCoder18 in https://github.com/Kilo-Org/kilocode/pull/12470
- feat(agent-manager): reveal jump shortcut badges while modifier is held by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/12631
- feat(vscode): add prompt navigator rail to chat transcript by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/12632
- feat(agent-manager): support multiple side-panel terminals by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/12633
- feat(agent-manager): show worktree name on hover card by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/12634
- feat(tui): make Context and Token Usage sidebar sections collapsible by @IamCoder18 in https://github.com/Kilo-Org/kilocode/pull/11986
- feat(tui): register `/auto-approve` slash command for toggling auto-approve mode by @IamCoder18 in https://github.com/Kilo-Org/kilocode/pull/12444
- feat(i18n): mention @ file references in chat input placeholder by @sylwester-liljegren in https://github.com/Kilo-Org/kilocode/pull/11984
- feat(telemetry): include host OS properties by @chrarnoldus in https://github.com/Kilo-Org/kilocode/pull/12641
- feat(vscode): add Persian (Farsi) UI language by @bsflasher in https://github.com/Kilo-Org/kilocode/pull/12424
- feat(agent-manager): add diff scope selector by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/12681
- feat(agent-manager): run project scripts in the selected terminal by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/12680
- feat: configure web search availability for all providers by @lambertjosh in https://github.com/Kilo-Org/kilocode/pull/12369
- feat(tui): execute cmds in skill context by @bagatao-anaconda in https://github.com/Kilo-Org/kilocode/pull/12604
- feat(vscode): multi-project Agent Manager by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/12566
- feat(agent-manager): key diff review by selection with per-session scope by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/12709
- feat(agent-manager): run setup scripts in panel terminal by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/12703
- feat(vscode): show verbatim skill commands and skill name in permission prompt by @bagatao-anaconda in https://github.com/Kilo-Org/kilocode/pull/12606
- feat(jetbrains): show verbatim skill commands and skill name in permission prompt by @bagatao-anaconda in https://github.com/Kilo-Org/kilocode/pull/12724
- feat(jetbrains): improve session changes and diff review by @kirillk in https://github.com/Kilo-Org/kilocode/pull/12612

### Fixed

- fix(cli): enforce permissions on shell commands the parser fails to scan by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/12585
- fix(ci): docs-sync bot — no errors, no timeouts, no lost PRs by @iscekic in https://github.com/Kilo-Org/kilocode/pull/12580
- fix(cli): prevent agent-loop freeze when a provider stalls after headers by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/12588
- fix(cli): keep session reverts atomic by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/12587
- fix(vscode): avoid eager worktree watchers by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/12593
- fix(nix): use the required Bun version for builds by @noobezlol in https://github.com/Kilo-Org/kilocode/pull/12592
- fix(vscode): show prompt input toggle tooltips instantly by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/12591
- fix: make snapshot diffs resilient on Windows by @noobezlol in https://github.com/Kilo-Org/kilocode/pull/12583
- fix(cli): include credentials in console URLs printed for headless users by @IamCoder18 in https://github.com/Kilo-Org/kilocode/pull/12333
- fix(vscode): make message copy buttons reliable by @mjnaderi in https://github.com/Kilo-Org/kilocode/pull/12123
- fix(ci): authenticate JetBrains OpenAPI codegen GitHub API calls by @kirillk in https://github.com/Kilo-Org/kilocode/pull/12603
- fix(agent-manager): keep terminal destination consistent across windows by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/12629
- fix(vscode): speed up embedded terminal startup and fix cold-connection race by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/12630
- fix(cli): exclude gpt-5.6 from ChatGPT subscriptions by @chrarnoldus in https://github.com/Kilo-Org/kilocode/pull/12601
- fix(vscode): stop flashing interruption warning on queued follow-up handoff by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/12639
- fix(cli): promote stable releases to rc by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/12647
- fix(agent-manager): keep terminal cursor visible by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/12658
- fix(ci): docs-sync bot passes --auto, drains its backlog, and reports readable causes; fix(cli): honest exit codes for headless runs by @iscekic in https://github.com/Kilo-Org/kilocode/pull/12605
- fix(vscode): persist MCP server toggle state by @Hardik180704 in https://github.com/Kilo-Org/kilocode/pull/12624
- fix(vscode): improve long-session prompt navigation by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/12656
- fix(cli): remove unset config keys from every layered config file by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/12687
- fix(cli): reduce startup time by deferring Kilo module loading and telemetry work by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/12682
- fix(agent-manager): make Cmd+/ terminal toggle reliable and sidebar-safe by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/12691
- fix(vscode): list past chats across the worktree family by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/12692
- fix(core): include underlying reason in ripgrep execution failures by @chrarnoldus in https://github.com/Kilo-Org/kilocode/pull/12684
- fix(agent-manager): open terminal when switching worktrees by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/12689
- fix(agent-manager): align panel terminal tabs with session tabs by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/12693
- fix(agent-manager): propagate base branch override to active diff source by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/12696
- fix(agent-manager): align Cmd+/ fallback with platform binding and one-shot echo by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/12694
- fix(cli): settle signal-terminated shell commands as 128 + signum by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/12698
- fix(memory): accept extra digest fields by @Hardik180704 in https://github.com/Kilo-Org/kilocode/pull/12675
- fix: surface provider error details from Responses API stream failures by @chrarnoldus in https://github.com/Kilo-Org/kilocode/pull/12700
- fix(docs-sync): intercept revert PRs and calibrate prompts by @iscekic in https://github.com/Kilo-Org/kilocode/pull/12708
- fix(vscode): restore Agent Manager terminals by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/12720
- fix(agent-manager): keep detail pane for unassigned sessions by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/12722
- fix(cli): stabilize Windows CI tests and rebalance slow shards by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/12723
- fix(cli): handle missing nested config unsets by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/12727
- fix(indexing): improvements to semantic_search tool description by @shssoichiro in https://github.com/Kilo-Org/kilocode/pull/12227
- fix(vscode): make cache hit rate write-aware by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/12738
- fix(cli): suppress AI SDK system message warning in TUI by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/12739

### Changed

- release(jetbrains): v7.0.12-rc.2 by @kilo-maintainer[bot] in https://github.com/Kilo-Org/kilocode/pull/12581
- chore(opencode): merge v1.17.6 through v1.17.9 by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/12460
- refactor(vscode): remove dead code from Agent Manager by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/12594
- refactor(vscode): remove unused webview context APIs and orphaned CSS by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/12596
- chore(vscode): remove unused translation keys by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/12602
- refactor(vscode): extract apply-to-local and worktree diff workflows out of AgentManagerApp by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/12636
- refactor(agent-manager): namespace terminal keys by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/12635
- refactor(vscode): share webview provider shell by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/12648
- refactor(agent-manager): consolidate import transaction by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/12651
- refactor(vscode): deduplicate config snapshots by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/12650
- chore(jetbrains): centralize test dependency versions by @hdcodedev in https://github.com/Kilo-Org/kilocode/pull/12608
- docs(kilo-docs): add documentation for referencing past chats via @ mentions by @emilieschario in https://github.com/Kilo-Org/kilocode/pull/12662
- docs: document Shift+Tab shortcut for cycling reasoning effort variants by @emilieschario in https://github.com/Kilo-Org/kilocode/pull/12661
- docs(kilo-docs): mention JetBrains in auto-approve settings by @emilieschario in https://github.com/Kilo-Org/kilocode/pull/12669
- docs(kilo-docs): document JetBrains plugin settings by @emilieschario in https://github.com/Kilo-Org/kilocode/pull/12668
- docs: document mobile app remote sessions, PR review, and session cost by @emilieschario in https://github.com/Kilo-Org/kilocode/pull/12667
- docs(checkpoints): document revert banner warnings and snapshot restoration by @emilieschario in https://github.com/Kilo-Org/kilocode/pull/12663
- Update the Cerebras provider example by @ryanl-cerebras in https://github.com/Kilo-Org/kilocode/pull/12620
- docs(agent-manager): document session overview, prompt, and stop by @emilieschario in https://github.com/Kilo-Org/kilocode/pull/12660
- refactor(cli): remove provably unused kilocode code by @marius-kilocode in https://github.com/Kilo-Org/kilocode/pull/12599
- docs: add Mixlayer provider page by @sodiumsun in https://github.com/Kilo-Org/kilocode/pull/12500
- docs(kilo-docs): document kilo cloud CLI usage and skill archives by @emilieschario in https://github.com/Kilo-Org/kilocode/pull/12664
- docs: add NVIDIA to BYOK providers by @lambertjosh in https://github.com/Kilo-Org/kilocode/pull/12576
- chore(jetbrains): bump CLI pin to v7.4.17 by @kilo-maintainer[bot] in https://github.com/Kilo-Org/kilocode/pull/12644
- docs(cli): deprecate Kilo Console by @lambertjosh in https://github.com/Kilo-Org/kilocode/pull/12701

## [7.0.12-rc.2] - 2026-07-27

### Added

### Fixed

- Fix the GitHub-hosted bundled JetBrains plugin build so signing uses certificate and private-key files during verification.

### Changed

## [7.0.12-rc.1] - 2026-07-27

### Added

- Support sending another JetBrains prompt while a session is still running. Queued prompts now appear in the conversation and can be removed before Kilo starts processing them.

## [7.0.11] - 2026-07-27

### Added

- Add a signed GitHub-hosted bundled JetBrains plugin build that includes the Kilo CLI for offline or restricted-network installs.

### Fixed

- Load global skills reliably from JetBrains projects that are not inside a Git repository.
- Support adaptive thinking for Claude Opus and Sonnet 5+ model identifiers across Anthropic, AI Gateway, and Bedrock providers.
- Flush pending cloud session updates when the Kilo Core runtime shuts down, reducing cases where the final assistant message is missing when a session is reopened elsewhere.
- Prune stale bundled CLI versions after upgrading bundled JetBrains installs.

### Changed

- Update the JetBrains CLI pin from Kilo Core 7.4.15 to 7.4.16.

## [7.0.10] - 2026-07-24

## [7.0.10] - 2026-07-24

### Added

- Render edit, write, and apply-patch tool results as expandable diff previews with clickable file links, change counts, syntax-highlighted diffs, and clearer multi-file patch sections.

### Fixed

- Improve session performance for large transcripts.
- Fix Kilo Core failures caused by strict OpenAI-compatible compaction requests, unexpected provider finish reasons, read-only database files at startup, AWS profile credentials, and config files being rewritten just by reading them.

### Changed

- Update the JetBrains CLI pin from Kilo Core 7.4.13 to 7.4.15.

## [7.0.9] - 2026-07-21

### Added

- Add a Rules settings page under Agent Behavior for managing instruction files and Claude Code compatibility.

### Fixed

- Restore importing cloud-only session history by updating the JetBrains CLI pin to Kilo Core 7.4.13.

### Changed

- Improve xAI prompt cache usage in Kilo Core for better cache hit rates.

## [7.0.8] - 2026-07-21

### Added

- Add settings for context controls, including context mentions and ignore patterns.
- Add settings for skills, including editing local skills and viewing remote skills as read-only.
- Add auto-approve settings for permission rules, with filters and wildcard labels.
- Use Kilo Core for JetBrains file mention search so @-mentions match CLI indexing behavior.

### Fixed

### Changed

- Update the JetBrains CLI pin from Kilo Core 7.4.5 to 7.4.11.

## [7.0.7] - 2026-07-15

### Added

- Add support for OpenAI-compatible custom providers.

### Fixed

- Improve custom provider setup by validating required fields and showing configuration errors in the dialog.
- Close the custom provider dialog correctly after adding a provider.
- Clean up deleted custom providers by using the disconnect flow.

### Changed

- Keep the JetBrains plugin pinned to Kilo Core 7.4.5 for this release.

## [7.0.6] - 2026-07-14

### Fixed

- Honor the IDE's certificate and proxy settings for outbound HTTPS requests.
- Scale the session UI correctly with IDE zoom, fixing double-scaled heights and extra empty space in the transcript and prompt composer.

## [7.0.5] - 2026-07-14

### Added

- Add an elapsed-time indicator to the session progress footer so long-running tasks show how long they have been active.
- Support importing legacy JetBrains v5 data directly from raw storage when the previous consolidated migration file is unavailable.

### Fixed

- Restore the v5 migration wizard for users whose legacy provider, OAuth, MCP, mode, setting, or session data was not detected during upgrade.
- Improve migration reliability by preserving checklist todos, importing legacy tool calls as assistant parts, validating raw session IDs, and reducing migration memory usage.
- Polish session controls with more native prompt icons, progress footer spacing, auto-hiding prompt scrollbars, and improved rollback/redo scrolling.

### Changed

- Keep the JetBrains plugin pinned to Kilo Core 7.4.5 for this release.

## [7.0.4] - 2026-07-10

### Fixed

- Stop orphaned Kilo Core processes on Windows so closing the IDE no longer leaves a lingering `kilo serve` process or blocks the next IDE launch.
- Improve JetBrains CLI shutdown ordering so app close kills the process tree before closing streams, preventing Windows shutdown deadlocks.

## [7.0.3] - 2026-07-10

### Added

- Add rollback redo controls in JetBrains sessions so reverted changes can be restored from the chat UI.
- Add inline revert progress in JetBrains sessions, including localized status text and safer cancellation handling.
- Add Kilo Core support for localized commit-message generation, AI image generation, large bash-output pruning, and improved model-usage display.

### Fixed

- Harden Kilo Core startup and shutdown so startup failures show clearer diagnostics, app close stops the CLI process, and lingering child processes are cleaned up more reliably.
- Fix workspace reload recovery so stale reload state no longer disrupts the session connection.
- Fix JetBrains rollback and revert flows so prompt focus, scroll state, diff order, and turn state are preserved more reliably.
- Fix Kilo Core Bedrock SSO credential resolution and commit-message error handling when no changes are available.

### Changed

- Update the JetBrains plugin to download Kilo Core 7.4.5.

## [Unreleased]

## [7.0.2] - 2026-07-07

### Added

- First GA release of the native Kilo extension for JetBrains IDEs.
- Download the pinned Kilo Core release at runtime instead of bundling CLI binaries, keeping the JetBrains plugin smaller while verifying downloaded archives before use.
- Show Kilo Core runtime details from the JetBrains plugin so users can see which Core release is active.

### Fixed

- Improve JetBrains runtime CLI download reliability by pruning stale binaries, using the shell environment for PATH resolution, and surfacing exact release-resolution failures.

### Changed

- Polish JetBrains chat UI with auto-collapsing reasoning previews, clearer retry/offline footer state, and more balanced prompt, code, question, todo, history, and popup spacing.
- Show the active routed model name and remote status more consistently in CLI runtime surfaces.

## [7.0.2-rc.2] - 2026-07-07

### Added

- Show compact previews for collapsed reasoning blocks so long assistant reasoning stays readable without taking over the transcript.
- Add clearer Kilo Core runtime information and diagnostics for release download failures.

### Fixed

- Resolve the CLI executable using the user's shell environment so custom PATH setups work when sessions start from JetBrains.
- Keep retry and offline status visible in the session footer while preserving transcript context.
- Prevent oversized header popups by capping preview content.

### Changed

- Download the required Kilo Core release at runtime and prune stale cached runtime binaries automatically.
- Polish JetBrains chat spacing, prompt input behavior, question/todo layout, history scrolling, code block padding, and session background colors.

## [7.0.2-rc.1] - 2026-07-07

### Added

- Download the pinned Kilo Core release at runtime instead of bundling every CLI binary in the JetBrains plugin, keeping the Marketplace package smaller while still verifying downloaded artifacts.

## [7.0.1] - 2026-07-06

### Added

- Launch the first public Kilo JetBrains release with native JetBrains sessions and remote development support.

## [7.0.1-rc.15] - 2026-07-06

### Fixed

- Improve transcript rendering, prompt focus styling, settings clicks, and prompt picker interactions.

## [7.0.1-rc.14] - 2026-07-02

### Added

- Add Agent Behavior settings
- Show richer model picker details, including routed model information and clearer model badges.
- Show Kilo Pass usage, bonus credits, renewal dates, and top-up actions in the JetBrains user profile.

### Fixed

- Recover backend startup more reliably when event streams stall, reconnect, or are interrupted by stale failures.
- Resolve workspaces by project ID to avoid cross-project session confusion.
- Improve CLI recovery, config paths, and `.kilo` config directory handling.

## [7.0.1-rc.13] - 2026-06-23

### Added

- Add slash command and file mention completion in the prompt.
- Add support for clickable and explainable `@file` mentions in the prompt.

### Fixed

- Fix prompt undo/redo behavior and restore prompt focus after history navigation.
- Fix lazy session creation to avoid duplicate initialization.
- Fix prompt-training model disclosure.

### Changed

- Update the bundled CLI to include upstream OpenCode 1.15.13 changes.

## [7.0.1-rc.12] - 2026-06-18

### Added

- Provider settings management, including searchable provider lists, API-key configuration, OAuth provider login, provider enable/disable controls, disconnect actions, and shared provider metadata.
- Add copy controls to session messages so prompts and assistant responses can be copied directly from the transcript.
- Share codebase indexes across worktrees so Agent Manager and worktree sessions can use semantic search without duplicating the full index.

### Fixed

- Keep long JetBrains prompt input usable by capping growth, preserving scrolling, and hiding soft-wrap glyphs.
- Copy actions correctly in session.

### Changed

- Update the bundled CLI runtime to OpenCode 1.15.9

## [7.0.1-rc.11] - 2026-06-17

### Added

- Provider settings management, including provider catalog sections, provider descriptions, provider settings actions, disconnect flows, provider auth handling, and provider/model picker improvements.
- Session copy controls for chat messages.

### Fixed

- Cap JetBrains prompt input growth and hide soft wrap glyphs in the prompt field.
- Keep JetBrains provider toolbars and authentication overlays fixed, and improve provider API key dialog sizing.
- Clean up restartless unload behavior.
- Silence interrupted session notifications across clients.
- Always deny tool calls for system agents.

## [7.0.1-rc.10] - 2026-06-17

### Added

- Provider settings management, including provider catalog sections, provider descriptions, provider settings actions, disconnect flows, provider auth handling, and provider/model picker improvements.
- Session copy controls for chat messages.

### Fixed

- Cap JetBrains prompt input growth and hide soft wrap glyphs in the prompt field.
- Keep JetBrains provider toolbars and authentication overlays fixed, and improve provider API key dialog sizing.
- Clean up restartless unload behavior.
- Silence interrupted session notifications across clients.
- Always deny tool calls for system agents.

## [7.0.1-rc.9] - 2026-06-15

### Added

- Add prompt enhancement support.
- Support prompt and transcript attachments, including paste, drop, preview, and editor tab opening flows.

### Fixed

- Improve shell and markdown rendering, including code block spacing, terminal block retention, shell command highlighting, and session layout polish.

## [7.0.1-rc.8] - 2026-06-09

### Added

- Display search results and tool output in clearer, more readable JetBrains session cards.

### Fixed

- Improve session transcript scrolling so streaming updates, expanded cards, reasoning blocks, and mouse wheel scrolling preserve the user's position more reliably.
- Make session transcripts easier to scan with tighter spacing, aligned icons, cleaner card outlines, relative search paths, and less visual noise.
- Keep completed reasoning blocks expanded after a response finishes.
- Improve session stability during long-running or cancelled prompts.
- Restore automatic session titles, project skill discovery, and subagent isolation in forked sessions.
- Restore imported cloud session diffs.
- Compact sessions before the configured context limit is exceeded.

### Changed

- Update the bundled Kilo CLI runtime with the latest fixes used by the JetBrains plugin.

## [7.0.1-rc.7] - 2026-06-04

### Fixed

- Fixed JetBrains release notes rendering so notes from multiple releases display correctly.

## [7.0.1-rc.6] - 2026-06-03

### Fixed

- Model picker now highlights models that can be used for training.

## [7.0.1-rc.5] - 2026-06-03

### Added

- Added Feedback & Support entry points to the empty session screen
- Model and configuration settings, including config file shortcuts and separate CLI restart and reinstall actions.

### Fixed

- Prevented stale backend events from affecting sessions after a restart.
- Improved chat code blocks and made long or streaming session transcripts faster and more stable.

## [7.0.1-rc.4] - 2026-05-29

### Added

- Initial JetBrains plugin release with a native Kilo Code tool window.
- Chat sessions with streamed responses, tool output, reasoning, markdown, todos, and plan follow-ups.
- Native mode/model selection, account sign-in, permission prompts, and question flows.
- Local and cloud session history with search, reopen, rename/delete local sessions, and repository filtering.
- Migration wizard for legacy JetBrains plugin settings and chat history.
- Bundled Kilo CLI runtime for macOS, Linux, and Windows.
