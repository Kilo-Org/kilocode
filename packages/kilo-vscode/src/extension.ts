import { randomUUID } from "node:crypto"
import {
  ColorThemeKind,
  commands,
  env,
  ExtensionMode,
  extensions,
  l10n,
  languages,
  ProgressLocation,
  version,
  window,
  workspace,
  type ExtensionContext,
} from "vscode"
import { createAgentManagerConnection } from "./agent-manager/connection"
import { isRestrictedRoot } from "./agent-manager/home-workspace"
import { canonicalizePath, samePath } from "./agent-manager/project/paths"
import { DocumentViewerProvider } from "./DocumentViewerProvider"
import { AgentManagerProvider } from "./agent-manager/AgentManagerProvider"
import { createPanel, PANEL_TYPE } from "./agent-manager/panel"
import { clearLegacyTerminalDestination, ensureCommandsSkipShell } from "./agent-manager/terminal-host"
import { VscodeHost } from "./agent-manager/vscode-host"
import { BrowserTabProvider } from "./browser-tab/BrowserTabProvider"
import { editorTabOwns, setEditorTabs, sidebarSession } from "./browser-tab/sidebar-session"
import { chat } from "./chat"
import { DiffViewerProvider } from "./diff/DiffViewerProvider"
import { DiffSourceCatalog } from "./diff/sources/catalog"
import { commitMessageCommand, commitMessageLanguage, connect, type GitExports } from "./commit-message"
import { createCostAlerts } from "./cost-alert"
import { local } from "./local"
import { command, indexingEnvironment, manager, resolveServerCwd, serverPlans, settingsEnvironment } from "./server"
import { cleanHome } from "./util/env-paths"
import { usePlanDir } from "./documents/document-reader"
import { readKiloSettings } from "./settings-host"
import { resolveDataDir, resolveKiloProfile, resolveStateDir } from "./settings-paths"
import { BrowserBroker } from "./services/browser-automation"
import { browserSettingsService } from "./browser-settings"
import { cancelChromiumInstall } from "./browser-settings/install-chromium"
import { BrowserNotice } from "./browser-settings/notice"
import { t } from "./services/i18n"
import {
  integratedBrowserEnabled,
  integratedBrowserFallback,
  integratedBrowserUseSystemChrome,
  migrateIntegratedBrowserUseSystemChrome,
} from "./services/browser-automation/chrome-setting"
import { createSpeechAuthWatcher } from "./speech-to-text/host"
import { callSpeechRpc } from "./speech-to-text/rpc"
import {
  createChatTarget,
  KiloCodeActionProvider,
  registerCodeActions,
  registerTerminalActions,
} from "./services/code-actions"
import { NotebookBroker, notebookToolsEnabled } from "./services/notebook"
import { marketplace } from "./marketplace-panel"
import { profile } from "./profile-panel"
import { subagentPanels, type SubagentPanelTarget } from "./subagent-panel"
import { settings } from "./settings-panel"
import { createShutdown } from "./shutdown"
import type { BrowserReference } from "./shared/browser-feedback"
import { indexingHost, type IndexingHost } from "./indexing/host"
import { importV1, summarize, v1Store } from "./import-v1"
import { DiffVirtualProvider } from "./DiffVirtualProvider"
import { gitChanges } from "./git-changes"
import { disposeGitChangesTarget } from "./kilo-provider/git-changes-target"
import { tabShortcutTarget } from "./tab-shortcuts"
import {
  disposeWorkspaceOrganization,
  savedWorkspaceOrganization,
  watchWorkspaceOrganization,
  workspaceOrganizationEnv,
} from "./workspace-organization"

let shutdownExtension: (() => Promise<void>) | undefined

/** globalState key of the temporary Kilo v1 import offer: "imported" or "declined" once answered. */
const V1_IMPORT = "kilo-code.v2.importV1"

