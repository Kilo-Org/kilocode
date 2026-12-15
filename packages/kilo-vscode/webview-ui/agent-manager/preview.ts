import type { PreviewRequest } from "@kilocode/kilo-ui/preview"
import { createEffect, createSignal, on, type Accessor } from "solid-js"

export type ActivePreview = PreviewRequest & { session: string }
export type PreviewKind = ActivePreview["kind"]

interface Options {
  session: Accessor<string | undefined>
  selection: Accessor<string | null | undefined>
  show: () => void
  hide: () => void
}

/**
 * One active inspector preview. Opening replaces it; closing, a session change or a
 * selection change clears it. The session guard keeps a preview from another session hidden.
 */
export function createPreviewState(opts: Options) {
  const [active, setActive] = createSignal<ActivePreview | undefined>()
  const preview = () => {
    const value = active()
    return value && value.session === opts.session() ? value : undefined
  }
  const open = (value: PreviewRequest) => {
    const session = opts.session()
    if (!session) return false
    setActive({ ...value, session })
    opts.show()
    return true
  }
  const close = () => {
    setActive(undefined)
    opts.hide()
  }
  const toggle = (visible: boolean) => {
    if (!preview()) return
    if (visible) opts.hide()
    else opts.show()
  }
  createEffect(
    on(
      [opts.session, opts.selection],
      () => {
        if (!active()) return
        setActive(undefined)
        opts.hide()
      },
      { defer: true },
    ),
  )
  return { preview, open, close, toggle, host: { openPreview: open } }
}

export type PreviewState = ReturnType<typeof createPreviewState>
