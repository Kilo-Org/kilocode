import "@kilocode/kilo-ui/styles"
import "../../webview-ui/src/styles/model-selector.css"
import { For } from "solid-js"
import { render } from "solid-js/web"
import { ModelPreview } from "../../webview-ui/src/components/shared/ModelPreview"
import type { PickerModel } from "../../webview-ui/src/components/shared/model-selector-utils"
import { ShellBase } from "../../webview-ui/src/v2/shell-base"

const base: PickerModel = {
  id: "deepseek/deepseek-v4.1-flash-1214",
  providerID: "kilo",
  name: "DeepSeek: DeepSeek V4.1 Flash 1214 (new)",
  providerName: "Kilo Gateway",
  limit: { context: 1_000_000 },
  capabilities: { reasoning: true, input: { text: true } },
  cost: { input: 0.25, output: 1, cache: { read: 0.005, write: 0 } },
}

const models: Record<string, PickerModel> = {
  gateway: base,
  byok: { ...base, hasUserByokAvailable: true },
  free: { ...base, isFree: true },
  direct: { ...base, providerID: "deepseek", providerName: "DeepSeek" },
}

render(
  () => (
    <ShellBase>
      <For each={Object.entries(models)}>
        {([id, model]) => (
          <div data-testid={id}>
            <ModelPreview model={model} />
          </div>
        )}
      </For>
    </ShellBase>
  ),
  document.body,
)
