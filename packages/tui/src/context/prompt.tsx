import { createSignal, untrack } from "solid-js" // kilocode_change(recap) seam
import { createSimpleContext } from "./helper"
import type { PromptRef } from "../component/prompt"

export const { use: usePromptRef, provider: PromptRefProvider } = createSimpleContext({
  name: "PromptRef",
  init: () => {
    const [current, setCurrent] = createSignal<PromptRef>() // kilocode_change(recap) seam

    return {
      observe: current, // kilocode_change(recap) seam - subscribe to composer replacement
      get current() {
        return untrack(current) // kilocode_change(recap) seam - preserve imperative reads
      },
      set(ref: PromptRef | undefined) {
        setCurrent(ref) // kilocode_change(recap) seam
      },
    }
  },
})
