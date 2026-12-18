import { ConfigCommand } from "@opencode/schema/config/command"
import path from "node:path"
import { projectMarkdown } from "./project-markdown.js"

export async function projectWorkflows(project: string, references: Set<string>) {
  const files = await projectMarkdown(project, "workflows", references)
  if (!files.length) return
  return Object.fromEntries(
    files.map((file) => {
      const name = path.basename(file.path, ".md")
      const template = file.content.trim()
      const lines = template.split("\n").map((line) => line.trim())
      const title = lines.findIndex((line) => line.startsWith("#"))
      const summary = title === -1 ? undefined : lines.slice(title + 1).find((line) => line && !line.startsWith("#"))
      return [name, ConfigCommand.Info.make({ template, description: summary?.slice(0, 200) ?? `Workflow: ${name}` })]
    }),
  )
}
