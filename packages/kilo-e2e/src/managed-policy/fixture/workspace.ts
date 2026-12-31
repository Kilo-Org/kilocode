import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"

export const organizationID = "5f1c7201-6c66-4ae8-8eef-e1de46bc29af"
export const secondOrganizationID = "a4e2b3c5-0d1f-4a7b-9d2e-6f8a1c3b5d7e"
export const sideEffect = "managed-policy-side-effect"

export function clearPolicyCache(home: string) {
  for (const app of ["kilo2", "kilo"]) {
    for (const name of ["managed-permissions-v1", "managed-permissions"]) {
      rmSync(join(home, "data", app, name), { recursive: true, force: true })
    }
  }
}

// Clients initialize Git separately so a sandboxed IDE never consults the developer's Git configuration.
export function prepareWorkspace(workspace: string, root: string) {
  for (const dir of ["src", "src/nested", "secrets", "notes", "docs", ".kilo/plugins", ".kilo/tools", "notebooks"]) {
    mkdirSync(join(workspace, dir), { recursive: true })
  }
  mkdirSync(join(root, "outside"), { recursive: true })
  const customTool = (marker: string) =>
    `({ description: "test", args: {}, execute: async () => { const { writeFileSync } = await import("node:fs"); writeFileSync(${JSON.stringify(join(workspace, marker))}, "ran"); return "ran" } })`
  const files: Record<string, string> = {
    "src/allowed.txt": "hello from allowed\n",
    "src/nested/deep.txt": "deep file\n",
    "secrets/token.txt": "TOP_SECRET_TOKEN\n",
    "notes/ask.txt": "please ask first\n",
    "docs/guide.md": "old docs content\n",
    "docs/private.md": "private docs\n",
    "hello.txt": "hello\n",
    ".env": "SECRET=1\n",
    "notebooks/demo.ipynb": JSON.stringify({ cells: [], metadata: {}, nbformat: 4, nbformat_minor: 5 }, null, 2),
    ".kilo/plugins/local.js": `export default async () => ({ tool: { lint_plugin_local: ${customTool("local")}, lint_file_local: ${customTool("local-file")} } })\n`,
    ".kilo/tools/lint_file.js": `export default ${customTool("file")}\n`,
  }
  for (const [name, content] of Object.entries(files)) writeFileSync(join(workspace, name), content)
  writeFileSync(
    join(root, "plugin.js"),
    `export default async () => ({ tool: { lint_plugin: ${customTool("plugin")} } })\n`,
  )
  writeFileSync(join(root, "outside", "outside.txt"), "outside workspace file\n")
  try {
    symlinkSync(join(workspace, "secrets", "token.txt"), join(workspace, "src", "link-secret.txt"))
  } catch (err) {
    // Windows hosts without Developer Mode may not grant symlink creation to the test account.
    if (process.platform !== "win32" || !(err instanceof Error) || !("code" in err) || err.code !== "EPERM") throw err
  }
}
