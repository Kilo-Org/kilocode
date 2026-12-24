// A completed foreground child wraps its final text; a background start returns the model instruction instead.
export function subagentResult(output: string, completed: boolean, hasChildSession: boolean) {
  if (hasChildSession) return ""
  const text = output.trim()
  if (!text) return ""
  const match = /^<subagent\b[^>]*>\s*([\s\S]*?)\s*<\/subagent>$/.exec(text)
  if (match) return match[1]!.trim()
  return completed ? text : ""
}
