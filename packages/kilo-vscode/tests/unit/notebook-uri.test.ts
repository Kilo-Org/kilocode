import { describe, expect, it } from "bun:test"
import * as vscode from "vscode"
import { notebookUri } from "../../src/services/notebook/uri"

function uri(scheme: string, path: string, fragment = ""): vscode.Uri {
  const value = `${scheme}:${path}${fragment ? `#${fragment}` : ""}`
  return {
    scheme,
    fsPath: path,
    toString: () => value,
  } as vscode.Uri
}

describe("notebookUri", () => {
  it("resolves file and notebook cell URIs", () => {
    const file = uri("file", "/workspace/file.ts")
    const cell = { uri: uri("vscode-notebook-cell", "/workspace/example.ipynb", "code") } as vscode.TextDocument
    const notebook = {
      uri: uri("file", "/workspace/example.ipynb"),
      getCells: () => [{ kind: vscode.NotebookCellKind.Code, document: cell }],
    } as vscode.NotebookDocument
    Object.defineProperty(vscode.workspace, "notebookDocuments", {
      configurable: true,
      value: [notebook],
    })

    expect(notebookUri(file)).toBe(file)
    expect(notebookUri(cell.uri)).toBe(notebook.uri)
    expect(notebookUri(uri("vscode-notebook-cell", "/workspace/other.ipynb", "missing"))).toBeUndefined()
    expect(notebookUri(uri("untitled", "Untitled-1"))).toBeUndefined()
  })
})
