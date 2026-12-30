// Kilo-specific translations and overrides
// Keys here will override any matching keys from upstream translations
export const dict = {
  "agentManager.worker.mode": "Swarm agent",
  "agentManager.worker.add": "Add Swarm Agent…",
  "agentManager.worker.new": "New Swarm Agent…",
  "agentManager.worker.start": "Start Swarm Agent",
  "agentManager.worker.joins": "Parent session:",
  "agentManager.worker.choose": "Select a parent session",
  "agentManager.worker.unavailable": "Session unavailable",
  "agentManager.worker.hint": "Shares the board and scratchpad without interrupting the parent session.",
  "session.model.connecting": "Connecting to model…",
  "session.model.switch": "Switch model…",
  "session.provider.unavailable": "Provider temporarily unavailable",
  "session.retry.countdown": "Retrying in {{seconds}}s",
  "session.model.connectionFailed": "Kilo couldn’t connect to {{model}}.",
  "session.model.unavailable": "Kilo couldn’t connect to {{model}}. Retry or choose another model.",

  "settings.aboutKiloCode.sessionSync.title": "Sync sessions with Kilo Cloud",
  "settings.aboutKiloCode.sessionSync.description":
    "Back up your conversations, view them on your phone, or continue with Cloud Agent. With Remote Control enabled, you can also interact with a running desktop session from your phone or browser.",
  "settings.aboutKiloCode.sessionSync.yourPreference": "Your preference",
  "settings.aboutKiloCode.sessionSync.off":
    "New sessions and updates from this device won’t sync to Kilo Cloud.",
  "settings.aboutKiloCode.sessionSync.unavailable": "Unavailable",
  "settings.aboutKiloCode.sessionSync.orgDenied":
    "Sync is off for {{organization}}. Your organization doesn’t allow local sessions to sync to Kilo Cloud.",
  "settings.aboutKiloCode.sessionSync.orgDeniedUnnamed":
    "Your organization doesn’t allow local sessions to sync to Kilo Cloud.",

  // Kilo Gateway provider translations
  "provider.connect.kiloGateway.byok.prefix": "For more usage stats, ",
  "provider.connect.kiloGateway.byok.link": "BYOK via Kilo's Gateway",
  "provider.connect.kiloGateway.byok.suffix": ".",

  // Provider settings translations
  "settings.providers.group.recommended": "Recommended",
  "settings.providers.note.kilo": "Access 500+ AI models",
  "settings.providers.note.opencode": "Curated models including Claude, GPT, Gemini and more",
  "settings.providers.note.anthropic": "Direct access to Claude models, including Pro and Max",
  "settings.providers.note.deepseek": "DeepSeek models for reasoning and coding tasks",
  "settings.providers.note.copilot": "Claude models for coding assistance",
  "settings.providers.note.openai": "GPT and Codex models with API key or ChatGPT login",
  "settings.providers.note.google": "Gemini models for fast, structured responses",
  "settings.providers.note.openrouter": "Access all supported models from one provider",
  "settings.providers.note.vercel": "Unified access to AI models with smart routing",

  // Reasoning block label
  "ui.reasoning.label": "Reasoning",

  // Marketplace
  "marketplace.card.installed": "Installed",
  "marketplace.card.install": "Install",
  "marketplace.card.remove": "Remove",
  "marketplace.card.removeScope": "Remove ({{scope}})",
  "marketplace.card.showMore": "Show more",
  "marketplace.card.showLess": "Show less",
  "marketplace.install.title": "Install {{name}}",
  "marketplace.install.scope": "Where should this be available?",
  "marketplace.install.scope.project": "Project",
  "marketplace.install.scope.global": "Global",
  "marketplace.install.scope.project.description":
    "Only this project. The installed files can be committed and shared with your team.",
  "marketplace.install.scope.global.description": "All projects on this machine. Stored in your user configuration.",
  "marketplace.install.destination": "Installation destination",
  "marketplace.install.includedSkills": "Included skills",
  "marketplace.install.about.mcp":
    "An MCP server gives Kilo additional tools for working with external services or local programs.",
  "marketplace.install.about.agent": "An agent adds a reusable role with its own instructions and permissions.",
  "marketplace.install.about.skill":
    "A skill adds task-specific instructions and resources that Kilo can load when needed.",
  "marketplace.install.about.plugin":
    "A plugin adds custom tools and integrations to Kilo. Plugins run with full permissions.",
  "marketplace.install.mcp.warning":
    "MCP servers can run local commands or connect to external services. Kilo will ask for permission before using their tools unless your permissions allow them automatically.",
  "marketplace.install.plugin.warning":
    "Plugins run code with full permissions. They can read and change your files, run commands, and access your credentials and network. Only install plugins you trust.",
  "marketplace.install.project.warning":
    "Project files may be committed to version control. Do not store secrets here unless the configuration references an environment variable.",
  "marketplace.install.learnMore": "Learn how Marketplace installs work",
  "marketplace.install.learnMcp": "Learn more about MCP",
  "marketplace.intro": "Install reusable agents, skills, MCP tools, and plugins for one project or every project.",
  "marketplace.intro.learnMore": "About Marketplace",
  "marketplace.install.prerequisites": "Prerequisites",
  "marketplace.install.installing": "Installing...",
  "marketplace.install.cancel": "Cancel",
  "marketplace.install.success": "Successfully installed!",
  "marketplace.install.failed": "Installation failed",
  "marketplace.install.done": "Done",
  "marketplace.install.close": "Close",
  "marketplace.install.mcp.signIn.message": "{{name}} is installed but needs sign-in before its tools can be used.",
  "marketplace.install.mcp.signIn.button": "Sign In",
  "marketplace.install.mcp.signIn.waiting": "Waiting for browser sign-in…",
  "marketplace.install.mcp.signIn.cancel": "Cancel",
  "marketplace.install.mcp.signIn.skip": "Later",
  "marketplace.install.mcp.signIn.success": "Signed in to {{name}}.",
  "marketplace.install.mcp.signIn.failed": "Sign-in to {{name}} failed.",
  "marketplace.remove.title": "Remove {{name}}?",
  "marketplace.remove.confirm":
    "Are you sure you want to remove this {{type}}? This will remove it from your {{scope}} configuration.",
  "marketplace.remove.cancel": "Cancel",
  "marketplace.remove.mcp.skills":
    "This also removes companion skills owned by this installation. Independently installed skills are kept.",
  "marketplace.remove.confirm.button": "Remove",
  "marketplace.search": "Search...",
  "marketplace.filter.all": "All Items",
  "marketplace.filter.notInstalled": "Not Installed",
  "marketplace.filter.relevant": "Relevant to my workspace",
  "marketplace.empty": "No items found",
  "marketplace.empty.relevant": "No relevant marketplace items found for this workspace.",
  "marketplace.badge.mcpServer": "MCP Server",
  "marketplace.badge.skills": "Includes skills",
  "marketplace.card.by": "by {{author}}",
  "marketplace.install.method": "Installation Method",
  "marketplace.install.agent.mode": "mode: {{mode}}",
  "marketplace.install.agent.steps": "steps: {{steps}}",
  "marketplace.install.parameters": "Parameters",
  "marketplace.install.optional": "(optional)",
  "marketplace.scope.project": "project",
  "marketplace.scope.global": "global",
  "marketplace.remove.type.mcp": "MCP server",
  "marketplace.remove.type.skill": "skill",
  "marketplace.remove.type.agent": "agent",
  "marketplace.remove.type.plugin": "plugin",
  "marketplace.remove.failed": "Failed to remove {{name}}",
  "marketplace.install": "Install",
  "marketplace.filter.installed": "Installed",
  "marketplace.error.dismiss": "Dismiss",
  "marketplace.warning.busyOne": "One session is running and will be interrupted",
  "marketplace.warning.busyMany": "Several sessions are running and will be interrupted",
  "marketplace.warning.installAnyway": "Install anyway",
  "marketplace.warning.cancel": "Cancel",
  "marketplace.contribute.prompt": "Missing a skill, agent, MCP server, or plugin?",
  "marketplace.contribute.cta": "Contribute on GitHub",
  "marketplace.migration.notice":
    "Modes have been replaced by agents. If you previously installed marketplace modes, please remove and reinstall them as agents to migrate to the new format.",
  "marketplace.intro.v2": "Install reusable agents, skills, and MCP tools for one project or every project.",
  "marketplace.contribute.prompt.v2": "Missing a skill, agent, or MCP server?",
  "marketplace.status.missing": "Missing files",
  "marketplace.status.modified": "Modified locally",
  "marketplace.status.incomplete": "Incomplete",
  "marketplace.status.recovering": "Recovering",
  "marketplace.card.repair": "Repair",
  "marketplace.card.reinstall": "Reinstall",
  "marketplace.card.modified": "Local changes are protected; remove it manually if you no longer want it.",
  "marketplace.installed.empty": "No marketplace items are installed.",
  "marketplace.install.config": "Configuration file",
  "marketplace.install.server": "Server configuration",
  "marketplace.install.secrets": "Secrets",
  "marketplace.install.secret.warning": "These values are stored as plaintext in the MCP configuration: {{secrets}}.",
  "marketplace.install.secret.project":
    "Do not commit this configuration if it contains secrets; use an environment variable instead.",
  "marketplace.install.agent.warning":
    "This agent adds instructions and permissions that apply whenever it runs. Review them before installing.",
  "marketplace.install.skill.warning": "Skills add instructions and resources Kilo loads when a task needs them.",
  "marketplace.install.warnings": "Installation warnings",
  "marketplace.remove.keepsSignIn": "Any existing sign-in for this server is kept.",

  // Plan follow-up question shown after plan_exit. The English strings here must match
  // the canonical `label`/`header`/`question` sent by the backend — those canonical labels
  // are still what the backend matches on (see packages/kilo-plugin/src/plan/plan-followup.ts).
  "plan.followup.header": "Implement",
  "plan.followup.question": "Ready to implement?",
  "plan.followup.answer.newSession": "Start new session",
  "plan.followup.answer.newSession.description": "Implement in a fresh session with a clean context",
  "plan.followup.answer.continue": "Continue here",
  "plan.followup.answer.continue.description": "Implement the plan in this session",
  "plan.followup.answer.keepRefining": "Keep refining",
  "plan.followup.answer.keepRefining.description": "Keep planning without implementing yet",

  // Slow-repo snapshot prompt. The English strings here are the canonical
  // labels sent by the backend and must stay in sync with
  // packages/opencode/src/kilocode/snapshot/track.ts.
  "snapshot.slowRepo.header": "Snapshot is slow",
  "snapshot.slowRepo.question":
    "It is taking a long time to initialize the snapshot system, likely due to the size of the repository.\n\nDo you want to disable Snapshots for this repository?",
  "snapshot.slowRepo.answer.continue": "Continue with snapshots",
  "snapshot.slowRepo.answer.continue.description":
    "Keep waiting for the snapshot to complete. Subsequent turns are fast once the initial snapshot is built.",
  "snapshot.slowRepo.answer.disable": "Disable for this project",
  "snapshot.slowRepo.answer.disable.description":
    "Turn off Kilo's snapshots for this project. You will lose undo/redo of Kilo file changes, but git still tracks everything.",

  // Edit-tool header: hover-revealed action opening the diff in a full tab.
  "ui.messagePart.openInDiffViewer": "Open in Diff Viewer",
  // Shell-tool section labels and actions.
  "ui.messagePart.openInEditor": "Open in Editor",

  // Message feedback (thumbs up/down per assistant response)
  "ui.message.feedback.helpful": "This was helpful",
  "ui.message.feedback.notHelpful": "This wasn't helpful",
  "ui.message.feedback.clearRating": "Clear rating",
  // Chart tool card
  "ui.tool.chart": "Chart",
  "ui.tool.chart.invalid": "Invalid chart config — must include type and data",
  "ui.tool.chart.failed": "Failed to render chart",
  // Browser tools: backend, observation, sensitive steps and origin grants.
  "browser.command.title": "Browser settings",
  "browser.command.starting": "Kilo is still starting. Try again in a moment.",
  "browser.command.description": "Show the browser backend, whether it can run, and the origin grants",
  "browser.command.backend": "Backend",
  "browser.command.observation": "Observation",
  "browser.command.sensitive": "Sensitive steps",
  "browser.command.grants": "Origin grants",
  "browser.backend.playwright": "Bundled browser (Playwright)",
  "browser.backend.extension": "Kilo browser extension",
  "browser.backend.off": "Off",
  "browser.backend.offHint": "Hide the browser tools from agents",
  "browser.observation.full": "Full snapshot",
  "browser.observation.diff": "Only what changed",
  "browser.observation.none": "Status only",
  "browser.sensitive.allowed": "run without asking",
  "browser.sensitive.asks": "ask a person",
  "browser.grants.title": "Browser origin grants",
  "browser.grants.none": "No origin rules yet",
  "browser.grants.all": "every origin allowed",
  "browser.grants.everyOriginAsk": "every origin → ask",
  "browser.grants.everyOriginDeny": "every origin → deny",
  "browser.grants.editHint": "Edit the rules in the Kilo Code settings, Web Tools tab, under Site permissions.",
  "browser.state.ready": "ready",
  "browser.state.unavailable": "unavailable",
  "browser.state.readyHint": "A Kilo-owned Chromium profile, started by the first browser call",
  "browser.state.extensionHint": "Connect the Kilo browser extension to drive your own browser",
  "browser.command.usage":
    "Use /browser for settings, /browser share to give this session your active tab, or /browser adopt to reuse the last ended tab group.",
  // Browser permission prompt: one class on one origin, or one sensitive step.
  "browser.permission.read.title": "Read pages on {{origin}}",
  "browser.permission.act.title": "Click and type on {{origin}}",
  "browser.permission.navigate.title": "Open pages on {{origin}}",
  "browser.permission.read.detail": "Approving lets this conversation read pages on {{origin}} until it ends.",
  "browser.permission.act.detail":
    "Approving lets this conversation click, type and run page scripts on {{origin}} until it ends.",
  "browser.permission.navigate.detail": "Approving lets this conversation open pages on {{origin}} until it ends.",
  "browser.permission.frame": "This origin is a frame inside the page, not the page itself.",
  "browser.permission.sensitive.title": "Sensitive browser step on {{origin}}",
  "browser.permission.sensitive.reason": "Reason: {{reason}}",
  "browser.permission.sensitive.once": "Only a person can approve this step. The approval covers this one step.",
  // `/browser share` and `/browser adopt`.
  "browser.share.title": "Share the active browser tab",
  "browser.share.description": "Move your browser's active tab into this session's tab group",
  "browser.share.done": "Your active tab is now in this session's tab group.",
  "browser.adopt.title": "Reuse the ended browser tab group",
  "browser.adopt.description": "Give this session the most recent ended Kilo tab group",
  "browser.adopt.done": "This session now uses the last ended tab group.",
  "browser.adopt.none": "There is no ended tab group to reuse.",
  "browser.adopt.kept": "This session already has its own tabs and keeps them.",
  "browser.adopt.unconfirmed":
    "Asked the browser to reuse the last ended tab group. Update the Kilo browser extension to see whether it did.",
  "browser.control.notExtension": "Sharing and reusing tabs need the Kilo browser extension. Choose it in /browser.",
  "browser.control.organizationOff": "Your organization turned off browser control in Kilo.",
  // Notices for a browser call the user has to act on.
  "browser.notice.unavailableTitle": "Browser not available",
  "browser.notice.outdatedTitle": "Browser extension out of date",
  "browser.notice.stopped": "You stopped the browser for this session. Run /browser adopt to give it its tabs back.",
  "browser.notice.extension":
    "The Kilo browser extension is connected in {{browser}}. Use your own browser for the browser tools instead of the bundled one?",
  "browser.notice.switch": "Use my browser",
  "settings.browser.status.extension.waiting": "Waiting for the browser extension",
  "settings.browser.origins.saved.title": "Allowed in chats",
  "settings.browser.origins.saved.description":
    "Sites you allowed from a chat with Allow always, for this workspace. They apply on top of the rules above.",
  "settings.browser.origins.saved.empty": "No site allowed from a chat yet.",
  "settings.browser.origins.saved.failed": "Saved permissions unavailable",
  "settings.browser.origins.saved.revoke": "Revoke",
  "ui.permission.reason": "Reason: {{reason}}",

  // Auto-approve toggle for the TUI (`/auto-approve`, Ctrl+Alt+A).
  "tui.autoApprove.title": "Toggle auto-approve",
  "tui.autoApprove.description": "Approve permission requests automatically for every client and remember this setting",
  "tui.autoApprove.enabled": "Auto-approve enabled. Permission requests are approved automatically.",
  "tui.autoApprove.disabled": "Auto-approve disabled.",
  "tui.autoApprove.projectDisabled": "Auto-approve is disabled by this project's config.",
  "tui.autoApprove.saveFailed": "Could not save the auto-approve setting.",

  // Model picker details
  "model.preview.priceDisclaimer": "Actual charges may differ depending on the chosen provider.",
  "model.preview.byokBilling": "Usually billed to your provider account.",

  // Session transcript export
  "session.export.success": "Session transcript exported as Markdown.",
  "session.export.error": "Failed to export session transcript",

  // Session recap
  "session.recap.label": "Recap",
  "session.recap.generating": "Summarizing where you left off…",
  "session.recap.dismiss": "Dismiss",

  // Side question (/btw)
  "session.btw.description": "Ask a side question without adding it to the conversation",
  "session.btw.generating": "Thinking…",
  "session.btw.empty": "No answer was returned.",
  "session.btw.copy": "Copy answer",
  "session.btw.dismiss": "Dismiss",

  // The move to Kilo v2: shared by `kilo migrate` and the welcome screens.
  "migration.warning.clients":
    "Don't start Kilo v1 or any other Kilo app (VS Code, Kilo Desktop, JetBrains, another terminal) until the move is done.",
  "migration.warning.update":
    "Update your other Kilo apps: once the move starts, Kilo v1 apps stop working on this machine.",
  "migration.warning.leftInBackup": "Sessions you leave behind will live only in the backup.",
  "migration.warning.leftLost": "Without a backup, the sessions you leave behind may not be recoverable.",
  "migration.warning.worktrees":
    "Agent Manager worktrees that lose the conversation of a session you leave behind: {{count}}. Their files stay.",
  "migration.warning.noBackup": "Without a backup, you can't go back to Kilo v1.",
  "migration.restore.backup": "To go back to Kilo v1, follow the steps in {{readme}} or at {{url}}.",
  "migration.restore.web": "To go back to Kilo v1, follow the steps at {{url}}.",
  "migration.step.backing_up": "Backing up",
  "migration.step.restarting": "Restarting the Kilo server",
  "migration.step.converting": "Converting sessions",
  "migration.step.cleaning": "Cleaning up",
  "migration.failed": 'The move to Kilo v2 stopped at the step "{{step}}": {{message}}',
  "migration.notResumable": "This failure can't be resumed.",
  "migration.done": "This machine has moved to Kilo v2.",
  "migration.report.sessions": "Sessions moved: {{moved}} · left behind: {{left}} · skipped: {{skipped}}",
  "migration.report.skipped": "Skipped {{session}}: {{reason}}",
  "migration.report.backup": "Backup: {{path}} ({{size}})",
  "migration.report.noBackup": "No backup was made.",
  "migration.items.converted": "Converted: {{items}}",
  "migration.items.carried": "Carried over as they are: {{items}}",
  "migration.items.dropped": "Not brought over, left where they are: {{items}}",
  "migration.items.excluded": "Left out: {{items}}",
  "migration.items.failed": "Failed: {{items}}",
  "migration.report.worktrees": "Agent Manager worktrees whose sessions weren't moved (their files stay):",
  "migration.report.worktree": "{{name}} ({{path}}), sessions not moved: {{count}}",
  "migration.kept.v2ValueKept": "Kept in Kilo v1, because Kilo v2 already had a different value: {{items}}",
  "migration.elsewhere": "The move to Kilo v2 is running in another Kilo build. Open Kilo from that build to finish it.",
  "migration.backup.damaged": "The backup in {{path}} is damaged: some of its files are missing or don't match backup.json.",
  "migration.backup.files": "Missing or damaged: {{files}}",
  "migration.backup.outdated": "Your Kilo v1 data changed after the backup of {{date}}.",
  "migration.backup.updated": "Conversations updated since then: {{count}}",
  "migration.backup.outdatedWhy": "This often happens with no real change, for example after you open or quit Kilo v1.",
  "migration.backup.wrong": "The backup in {{path}} is of another session store ({{found}}, not {{expected}}). The move stopped so it doesn't move the wrong data.",
  "migration.backup.choice.new": "Make a new backup (recommended). The old folder is set aside, not deleted.",
  "migration.backup.choice.retry": "I'll fix it, then retry",
  "migration.backup.choice.none": "Continue without a backup. You can't go back to Kilo v1, and Kilo removes no Kilo v1 files after the move.",
  "migration.backup.choice.keep": "Keep the old backup. All your current conversations still move; only a restore would bring back the older state.",
  "migration.report.backupDeclined": "You chose to continue without a backup after it was found damaged.",
  "migration.report.backupOutdated": "You chose to keep a backup made before your last changes.",
  "migration.report.backupAside": "The previous backup was set aside in {{path}}.",

  // `kilo migrate`
  "cli.migrate.description":
    "Move this machine's Kilo v1 data to Kilo v2 through the Kilo server, with the same choices as the welcome screens",
  "cli.migrate.flag.sessions":
    "Sessions to bring over: all, none, or the sessions used in a recent period, such as 14d, 2w, 36h or since a date such as 2026-10-27",
  "cli.migrate.flag.backup": "Back up the Kilo v1 data first; --no-backup makes no backup",
  "cli.migrate.flag.yes": "Confirm without asking; needs --sessions and --backup or --no-backup",
  "cli.migrate.noData": "This machine has no Kilo v1 data to move.",
  "cli.migrate.found.title": "Kilo v1 data on this machine",
  "cli.migrate.found.sessions": "Sessions: {{count}}, from {{oldest}} to {{newest}} ({{size}})",
  "cli.migrate.found.noSessions": "Sessions: none",
  "cli.migrate.found.carry": "Settings and skills carry over as they are.",
  "cli.migrate.found.convert": "To convert: {{items}}",
  "cli.migrate.ask.sessions": "Which sessions should Kilo v2 bring over?",
  "cli.migrate.ask.sessions.all": "All sessions ({{count}})",
  "cli.migrate.ask.sessions.twoWeeks": "Sessions used in the last 2 weeks ({{count}})",
  "cli.migrate.ask.sessions.month": "Sessions used in the last 30 days ({{count}})",
  "cli.migrate.ask.sessions.period": "Another period…",
  "cli.migrate.ask.sessions.none": "No sessions",
  "cli.migrate.ask.period": "Period: a duration such as 14d, 2w or 36h, or a date such as 2026-10-27",
  "cli.migrate.ask.backup": "Back up your Kilo v1 data first? It needs {{size}}, and {{free}} is free.",
  "cli.migrate.ask.ready": "Ready to move this machine to Kilo v2?",
  "cli.migrate.ask.resume": "Resume the move?",
  "cli.migrate.notReady": "Nothing changed. Run {{command}} when you're ready.",
  "cli.migrate.needsTerminal":
    "{{command}} needs a terminal to ask its questions. Without one, pass --yes with --sessions and --backup or --no-backup.",
  "cli.migrate.needsSessions": "--yes needs --sessions: all, none, or a period such as 14d.",
  "cli.migrate.needsBackup": "--yes needs --backup or --no-backup.",
  "cli.migrate.invalidPeriod":
    'Invalid --sessions value "{{value}}": use all, none, a duration such as 14d, 2w or 36h, or a past date such as 2026-10-27.',
  "cli.migrate.started": "The move to Kilo v2 has started.",
  "cli.migrate.running": "The move to Kilo v2 is already running. Following it here.",
  "cli.migrate.resuming": "Resuming the move to Kilo v2.",
  "cli.migrate.progress.bytes": "{{step}}: {{percent}}% ({{done}} of {{total}})",
  "cli.migrate.progress.sessions": "{{step}}: {{done}} / {{total}}",
  "cli.migrate.progress.step": "{{step}}…",
  "cli.migrate.resume.hint": "Run {{command}} to resume it, or {{yes}} to resume without asking.",
  "cli.migrate.ask.backupChoice": "What should the move do?",
  "cli.migrate.backupChoice.hint": "Run {{command}} in a terminal to choose.",
  "cli.migrate.error.invalidChoice": "The Kilo server refused the choices: {{message}}",
  "cli.migrate.error.space":
    "Not enough free disk space for the backup: it needs {{required}}, and {{available}} is free.",
  "cli.migrate.error.running":
    "Quit these programs, which have the Kilo v1 session store open, then run {{command}} again:",
  "cli.migrate.error.unavailable":
    "The Kilo server doesn't answer the move to Kilo v2. Check that it runs this version of Kilo, then try again.",
  "cli.migrate.error.lost":
    "Lost the connection to the Kilo server. The move carries on whenever a Kilo server runs; run {{command}} to see where it stands.",
  "cli.migrate.error.failed": "The Kilo server couldn't do it: {{message}}",
  // The TUI's move to Kilo v2 (the welcome, progress and report screens).
  "tui.migration.title": "Welcome to Kilo v2",
  "tui.migration.intro":
    "Kilo v2 found Kilo v1 data on this machine. Kilo moves it once, after you confirm, and serves only the move until it is done.",
  "tui.migration.checking": "Checking where the move stands…",
  "tui.migration.waiting": "Another Kilo window is setting up the move. This window follows it.",
  "tui.migration.away": "Waiting for the Kilo server…",
  "tui.migration.backup.yes": "Make a backup first",
  "tui.migration.backup.no": "Don't make a backup",
  "tui.migration.start": "Start the move",
  "tui.migration.notReady": "Not ready, quit Kilo",
  "tui.migration.running": "Moving this machine to Kilo v2",
  "tui.migration.quitHint": "If you quit, the move carries on the next time a Kilo server runs.",
  "tui.migration.resume": "Resume the move",
  "tui.migration.quit": "Quit Kilo",
  "tui.migration.continue": "Continue to Kilo",
  "tui.migration.error.running": "Quit these programs, which have the Kilo v1 session store open, then try again:",
  "tui.migration.error.lost": "Couldn't reach the Kilo server. Try again.",
  "tui.migration.hint": "↑↓ choose · enter confirm · esc back · ctrl+c quit",
  "tui.migration.hint.continue": "enter continue · ctrl+c quit",
  // VS Code while the move to Kilo v2 is pending: the sidebar welcome card, and the editor panels pointing to it.
  "vscode.migration.panel": "Finish the move to Kilo v2 in the Kilo sidebar.",
  "vscode.migration.back": "Back",
  "vscode.migration.notReady": "Not ready",
  "vscode.migration.notReady.note": "Nothing changed. Start the move here when you're ready.",
}
