import * as vscode from "vscode"

/** Resolve an editor document URI to its file URI, mapping notebook cells to their parent notebook. */
export function notebookUri(uri: vscode.Uri): vscode.Uri | undefined {
  if (uri.scheme === "file") return uri
  if (uri.scheme !== "vscode-notebook-cell") return
  const id = uri.toString()
  return vscode.workspace.notebookDocuments.find((notebook) =>
    notebook.getCells().some((cell) => cell.document.uri.toString() === id),
  )?.uri
}
