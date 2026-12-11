import { BrowserPermission } from "./permission"

type Item = BrowserPermission.Item

/**
 * Which (class, origin) pairs a browser call needs. The Playwright backend resolves snapshot refs to frames first and
 * passes them in; the computation itself is pure so the rules stay testable without a browser.
 */
export namespace BrowserItems {
  /** The frame a targeted element lives in. `frame` is false for the main frame. */
  export type Element = { ref: string; origin: string; frame: boolean }

  export function unresolved(ref?: string) {
    const target = ref ? `Browser target ${JSON.stringify(ref)}` : "The browser target"
    return new Error(
      `${target} is missing, stale, or ambiguous. The action did not run. Take a fresh snapshot (browser_snapshot) and retry with a unique current target.`,
    )
  }

  function required(value: unknown) {
    if (typeof value !== "string" || !value.trim()) throw unresolved()
    return value
  }

  /** Every element a call needs, including both ends of a drag and every field before a form fill. */
  export function refs(tool: string, args: Record<string, unknown>): string[] {
    if (tool === "browser_drag") return [required(args.startTarget), required(args.endTarget)]
    if (tool === "browser_fill_form") {
      if (!Array.isArray(args.fields)) throw unresolved()
      return args.fields.map((field: unknown) =>
        required(typeof field === "object" && field !== null && "target" in field ? field.target : undefined),
      )
    }
    const targeted = ["browser_click", "browser_type", "browser_hover", "browser_drop", "browser_select_option"]
    if (args.target === undefined && !targeted.includes(tool)) return []
    return [required(args.target)]
  }

  /** The URLs a call would open: a navigation, or a new tab. */
  export function targets(tool: string, args: Record<string, unknown>): string[] {
    if (tool === "browser_navigate" && typeof args.url === "string") return [args.url]
    if (tool === "browser_tabs" && args.action === "new" && typeof args.url === "string") return [args.url]
    return []
  }

  export function plan(input: {
    tool: string
    args: Record<string, unknown>
    /** The current page origin, when a page is open. */
    page?: string
    /** Frames resolved from the call's refs. */
    elements: readonly Element[]
    authorized: readonly string[]
  }): Item[] {
    const opened = targets(input.tool, input.args).flatMap((url) => {
      const origin = BrowserPermission.origin(url)
      return origin ? [{ class: "navigate" as const, origin }] : []
    })
    if (opened.length) return BrowserPermission.unique(opened)
    if (!input.page) return []
    const cls = BrowserPermission.classOf(input.tool)
    const items: Item[] = []
    for (const element of input.elements) {
      if (!element.frame) continue
      // Acting inside a frame needs the frame's own act grant; reading it needs read.
      if (!input.authorized.includes(`read:${element.origin}`)) {
        items.push({ class: "read", origin: element.origin, frame: true })
      }
      if (cls !== "read") items.push({ class: cls, origin: element.origin, frame: true })
    }
    // A mixed call (a fill_form with main-page and frame fields) needs the page's own grant as well.
    const mixed = input.elements.some((element) => !element.frame)
    if (items.length) {
      return BrowserPermission.unique(mixed ? [...items, { class: cls, origin: input.page }] : items)
    }
    return [{ class: cls, origin: input.page }]
  }
}
