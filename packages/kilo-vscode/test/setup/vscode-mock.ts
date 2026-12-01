/**
 * Shared vscode module mock for all Bun unit tests.
 *
 * Registered as a preload in bunfig.toml so the mock is applied ONCE before
 * any test file loads. This eliminates race conditions when multiple test
 * files each call mock.module("vscode", ...) with competing mock shapes.
 */
import { mock } from "bun:test"

type Kind = { value: string; append: (part: string) => Kind }

const kind = (value: string): Kind => ({
  value,
  append: (part: string) => kind(`${value}.${part}`),
})

const noop = () => {}

const mockUri = {
  parse: (value: string) => ({ scheme: "https", authority: "", path: value, query: "", fragment: "", fsPath: value }),
  file: (path: string) => ({ scheme: "file", authority: "", path, query: "", fragment: "", fsPath: path }),
  from: (components: { scheme: string; path?: string; query?: string; fragment?: string }) => {
    const uri = {
      ...components,
      path: components.path ?? "",
      query: components.query ?? "",
      fragment: components.fragment ?? "",
      fsPath: components.path ?? "",
    }
    return { ...uri, toString: () => `${uri.scheme}://${uri.path}${uri.query ? `?${uri.query}` : ""}` }
  },
  joinPath: (base: { fsPath: string }, ...segments: string[]) => {
    const joined = [base.fsPath, ...segments].join("/")
    return { scheme: "file", authority: "", path: joined, query: "", fragment: "", fsPath: joined }
  },
}

const mockVscode = {
  Uri: mockUri,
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
    createFileSystemWatcher: () => ({
      onDidCreate: () => ({ dispose: noop }),
      onDidChange: () => ({ dispose: noop }),
      onDidDelete: () => ({ dispose: noop }),
      dispose: noop,
    }),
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
    activeNotebookEditor: undefined,
    visibleTextEditors: [],
    visibleNotebookEditors: [],
    tabGroups: { all: [] },
    showTextDocument: async () => {},
    showInformationMessage: async () => undefined,
    showSaveDialog: async () => undefined,
    showQuickPick: async () => undefined,
    showErrorMessage: async () => undefined,
    showWarningMessage: async () => undefined,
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
      command: undefined as unknown,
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
    registerInlineCompletionItemProvider: () => ({ dispose: noop }),
  },
  InlineCompletionTriggerKind: { Invoke: 0, Automatic: 1 },
  CancellationTokenSource: class {
    token = { isCancellationRequested: false, onCancellationRequested: noop }
    dispose = noop
  },
  MarkdownString: class {
    isTrusted = false
    constructor(public value = "") {}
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
    private listeners = new Set<(value: unknown) => void>()
    event = (listener: (value: unknown) => void) => {
      this.listeners.add(listener)
      return { dispose: () => void this.listeners.delete(listener) }
    }
    fire = (value: unknown) => this.listeners.forEach((listener) => listener(value))
    dispose = () => this.listeners.clear()
  },
  TreeItem: class {
    constructor(public label: string) {}
  },
  TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
  ViewColumn: { One: 1, Two: 2, Three: 3 },
}

mock.module("vscode", () => mockVscode)
