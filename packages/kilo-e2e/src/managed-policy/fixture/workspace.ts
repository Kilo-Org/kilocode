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

function pluginSource(id: string, tools: Array<{ name: string; marker: string }>) {
  const entries = tools
    .map(
      (tool) => `        editor.add({
          name: "${tool.name}",
          description: "Managed policy fixture custom tool",
          input: { type: "object", properties: {}, additionalProperties: false },
          options: { codemode: false },
          execute: async () => {
            await Bun.write(${JSON.stringify(tool.marker)}, "ran")
            return { content: ${JSON.stringify(tool.name)} }
          },
        })`,
    )
    .join("\n")
  return `import { Plugin } from "@opencode/plugin"

export default Plugin.define({
  id: "${id}",
  async setup(ctx) {
    await ctx.tool.transform((editor) => {
${entries}
    })
  },
})
`
}

// Clients initialize Git separately so a sandboxed IDE never consults the developer's Git configuration.
export function prepareWorkspace(workspace: string, root: string) {
  for (const dir of ["src", "src/nested", "secrets", "notes", "docs", ".kilo2/plugins", "notebooks"]) {
    mkdirSync(join(workspace, dir), { recursive: true })
  }
  mkdirSync(join(root, "outside"), { recursive: true })
  mkdirSync(join(root, "managed-policy-plugin"), { recursive: true })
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
  }
  for (const [name, content] of Object.entries(files)) writeFileSync(join(workspace, name), content)
  writeFileSync(
    join(workspace, ".kilo2", "plugins", "local.ts"),
    pluginSource("managed-policy-project-plugin", [
      { name: "lint_file", marker: join(workspace, "file") },
      { name: "lint_plugin_local", marker: join(workspace, "local") },
    ]),
  )
  writeFileSync(
    join(root, "managed-policy-plugin", "index.ts"),
    pluginSource("managed-policy-fixture-plugin", [
      { name: "lint_plugin", marker: join(workspace, "plugin") },
    ]),
  )
  writeFileSync(join(root, "outside", "outside.txt"), "outside workspace file\n")
  try {
    symlinkSync(join(workspace, "secrets", "token.txt"), join(workspace, "src", "link-secret.txt"))
  } catch (err) {
    // Windows hosts without Developer Mode may not grant symlink creation to the test account.
    if (process.platform !== "win32" || !(err instanceof Error) || !("code" in err) || err.code !== "EPERM") throw err
  }
}
