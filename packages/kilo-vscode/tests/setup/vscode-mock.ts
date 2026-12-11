/**
 * Shared vscode module mock for all Bun unit tests.
 *
 * Registered as a preload in bunfig.toml so the mock is applied ONCE before
 * any test file loads. This eliminates race conditions when multiple test
 * files each call mock.module("vscode", ...) with competing mock shapes.
 */
import { mock } from "bun:test"

const kind = (value: string): { value: string; append: (part: string) => ReturnType<typeof kind> } => ({
  value,
  append: (part: string) => kind(`${value}.${part}`),
})

const noop = () => {}

const mockUri = {
  parse: (value: string) => ({ scheme: "https", authority: "", path: value, query: "", fragment: "", fsPath: value }),
  file: (path: string) => ({ scheme: "file", authority: "", path, query: "", fragment: "", fsPath: path }),
  from: (components: { scheme: string; path?: string; query?: string; fragment?: string }) => ({
    scheme: components.scheme,
    authority: "",
    path: components.path ?? "",
    query: components.query ?? "",
    fragment: components.fragment ?? "",
    fsPath: components.path ?? "",
  }),
  joinPath: (base: { fsPath: string }, ...segments: string[]) => {
    const joined = [base.fsPath, ...segments].join("/")
    return { scheme: "file", authority: "", path: joined, query: "", fragment: "", fsPath: joined }
  },
}