/** @knipExternal VS Code calls this through the extension's manifest main. */
export function activate(context: ExtensionContext) {
  const windowID = randomUUID()
  const output = window.createOutputChannel("Kilo Code (v2)")
  const storage = context.globalStorageUri.fsPath
  const workspaceFolder = workspace.workspaceFolders?.[0]?.uri.fsPath
  const directory = workspaceFolder ?? cleanHome()
  const serverCwd = resolveServerCwd(workspace.workspaceFolders, storage)
  if (workspaceFolder && isRestrictedRoot(workspaceFolder)) {
    void window.showWarningMessage(
      l10n.t(
        "Automatic indexing is disabled in home and filesystem root directories. Open a project folder to enable indexing. File tools remain available.",
      ),
    )
  }
  const alerts = createCostAlerts({
    notify: async (alert) => {
      // This package ships no l10n bundles, so these strings remain English in every VS Code locale.
      const money = (value: number) =>
        value > 0 && value < 0.00000001 ? `$${value}` : `$${value.toFixed(value < 0.0001 ? 8 : value < 1 ? 4 : 2)}`
      const title = alert.title?.trim() || l10n.t("Session {0}", alert.sessionID.slice(-6))
      const keepGoing = l10n.t("Continue")
      const stop = l10n.t("Stop")
      const openSettings = l10n.t("Open Settings")
      const choice = await window.showWarningMessage(
        l10n.t(
          "{0}: session cost {1} has reached your {2} alert threshold. Keep going?",
          title,
          money(alert.cost),
          money(alert.limit),
        ),
        keepGoing,
        stop,
        openSettings,
      )
      if (choice === keepGoing) return "continue"
      if (choice === stop) return "stop"
      if (choice === openSettings)
        void commands.executeCommand("kilo-code.v2.settings", {
          tab: "autoApprove",
          titleKey: "settings.autoApprove.maxCost.title",
        })
      return undefined
    },
    onError: (error) => output.appendLine(`Cost alert: ${String(error)}`),
    onStopError: (sessionID, error) => {
      output.appendLine(`Cost alert: ${String(error)}`)
      const show = l10n.t("Show Output")
      void window
        .showErrorMessage(l10n.t("Could not stop session {0}. It may still be running.", sessionID.slice(-6)), show)
        .then((choice) => {
          if (choice === show) output.show()
        })
    },
  })
  alerts.setLimit(readKiloSettings().maxCost)
  let agentManagerRef: AgentManagerProvider | undefined
  // The notebook tools ask this host to change the live editor state. The broker serves them over loopback with a
  // per-run token, so the server enables the tools only while this host passes the endpoint.
  const notebooks = new NotebookBroker({
    directories: () => [
      ...(workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath),
      ...(agentManagerRef
        ? [...agentManagerRef.contexts.values()].flatMap((project) => [
            project.root,
            ...(project
              .peekState()
              ?.getWorktrees()
              .map((worktree) => worktree.path) ?? []),
          ])
        : []),
    ],
    log: (text) => output.appendLine(`Notebook: ${text}`),
  })

  void migrateIntegratedBrowserUseSystemChrome().catch((error: unknown) =>
    output.appendLine(`Integrated Browser Chrome preference migration failed: ${String(error)}`),
  )

  // The Integrated Browser runs one Chromium for every surface. The broker serves the browser_open tool over
  // loopback with a per-run token, and streams frames and input for the sidebar tab and the Agent Manager panel.
  const broker = new BrowserBroker({
    log: (...args) => output.appendLine(`Browser: ${args.map((item) => String(item)).join(" ")}`),
    enabled: integratedBrowserEnabled,
    trusted: () => workspace.isTrusted,
    useSystemChrome: integratedBrowserUseSystemChrome,
    fallback: () => process.platform === "linux" && integratedBrowserFallback(),
    theme: browserTheme,
    writeClipboard: (text) => env.clipboard.writeText(text),
  })
  context.subscriptions.push(
    window.onDidChangeActiveColorTheme(() => broker.retheme()),
    { dispose: () => broker.dispose() },
  )

  // Read at each start, so a settings change applies to the next server. Each broker endpoint is set only while the
  // feature is enabled, so a session sees each tool exactly when the feature is on.
  const serverSettings = async () => {
    const values = readKiloSettings()
    const [browser, notebook] = await Promise.all([
      integratedBrowserEnabled() && workspace.isTrusted
        ? broker.env().catch((error: unknown) => {
            output.appendLine(`Integrated Browser broker failed: ${String(error)}`)
            return {}
          })
        : Promise.resolve({}),
      notebookToolsEnabled()
        ? notebooks.env().catch((error: unknown) => {
            output.appendLine(`Notebook broker failed: ${String(error)}`)
            return {}
          })
        : Promise.resolve({}),
    ])
    return {
      ...settingsEnvironment({
        claudeCodeCompat: values.claudeCodeCompat === true,
        swarmWorktrees: values["experimental.swarmWorktrees"] === true,
        extraCaCerts: typeof values.extraCaCerts === "string" ? values.extraCaCerts : "",
        editor: `${env.appName} ${version}`,
      }),
      ...browser,
      ...notebook,
      ...indexingEnvironment(workspace.workspaceFolders?.length),
      // This window's organization: workspace choice plus an opaque window ID so server restarts keep this window's scope.
      ...workspaceOrganizationEnv(savedWorkspaceOrganization(context.workspaceState)?.id, windowID, Boolean(env.remoteName)),
    }
  }
  const shutdown = createShutdown({ log: (text) => output.appendLine(text) })
  const serverCommand = () => command({ extension: context.extensionPath, storage, env: process.env })
  // Plan mode writes plans outside a version-controlled project to the server's data directory, so plan links resolve there too.
  usePlanDir(serverPlans(serverCommand(), process.env))
  let indexing: IndexingHost | undefined
  const server = manager({
    command: serverCommand,
    cwd: serverCwd,
    env: process.env,
    settings: serverSettings,
    log: (text) => output.append(text),
    onStart: (started) => {
      shutdown.started(started)
      connection.started(started)
      alerts.start(started)
      // Boot the workspace Location's plugins immediately in trusted workspaces so catalogs and Kilo RPCs warm up before webviews ask.
      if (workspace.isTrusted) {
        void local(new URL(`/api/plugin?location%5Bdirectory%5D=${encodeURIComponent(directory)}`, started.url), {
          headers: { authorization: started.authorization },
        })
          .then((response) => response.body?.cancel().catch(() => undefined))
          .catch(() => undefined)
      }
      // Consent lives in globalState; a fresh server starts without it, so re-send it for the workspace project.
      void indexing?.sync()
    },
    onStop: () => {
      shutdown.stopped()
      connection.stopped()
      alerts.stop()
    },
    onUnresponsive: () => {
      const text = "The Kilo local server stopped responding. Restarting it now."
      output.appendLine(text)
      void window.showWarningMessage(text, "Show Output").then((choice) => {
        if (choice) output.show()
      })
    },
    onError: (error) => {
      output.appendLine(error.message)
      void window.showErrorMessage(error.message.split("\n")[0], "Show Output").then((choice) => {
        if (choice) output.show()
      })
    },
  })
  // Start booting the backend server immediately in trusted workspaces so it overlaps with extension setup and webview loading.
  if (workspace.isTrusted) void server.get().catch(() => undefined)
  const diffs = new DiffVirtualProvider(context.extensionUri)
  // The browser tools' settings: the `browser` config keys and the origin allowlist, plus the one-time move of the old
  // `kilo-code.v2.browserAutomation.*` settings into them.
  const browserSettings = browserSettingsService({
    server,
    directory: () => workspace.workspaceFolders?.[0]?.uri.fsPath ?? directory,
    data: resolveDataDir(process.env, resolveKiloProfile(context)),
    state: resolveStateDir(process.env, resolveKiloProfile(context)),
    command: serverCommand,
    store: context.globalState,
    env: process.env,
    log: (...args) => output.appendLine(`Browser settings: ${args.map((item) => String(item)).join(" ")}`),
  })
  void browserSettings
    .migrate()
    .then((result) => {
      if (result.error) void window.showErrorMessage(`Browser settings migration failed: ${result.error}`)
    })
    .catch(
      (error: unknown) =>
        void window.showErrorMessage(
          `Browser settings migration failed: ${error instanceof Error ? error.message : String(error)}`,
        ),
    )
  // SPEC D2: once, when a browser extension connects while the backend is Playwright, offer the switch.
  context.subscriptions.push(
    BrowserNotice.watch({
      service: browserSettings,
      store: context.globalState,
      log: (...args) => output.appendLine(`Browser settings: ${args.map((item) => String(item)).join(" ")}`),
      show: async (browser) => {
        const use = t("browser.notice.switch")
        return (await window.showInformationMessage(t("browser.notice.extension", { browser }), use)) === use
      },
    }),
  )
  const indexingService = indexingHost({
    context,
    server,
    directory: () => workspace.workspaceFolders?.[0]?.uri.fsPath,
    log: (message, error) => {
      output.appendLine(`Indexing: ${message}: ${String(error)}`)
      console.error(`Kilo indexing: ${message}`, error)
    },
  })
  indexing = indexingService
  context.subscriptions.push(indexingService)
  const connection = createAgentManagerConnection({ server })
  const speechAuth = createSpeechAuthWatcher(connection)
  context.subscriptions.push({ dispose: speechAuth.dispose })
  // The organization badge follows the server's reported account, not the saved choice alone.
  const organizationBadge = watchWorkspaceOrganization({
    state: context.workspaceState,
    connection,
    status: async () =>
      callSpeechRpc({ server: await server.get(), directory, method: "authStatus", body: {} }),
    log: (message) => output.appendLine(message),
    onLegacyAccount: () => {
      const open = l10n.t("Open Kilo Profile")
      const message = l10n.t("Your previous Kilo sign-in is no longer used. Sign in again to continue.")
      void Promise.resolve(window.showInformationMessage(message, open))
        .then((choice) => (choice === open ? commands.executeCommand("kilo-code.v2.profile") : undefined))
        .catch((error: unknown) => output.appendLine(`Legacy sign-in notice: ${String(error)}`))
    },
  })
  context.subscriptions.push({ dispose: organizationBadge.dispose }, { dispose: disposeWorkspaceOrganization })
  context.subscriptions.push({ dispose: disposeGitChangesTarget })
  // The Changes editor tab diffs the workspace, the staged and unstaged tree, a session, or one turn. Its catalog
  // reads server session diffs through the same connection as the Agent Manager.
  const diffCatalog = new DiffSourceCatalog(connection)
  // The view is created just below; comments arrive only after the user opens the panel and sends them.
  const changes = new DiffViewerProvider({
    context,
    server,
    directory,
    catalog: diffCatalog,
    onComments: (comments, autoSend) => void view.post({ type: "appendReviewComments", comments, autoSend }),
  })
  let browserTab: BrowserTabProvider | undefined
  // The Documents panel is an editor tab created after this view, so the view receives it through a lazy getter.
  const documentsRef: { current?: DocumentViewerProvider } = {}
  const view = chat({
    context,
    server,
    directory,
    trackCostSession: alerts.track,
    diff: diffs,
    changes,
    gitStats: (onStats) =>
      workspaceFolder && !isRestrictedRoot(directory)
        ? gitChanges({ directory, onStats })
        : { read: () => Promise.resolve(undefined), setVisible: () => {}, dispose: () => {} },
    worktree: {
      continue: (sessionId, progress) => agentManagerRef?.continueFromSidebar(sessionId, progress) ?? Promise.resolve(),
      create: (baseBranch, branchName, requestId) =>
        agentManagerRef?.createFromSidebar(baseBranch, branchName, requestId) ?? Promise.resolve(),
      advanced: () => agentManagerRef?.openAdvancedWorktree() ?? Promise.resolve(),
      branch: () => agentManagerRef?.workspaceBranch() ?? Promise.resolve(undefined),
    },
    openBrowser: (sessionId, url) => browserTab?.openUrl(sessionId, url) ?? false,
    documents: () => documentsRef.current,
    onSpeechAuthChange: speechAuth.subscribe,
  })
  const documents = new DocumentViewerProvider({
    extension: context,
    directory,
    onComments: (comments, autoSend) => void view.post({ type: "appendReviewComments", comments, autoSend }),
  })
  documentsRef.current = documents
  // The Agent Manager binds first and skips the session the sidebar is showing and sessions with an open editor tab,
  // so a sidebar session opens the editor tab even when the panel has the same directory open.
  const agentHost = new VscodeHost(context, { server, directory })
  const agentPanel = createPanel({
    context,
    server,
    directory,
    trackCostSession: alerts.track,
    saveImageDirectory: (sessionID) => agentManagerRef?.imageDirectory(sessionID),
    onSpeechAuthChange: speechAuth.subscribe,
  })
  const agentManager = new AgentManagerProvider(agentHost, connection, agentPanel, undefined, broker)
  agentManager.setSwarmWorktrees(readKiloSettings()["experimental.swarmWorktrees"] === true)
  agentManagerRef = agentManager
  agentManager.onBrowserDebug = (...args) =>
    output.appendLine(`Browser AM: ${args.map((item) => String(item)).join(" ")}`)
  // Temporary import of Kilo v1 data for internal users. A machine with a v1 store is offered it at startup until the
  // user imports or chooses "Don't Ask Again"; closing the notification only postpones it to the next start.
  const importFromV1 = async (days: number) => {
    const found = serverCommand()
    if (!found) return void window.showErrorMessage(l10n.t("No Kilo v2 server found."))
    const result = await window.withProgress(
      { location: ProgressLocation.Notification, title: l10n.t("Importing from Kilo v1…"), cancellable: true },
      async (_progress, token) => {
        const abort = new AbortController()
        token.onCancellationRequested(() => abort.abort())
        const run = await importV1({
          command: found,
          cwd: serverCwd,
          env: process.env,
          days,
          log: (text) => output.append(text),
          signal: abort.signal,
        })
        if (!run.ok || abort.signal.aborted) return { ...run, ok: false, cancelled: abort.signal.aborted, sessions: 0 }
        // The CLI imported every v1 session updated in the window, which includes every session created in it.
        const sessions = await agentManager
          .importLegacySessions(Date.now() - days * 86_400_000)
          .catch((error: unknown) => {
            output.appendLine(`Agent Manager v1 import failed: ${String(error)}`)
            return 0
          })
        return { ...run, cancelled: false, sessions }
      },
    )
    if (result.cancelled) return
    if (!result.ok) {
      const show = l10n.t("Show Output")
      const message = result.output.split("\n").at(-1) || l10n.t("The Kilo v1 import failed.")
      if ((await window.showErrorMessage(message, show)) === show) output.show()
      return
    }
    await context.globalState.update(V1_IMPORT, "imported")
    const summary = summarize(result.output)
    void window.showInformationMessage(
      [
        l10n.t("Imported {0} Kilo v1 sessions and {1} Agent Manager sessions.", summary.sessions, result.sessions),
        ...(summary.config.length > 0 ? [l10n.t("Copied {0}.", summary.config.join(", "))] : []),
      ].join(" "),
    )
  }
  const pickV1Timespan = async () =>
    (
      await window.showQuickPick(
        [
          { label: l10n.t("Last 2 weeks"), days: 14 },
          { label: l10n.t("Last week"), days: 7 },
          { label: l10n.t("Last 4 weeks"), days: 28 },
          { label: l10n.t("Last 3 months"), days: 90 },
        ],
        { placeHolder: l10n.t("How far back should Kilo import your v1 sessions?") },
      )
    )?.days
  const offerV1Import = async () => {
    if (context.globalState.get(V1_IMPORT) || !v1Store(process.env) || !serverCommand()) return
    const recent = l10n.t("Import Last 2 Weeks")
    const other = l10n.t("Other Timespan…")
    const never = l10n.t("Don't Ask Again")
    const choice = await window.showInformationMessage(
      l10n.t("Bring your Kilo v1 sessions, Agent Manager sessions, skills and config into Kilo v2?"),
      recent,
      other,
      never,
    )
    if (choice === never) return void context.globalState.update(V1_IMPORT, "declined")
    const days = choice === recent ? 14 : choice === other ? await pickV1Timespan() : undefined
    if (days) await importFromV1(days)
  }
  void offerV1Import()
  browserTab = new BrowserTabProvider(
    context.extensionUri,
    { browser: broker, version: (context.extension.packageJSON as { version?: string }).version },
    {
      enabled: () => integratedBrowserEnabled() && workspace.isTrusted,
      trusted: () => workspace.isTrusted,
      // The tab serves the session the sidebar shows, and keeps serving a session whose tab is still open.
      resolve: (route) =>
        editorTabOwns(route.sessionId) && samePath(canonicalizePath(route.directory), canonicalizePath(directory))
          ? { sessionId: route.sessionId, directory: route.directory }
          : undefined,
      directory: () => directory,
      approve: async (_route, origin) => {
        if (!workspace.isTrusted) return false
        const allow = l10n.t("Allow")
        const answer = await window.showWarningMessage(
          l10n.t("Allow the Integrated Browser to navigate to {origin}?", { origin }),
          { modal: true },
          allow,
        )
        return answer === allow
      },
      reference: (_sessionId, value: BrowserReference) =>
        void view.post({ type: "browserReference", reference: value }),
      log: (...args) => output.appendLine(`Browser tab: ${args.map((item) => String(item)).join(" ")}`),
    },
  )
  setEditorTabs((sessionId) => browserTab?.has(sessionId) === true)
  context.subscriptions.push({ dispose: () => browserTab?.dispose() })
  // The Settings panel edits Agent Manager project settings through the provider's shared handler, so it is created
  // after the provider and receives a lazy getter.
  const panel = settings({
    context,
    server,
    directory,
    browserSettings,
    onReset: view.syncState,
    agentManager: () => agentManager.settings,
    onSpeechAuthChange: speechAuth.subscribe,
  })
  const profilePanel = profile({ context, server, directory })
  const subagents = subagentPanels({
    context,
    server,
    diff: diffs,
    documents: () => documentsRef.current,
    showParent: async (sessionID) => {
      await commands.executeCommand("kilo-code.v2.chat.focus")
      await view.post({ type: "openSession", sessionID })
    },
  })
  const marketplacePanel = marketplace({ context, server, directory })
  const chatTarget = createChatTarget({ view, agentManager })
  registerCodeActions(context, chatTarget)
  registerTerminalActions(context, chatTarget)
  context.subscriptions.push(
    languages.registerCodeActionsProvider(
      { scheme: "file" },
      new KiloCodeActionProvider(),
      KiloCodeActionProvider.metadata,
    ),
  )
  const agentAction = (action: string) => agentManager.postMessage({ type: "action", action })
  ensureCommandsSkipShell()
  void clearLegacyTerminalDestination().catch((error: unknown) =>
    output.appendLine(`Terminal destination cleanup failed: ${String(error)}`),
  )
  // The cycle keybindings act on the focused composer: the sidebar when it has focus, else the Agent Manager panel.
  // The sidebar focus is the precise signal, as for the shared tab shortcuts: the panel stays the selected editor tab
  // while the user moves focus to the sidebar. The panel receives an action, so an open dialog handles it before the
  // session behind the dialog.
  const cycle = async (name: "cycleAgentMode" | "cyclePreviousAgentMode") => {
    const target = tabShortcutTarget(view.focused(), agentManager.isActive())
    if (target === "sidebar") return view.post({ type: "command", name })
    if (target === "agentManager") return agentManager.postMessage({ type: "action", action: name })
    await commands.executeCommand("kilo-code.v2.chat.focus")
    await view.post({ type: "command", name })
  }
  const agentCommands = [
    ["previousSession", "sessionPrevious"],
    ["nextSession", "sessionNext"],
    ["expandWorkers", "expandWorkers"],
    ["collapseWorkers", "collapseWorkers"],
    ["previousTerminal", "terminalPrevious"],
    ["nextTerminal", "terminalNext"],
    ["search", "search"],
    ["showTerminal", "showTerminal"],
    ["runScript", "runScript"],
    ["toggleDiff", "toggleDiff"],
    ["showShortcuts", "showShortcuts"],
    ["newTab", "newTab"],
    ["newTerminalTab", "newTerminalTab"],
    ["newSideTerminal", "newSideTerminal"],
    ["closeTab", "closeTab"],
    ["newWorktree", "newWorktree"],
    ["quickWorktree", "quickWorktree"],
    ["openWorktree", "openWorktree"],
    ["updateFromBase", "updateFromBase"],
    ["openPR", "openPR"],
    ["closeWorktree", "closeWorktree"],
  ] as const

  context.subscriptions.push(
    output,
    { dispose: () => void notebooks.dispose() },
    { dispose: () => diffs.dispose() },
    diffCatalog,
    changes,
    commands.registerCommand("kilo-code.v2.showChanges", (arg?: Parameters<DiffViewerProvider["openFromCommand"]>[0]) =>
      changes.openFromCommand(arg),
    ),
    window.registerWebviewPanelSerializer(DiffViewerProvider.viewType, {
      deserializeWebviewPanel: async (panel, state) => changes.deserializePanel(panel, state),
    }),
    window.registerWebviewViewProvider("kilo-code.v2.chat", view.provider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    commands.registerCommand("kilo-code.v2.newSession", async () => {
      await commands.executeCommand("kilo-code.v2.chat.focus")
      await view.post({ type: "command", name: "newSession" })
    }),
    commands.registerCommand("kilo-code.v2.history", async () => {
      await commands.executeCommand("kilo-code.v2.chat.focus")
      await view.post({ type: "command", name: "history" })
    }),
    commands.registerCommand("kilo-code.v2.profile", (opts?: { login?: boolean }) => profilePanel.open(opts)),
    commands.registerCommand("kilo-code.v2.marketplace", () => marketplacePanel.open()),
    commands.registerCommand("kilo-code.v2.openSubagent", (target?: SubagentPanelTarget) => {
      if (target?.sessionID) subagents.open(target)
    }),
    // One shortcut pair serves the sidebar and the Agent Manager. The sidebar focus state is more precise than
    // `isActive`, which stays true while the panel is the selected editor tab but the sidebar has focus.
    commands.registerCommand("kilo-code.v2.agentManager.previousTab", () => {
      const target = tabShortcutTarget(view.focused(), agentManager.isActive())
      if (target === "sidebar") return void view.post({ type: "command", name: "tabPrevious" })
      if (target === "agentManager") return agentAction("tabPrevious")
    }),
    commands.registerCommand("kilo-code.v2.agentManager.nextTab", () => {
      const target = tabShortcutTarget(view.focused(), agentManager.isActive())
      if (target === "sidebar") return void view.post({ type: "command", name: "tabNext" })
      if (target === "agentManager") return agentAction("tabNext")
    }),
    // The switcher only exists in the sidebar, so the command always opens it there.
    commands.registerCommand("kilo-code.v2.showOpenTabs", async () => {
      await commands.executeCommand("kilo-code.v2.chat.focus")
      await view.post({ type: "command", name: "showOpenTabs" })
    }),
    commands.registerCommand("kilo-code.v2.settings", (...args: unknown[]) => panel.open(args)),
    commands.registerCommand("kilo-code.v2.settingsSearch", () => panel.open([{ search: true }])),
    panel,
    profilePanel,
    marketplacePanel,
    subagents,
    // The host sends the action and the webview decides the next agent, as in main: the agent list and
    // the selection live in the webview, and only the server owns the committed value.
    commands.registerCommand("kilo-code.v2.cycleAgentMode", () => cycle("cycleAgentMode")),
    commands.registerCommand("kilo-code.v2.cyclePreviousAgentMode", () => cycle("cyclePreviousAgentMode")),
    commands.registerCommand("kilo-code.v2.toggleAutoApprove", view.toggleAutoApprove),
    commands.registerCommand(
      "kilo-code.v2.generateCommitMessage",
      commitMessageCommand({
        git: () => extensions.getExtension<GitExports>("vscode.git"),
        window,
        location: ProgressLocation.SourceControl,
        language: () => {
          const config = workspace.getConfiguration("kilo-code.v2")
          return commitMessageLanguage(config.get("languageCommitMessage"), config.get("language"), env.language)
        },
        connect: () => connect(server),
        log: (text) => output.appendLine(text),
      }),
    ),
    // The webview reconnects on its own: its event stream fails, and the next request starts a new server.
    commands.registerCommand("kilo-code.v2.restartServer", () => server.stop()),
    commands.registerCommand("kilo-code.v2.importV1", async () => {
      const days = await pickV1Timespan()
      if (days) await importFromV1(days)
    }),
    commands.registerCommand("kilo-code.v2.openBrowser", () => browserTab?.openFor(sidebarSession())),
    // Settings passed through the server environment take effect on the next start.
    workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("kilo-code.v2.maxCost")) alerts.setLimit(readKiloSettings().maxCost)
      const swarm = event.affectsConfiguration("kilo-code.v2.experimental.swarmWorktrees")
      if (swarm) agentManager.setSwarmWorktrees(readKiloSettings()["experimental.swarmWorktrees"] === true)
      if (
        swarm ||
        event.affectsConfiguration("kilo-code.v2.claudeCodeCompat") ||
        event.affectsConfiguration("kilo-code.v2.extraCaCerts") ||
        event.affectsConfiguration("kilo-code.v2.integratedBrowser") ||
        event.affectsConfiguration("kilo-code.v2.experimental.nativeNotebookTools")
      )
        void server.stop()
      if (event.affectsConfiguration("kilo-code.v2.integratedBrowser")) {
        if (!integratedBrowserEnabled()) broker.suspend()
        agentManager.browserAutomationChanged()
      }
    }),
    window.registerWebviewPanelSerializer(PANEL_TYPE, {
      deserializeWebviewPanel: async (restored) => agentManager.deserializePanel(restored),
    }),
    documents,
    // A restored document tab reloads its own tabs from the messages it missed, so start it empty instead.
    window.registerWebviewPanelSerializer(DocumentViewerProvider.viewType, {
      deserializeWebviewPanel: async (restored) => restored.dispose(),
    }),
    commands.registerCommand("kilo-code.v2.agentManager.open", () => agentManager.openPanel()),
    commands.registerCommand("kilo-code.v2.agentManager.openInNewWindow", async () => {
      agentManager.openPanel()
      await commands.executeCommand("workbench.action.moveEditorToNewWindow")
    }),
    ...agentCommands.map(([command, action]) =>
      commands.registerCommand(`kilo-code.v2.agentManager.${command}`, () => agentAction(action)),
    ),
    ...Array.from({ length: 9 }, (_, index) =>
      commands.registerCommand(`kilo-code.v2.agentManager.jumpTo${index + 1}`, () => agentAction(`jumpTo${index + 1}`)),
    ),
    commands.registerCommand("kilo-code.v2.agentManager.advancedWorktree", () => agentManager.openAdvancedWorktree()),
    commands.registerCommand("kilo-code.v2.agentManager.diagnostics", () => {
      void agentManager.diagnose().catch((error: unknown) => {
        output.appendLine(`Agent Manager diagnostics failed: ${String(error)}`)
      })
    }),
    agentManager,
    { dispose: () => connection.dispose() },
    { dispose: () => void shutdown.run(() => server.stop()) },
    { dispose: alerts.dispose },
  )
  shutdownExtension = () => shutdown.run(() => server.stop())

  // `bun run extension` opens a development host: open the Agent Manager panel and show the chat right away.
  if (context.extensionMode === ExtensionMode.Development) {
    agentManager.openPanel(true)
    void commands.executeCommand("kilo-code.v2.chat.focus")
  }
}

/** Current IDE color scheme, so the Integrated Browser matches the editor theme. */
function browserTheme(): "dark" | "light" {
  const kind = window.activeColorTheme.kind
  return kind === ColorThemeKind.Light || kind === ColorThemeKind.HighContrastLight ? "light" : "dark"
}

/** @knipExternal VS Code calls this through the extension's manifest main. */
export function deactivate() {
  cancelChromiumInstall()
  return shutdownExtension?.()
}
