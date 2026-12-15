import { createContext, useContext, type ParentProps } from "solid-js"
import type { PreviewHost } from "../preview"

export type { ImagePreviewRequest, PreviewHost, PreviewRequest } from "../preview"

const Context = createContext<PreviewHost>()

export function PreviewHostProvider(props: ParentProps<{ value: PreviewHost }>) {
  return <Context.Provider value={props.value}>{props.children}</Context.Provider>
}

/** Optional host for showing previews outside the dialog. Without a provider, callers keep the dialog. */
export function usePreviewHost() {
  return useContext(Context)
}