const mockVscode = {
  Uri: mockUri,
  ExtensionMode: { Production: 0, Development: 1, Test: 2 },
  extensions: {
    getExtension: (id: string) => {
      if (id === "vscode.git") return undefined
      return {
        packageJSON: { version: "test", contributes: { configuration: { properties: {} } } },
        isActive: true,
        exports: undefined,
      }
    },
  },
  env: {
    appName: "VS Code",
    language: "en",
    machineId: "test-machine",
    isTelemetryEnabled: false,
    onDidChangeTelemetryEnabled: () => ({ dispose: noop }),
    shell: "/bin/bash",
    openExternal: noop,
  },
  version: "1.90.0",
  l10n: { t: (message: string) => message },
  ProgressLocation: { Notification: 15 },
  workspace: {
    workspaceFolders: [{ uri: { fsPath: "/repo" } }],
    /** Overridden per test to stand in for the editor's own file index. */
    findFiles: async (_include: unknown, _exclude?: unknown, _max?: number): Promise<Array<{ fsPath: string }>> => [],
    textDocuments: [] as Array<unknown>,
    notebookDocuments: [] as Array<unknown>,
    onDidOpenTextDocument: () => ({ dispose: noop }),
    onDidChangeTextDocument: () => ({ dispose: noop }),
    onDidSaveTextDocument: () => ({ dispose: noop }),
    onDidCloseTextDocument: () => ({ dispose: noop }),
    onDidChangeConfiguration: () => ({ dispose: noop }),
    onDidChangeWorkspaceFolders: () => ({ dispose: noop }),
    openTextDocument: async (input: { content?: string; language?: string }) => ({
      getText: () => input.content ?? "",
      languageId: input.language ?? "plaintext",
    }),
    getConfiguration: () => ({
      get: <T>(_key: string, value?: T) => value,
      inspect: () => ({}),
      update: async () => {},
    }),
    asRelativePath: (pathOrUri: string | { fsPath?: string }) => {
      const value = typeof pathOrUri === "string" ? pathOrUri : (pathOrUri.fsPath ?? "")
      return value.startsWith("/repo/") ? value.slice("/repo/".length) : value
    },
    fs: {
      createDirectory: async () => {},
      writeFile: async () => {},
      readFile: async () => new Uint8Array(),
      readDirectory: async () => [],
      delete: async () => {},
      stat: async () => ({ type: 1, ctime: 0, mtime: 0, size: 0 }),
    },
    // Registered content providers, keyed by scheme — lets tests read back
    // what production registered, like the real workbench does.
    registeredProviders: new Map<string, unknown>(),
    registerTextDocumentContentProvider: (scheme: string, provider: unknown) => {
      mockVscode.workspace.registeredProviders.set(scheme, provider)
      return { dispose: () => mockVscode.workspace.registeredProviders.delete(scheme) }
    },
  },
  StatusBarAlignment: { Left: 1, Right: 2 },
  ThemeColor: class {
    constructor(public id: string) {}
  },
  RelativePattern: class {
    constructor(
      public base: { uri?: { fsPath: string } } | string,
      public pattern: string,
    ) {}
  },
  window: {
    activeTextEditor: undefined,
    state: { focused: true },
    onDidChangeWindowState: () => ({ dispose: noop }),
    onDidChangeTextEditorSelection: () => ({ dispose: noop }),
    onDidChangeActiveTextEditor: () => ({ dispose: noop }),
    onDidCloseTerminal: () => ({ dispose: noop }),
    onDidChangeActiveTerminal: () => ({ dispose: noop }),
    activeNotebookEditor: undefined,
    visibleTextEditors: [],
    visibleNotebookEditors: [],
    tabGroups: {
      all: [] as Array<{ tabs: Array<{ input: unknown }> }>,
      close: async () => {},
    },
    showTextDocument: async () => {},
    showInformationMessage: async () => undefined,
    showQuickPick: async () => undefined,
    showErrorMessage: async () => undefined,
    showWarningMessage: async () => undefined,
    withProgress: noop,
    createTerminal: () => ({ show: noop, sendText: noop, dispose: noop }),
    createOutputChannel: () => ({
      name: "",
      append: noop,
      appendLine: noop,
      replace: noop,
      clear: noop,
      show: noop,
      hide: noop,
      dispose: noop,
    }),
    createStatusBarItem: () => ({
      text: "",
      tooltip: "",
      color: undefined as unknown,
      command: undefined as string | undefined,
      show: noop,
      hide: noop,
      dispose: noop,
    }),
  },
  commands: {
    registerCommand: () => ({ dispose: noop }),
    executeCommand: async () => {},
  },
  languages: {
    getDiagnostics: () => [],
    registerCodeActionsProvider: () => ({ dispose: noop }),
  },
  CodeAction: class {
    command?: { command: string; title: string }
    isPreferred?: boolean
    constructor(
      public title: string,
      public kind: { value: string },
    ) {}
  },
  CodeActionKind: {
    QuickFix: kind("quickfix"),
    RefactorRewrite: kind("refactor.rewrite"),
  },
  ConfigurationTarget: {
    Global: 1,
    Workspace: 2,
    WorkspaceFolder: 3,
  },
  FileType: {
    Unknown: 0,
    File: 1,
    Directory: 2,
    SymbolicLink: 64,
  },
  TabInputText: class {
    constructor(public uri: { scheme: string; fsPath: string }) {}
  },
  TabInputTextDiff: class {
    constructor(
      public original: { toString(): string },
      public modified: { toString(): string },
    ) {}
  },
  TabInputNotebook: class {
    constructor(public uri: { scheme: string; fsPath: string }) {}
  },
  NotebookCellKind: { Markup: 1, Code: 2 },
  Position: class {
    constructor(
      public line: number,
      public character: number,
    ) {}
  },
  Range: class {
    constructor(
      public start: { line: number; character: number },
      public end: { line: number; character: number },
    ) {}
  },
  InlineCompletionItem: class {
    constructor(
      public insertText: string,
      public range?: unknown,
      public command?: unknown,
    ) {}
  },
  Disposable: class {
    constructor(private callback: () => void = noop) {}
    static from(...items: { dispose: () => void }[]) {
      return { dispose: () => items.forEach((item) => item.dispose()) }
    }
    dispose() {
      this.callback()
    }
  },
  EventEmitter: class {
    event = noop
    fire = noop
    dispose = noop
  },
  TreeItem: class {
    constructor(public label: string) {}
  },
  TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
  ViewColumn: { One: 1, Two: 2, Three: 3 },
}

mock.module("vscode", () => mockVscode)
