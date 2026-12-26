import { describe, expect, it, beforeEach, afterEach } from "bun:test"
import * as vscode from "vscode"

const { KiloProvider } = await import("../../src/KiloProvider")

type Internals = {
  getOpenTabPaths: (dir: string) => Promise<Set<string>>
  getIgnoreController: (dir: string) => Promise<{ validateAccess: (file: string) => boolean }>
}

type TabInput = InstanceType<typeof vscode.TabInputText> | InstanceType<typeof vscode.TabInputNotebook> | object

function tab(input: TabInput) {
  return { input, label: "tab" }
}

function fileTab(fsPath: string, scheme = "file") {
  return tab(new vscode.TabInputText({ scheme, fsPath }) as InstanceType<typeof vscode.TabInputText>)
}

function notebookTab(fsPath: string) {
  return tab(new vscode.TabInputNotebook({ scheme: "file", fsPath }) as InstanceType<typeof vscode.TabInputNotebook>)
}

function createProvider(
  validateAccess: (file: string) => boolean = () => true,
  rules?: Record<string, (file: string) => boolean>,
) {
  const provider = Object.create(KiloProvider.prototype) as unknown as Internals
  provider.getIgnoreController = async (dir: string) => ({
    validateAccess: rules?.[dir] ?? validateAccess,
  })
  return provider
}

describe("getOpenTabPaths", () => {
  const original = vscode.window.tabGroups.all as unknown[]
  const originalFolders = vscode.workspace.workspaceFolders

  beforeEach(() => {
    vscode.window.tabGroups.all = []
    vscode.workspace.workspaceFolders = [{ uri: { fsPath: "/repo" } }] as never
  })

  afterEach(() => {
    vscode.window.tabGroups.all = original as never
    vscode.workspace.workspaceFolders = originalFolders
  })

  it("returns workspace-relative paths for inside tabs", async () => {
    vscode.window.tabGroups.all = [{ tabs: [fileTab("/repo/src/a.ts")] }] as never
    const provider = createProvider()
    const result = await provider.getOpenTabPaths("/repo")
    expect([...result]).toEqual(["src/a.ts"])
  })

  it("drops inside tabs rejected by the ignore controller", async () => {
    vscode.window.tabGroups.all = [{ tabs: [fileTab("/repo/secret.env")] }] as never
    const provider = createProvider((file) => !file.endsWith("secret.env"))
    const result = await provider.getOpenTabPaths("/repo")
    expect([...result]).toEqual([])
  })

  it("returns absolute paths for tabs outside the workspace", async () => {
    vscode.window.tabGroups.all = [{ tabs: [fileTab("/other/b.ts")] }] as never
    const provider = createProvider(() => false)
    const result = await provider.getOpenTabPaths("/repo")
    expect([...result]).toEqual(["/other/b.ts"])
  })

  it("skips tabs without a file URI", async () => {
    vscode.window.tabGroups.all = [{ tabs: [fileTab("untitled:Untitled-1", "untitled"), tab({})] }] as never
    const provider = createProvider()
    const result = await provider.getOpenTabPaths("/repo")
    expect([...result]).toEqual([])
  })

  it("keeps inside tabs relative and outside tabs absolute in a mixed set", async () => {
    vscode.window.tabGroups.all = [
      { tabs: [fileTab("/repo/src/a.ts"), notebookTab("/other/nb.ipynb"), fileTab("/repo/secret.env")] },
    ] as never
    const provider = createProvider((file) => !file.endsWith("secret.env"))
    const result = await provider.getOpenTabPaths("/repo")
    expect([...result].sort()).toEqual(["/other/nb.ipynb", "src/a.ts"])
  })
  it("keeps a file named like ..env inside the workspace relative", async () => {
    vscode.window.tabGroups.all = [{ tabs: [fileTab("/repo/..env")] }] as never
    const provider = createProvider()
    const result = await provider.getOpenTabPaths("/repo")
    expect([...result]).toEqual(["..env"])
  })

  it("applies the owning folder's ignore rules to tabs in another workspace folder", async () => {
    vscode.workspace.workspaceFolders = [{ uri: { fsPath: "/repo" } }, { uri: { fsPath: "/other" } }] as never
    vscode.window.tabGroups.all = [{ tabs: [fileTab("/other/secret.env"), fileTab("/other/ok.ts")] }] as never
    const provider = createProvider(() => true, {
      "/other": (file: string) => !file.endsWith("secret.env"),
    })
    const result = await provider.getOpenTabPaths("/repo")
    expect([...result]).toEqual(["/other/ok.ts"])
  })
})
