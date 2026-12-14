export * from "@opencode-ai/ui/markdown"

export function openMarkdownWebLink(event: MouseEvent, open: (url: string, external?: boolean) => void) {
  if (!(event.target instanceof Element)) return
  const href = event.target.closest("a[href]")?.getAttribute("href")
  if (!href || !/^https?:\/\//i.test(href)) return
  // Keep VS Code's window listener from also opening the link in the system browser.
  event.preventDefault()
  event.stopPropagation()
  open(href, event.shiftKey)
}
