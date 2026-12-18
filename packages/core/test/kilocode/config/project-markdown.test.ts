import { expect, test } from "bun:test"
import { mkdir, symlink, writeFile } from "node:fs/promises"
import path from "node:path"
import { projectMarkdown } from "../../../src/kilocode/config/project-markdown"
import { projectWorkflows } from "../../../src/kilocode/config/project-workflows"
import { tmpdir } from "../../fixture/tmpdir"

test("project markdown preserves command templates, confines inclusions and skips rejected files individually", async () => {
  await using fixture = await tmpdir("project-markdown-")
  const tmp = fixture.path
  const project = path.join(tmp, "repo")
  const directory = path.join(project, ".kilo/workflows")
  await mkdir(path.join(directory, "nested"), { recursive: true })
  await writeFile(path.join(project, "guide"), "Included\n")
  await writeFile(path.join(tmp, "outside"), "Private")
  await symlink(path.join(tmp, "outside"), path.join(project, "shortcut"))
  await writeFile(
    path.join(directory, "good.md"),
    "# Heading\n# Subheading\n\nDescription\n{file:../../guide} $ARGUMENTS !`printf ok`\n",
  )
  await writeFile(path.join(directory, "docs.md"), "// {env:PATH}\n${env:PATH} {file:missing}")
  await writeFile(path.join(directory, "escaped.md"), "{file:../../shortcut}")
  await writeFile(path.join(directory, "env.md"), "{env:PATH}")
  await writeFile(path.join(directory, "nested/ignored.md"), "Nested")
  await symlink(path.join(tmp, "outside"), path.join(directory, "direct.md"))
  await symlink(tmp, path.join(project, ".kilo/rules"), "dir")
  const references = new Set<string>()
  const commands = await projectWorkflows(project, references)
  expect(Object.keys(commands ?? {}).sort()).toEqual(["docs", "good"])
  expect(commands?.good).toMatchObject({
    description: "Description",
    template: "# Heading\n# Subheading\n\nDescription\nIncluded $ARGUMENTS !`printf ok`",
  })
  expect(commands?.docs).toMatchObject({ description: "Workflow: docs", template: "// {env:PATH}\n${env:PATH}" })
  expect(references.has(path.join(project, "guide"))).toBe(true)
  expect(references.has(path.join(project, "shortcut"))).toBe(false)
  expect(await projectMarkdown(project, "rules", references)).toEqual([])
})
