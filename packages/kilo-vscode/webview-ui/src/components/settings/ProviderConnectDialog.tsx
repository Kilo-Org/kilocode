import { Button } from "@kilocode/kilo-ui/button"
import { useDialog } from "@kilocode/kilo-ui/context/dialog"
import { Dialog } from "@kilocode/kilo-ui/dialog"
import { Select } from "@kilocode/kilo-ui/select"
import { Spinner } from "@kilocode/kilo-ui/spinner"
import { TextField } from "@kilocode/kilo-ui/text-field"
import { showToast } from "@kilocode/kilo-ui/toast"
import type { ProviderAuthAuthorization, ProviderAuthMethod } from "@kilocode/sdk/v2/client"
import { Component, For, Match, Show, Switch, createMemo, createSignal, onCleanup, onMount } from "solid-js"
import { createStore } from "solid-js/store"
import { useLanguage } from "../../context/language"
import { useProvider } from "../../context/provider"
import { useVSCode } from "../../context/vscode"
import { createProviderAction } from "../../utils/provider-action"
import {
  ATOMIC_CHAT_PROVIDER_KEY,
  isLocalProviderOptionalApiKey,
  LOCAL_PROVIDER_API_KEY_PLACEHOLDER,
} from "../../utils/local-providers"
import AnacondaDesktopDialog from "./AnacondaDesktopDialog"

interface ProviderConnectDialogProps {
  providerID: string
  oauthOnly?: boolean
}

interface ViewState {
  methodIndex?: number
  authorization?: ProviderAuthAuthorization
  phase?: "authorizing" | "connecting" | "prompts"
  error?: string
  field?: string
  failed?: string
}

type Prompt = NonNullable<ProviderAuthMethod["prompts"]>[number]

function formatError(value: unknown, fallback: string): string {
  if (value && typeof value === "object" && "message" in value) {
    const message = (value as { message?: unknown }).message
    if (typeof message === "string" && message) return message
  }
  if (typeof value === "string" && value) return value
  return fallback
}

function visible(prompt: Prompt, values: Record<string, string>) {
  const rule = prompt.when
  if (!rule) return true
  const value = values[rule.key] ?? ""
  if (rule.op === "eq") return value === rule.value
  return value !== rule.value
}

const ProviderConnectDialog: Component<ProviderConnectDialogProps> = (props) => {
  if (props.providerID === "anaconda-desktop") return <AnacondaDesktopDialog />

  const dialog = useDialog()
  const language = useLanguage()
  const provider = useProvider()
  const vscode = useVSCode()
  const action = createProviderAction(vscode)
  provider.trackDialog()

  const [state, setState] = createStore<ViewState>({})

  const item = createMemo(() => provider.providers()[props.providerID])
  const name = () => item()?.name ?? props.providerID
  const methods = createMemo<ProviderAuthMethod[]>(() => {
    const fallback = (): ProviderAuthMethod[] => {
      if (props.providerID === "amazon-bedrock") {
        return [
          {
            type: "api",
            label: language.t("provider.connect.bedrock.method.accessKeys"),
            prompts: [
              {
                type: "text",
                key: "secretAccessKey",
                message: language.t("provider.connect.bedrock.secretAccessKey.label"),
                placeholder: language.t("provider.connect.bedrock.secretAccessKey.placeholder"),
              },
              {
                type: "text",
                key: "sessionToken",
                message: language.t("provider.connect.bedrock.sessionToken.label"),
                placeholder: language.t("provider.connect.bedrock.sessionToken.placeholder"),
              },
              {
                type: "text",
                key: "region",
                message: language.t("provider.connect.bedrock.region.label"),
                placeholder: language.t("provider.connect.bedrock.region.placeholder"),
              },
            ],
          },
          { type: "api", label: language.t("provider.connect.bedrock.method.apiKey") },
        ]
      }
      if (props.providerID === "google-vertex") {
        return [
          {
            type: "api",
            label: language.t("provider.connect.vertex.method.serviceAccount"),
            prompts: [
              {
                type: "text",
                key: "project",
                message: language.t("provider.connect.vertex.project.label"),
                placeholder: language.t("provider.connect.vertex.project.placeholder"),
              },
              {
                type: "text",
                key: "location",
                message: language.t("provider.connect.vertex.location.label"),
                placeholder: language.t("provider.connect.vertex.location.placeholder"),
              },
            ],
          },
        ]
      }
      return [{ type: "api", label: language.t("provider.connect.method.apiKey") }]
    }
    const list = provider.authMethods()[props.providerID] ?? fallback()
    if (props.oauthOnly) return list.filter((item) => item.type === "oauth")
    return list
  })
  const method = createMemo(() => {
    const index = state.methodIndex
    return index === undefined ? undefined : methods()[index]
  })
  const bedrockKeys = () =>
    props.providerID === "amazon-bedrock" && method()?.prompts?.some((prompt) => prompt.key === "secretAccessKey")
  const vertexCredentials = () => props.providerID === "google-vertex" && method()?.type === "api"

  function optional(prompt: Prompt) {
    if (bedrockKeys() && prompt.key === "sessionToken") return true
    if (vertexCredentials() && prompt.key === "project") return true
    if (props.providerID === "snowflake-cortex" && prompt.key === "role") return true
    return false
  }

  function promptLabel(prompt: Prompt) {
    if (props.providerID === "azure" && prompt.key === "endpointType") {
      return language.t("provider.connect.azure.endpointType.label")
    }
    if (props.providerID === "azure" && prompt.key === "resourceName") {
      return language.t("provider.connect.azure.resourceName.label")
    }
    if (props.providerID === "azure" && prompt.key === "baseURL") {
      return language.t("provider.connect.azure.baseURL.label")
    }
    return prompt.message
  }

  function promptPlaceholder(prompt: Prompt) {
    if (props.providerID === "azure" && prompt.key === "resourceName") {
      return language.t("provider.connect.azure.resourceName.placeholder")
    }
    if (props.providerID === "azure" && prompt.key === "baseURL") {
      return language.t("provider.connect.azure.baseURL.placeholder")
    }
    if (prompt.type === "text") return prompt.placeholder
    return undefined
  }

  function optionLabel(prompt: Prompt, option: { label: string; value: string; hint?: string }) {
    if (props.providerID === "azure" && prompt.key === "endpointType" && option.value === "resourceName") {
      return language.t("provider.connect.azure.endpointType.resourceName.label")
    }
    if (props.providerID === "azure" && prompt.key === "endpointType" && option.value === "baseURL") {
      return language.t("provider.connect.azure.endpointType.baseURL.label")
    }
    return option.label
  }

  function optionHint(prompt: Prompt, option: { label: string; value: string; hint?: string }) {
    if (props.providerID === "azure" && prompt.key === "endpointType" && option.value === "resourceName") {
      return language.t("provider.connect.azure.endpointType.resourceName.hint")
    }
    if (props.providerID === "azure" && prompt.key === "endpointType" && option.value === "baseURL") {
      return language.t("provider.connect.azure.endpointType.baseURL.hint")
    }
    return option.hint
  }

  function optionText(prompt: Prompt, option: { label: string; value: string; hint?: string }) {
    const label = optionLabel(prompt, option)
    const hint = optionHint(prompt, option)
    return hint ? `${label} (${hint})` : label
  }

  const PromptField: Component<{
    prompt: Prompt
    fields: Record<string, string>
    setField: (key: string, value: string) => void
    invalid?: boolean
    error?: string
  }> = (props) => {
    return (
      <Switch>
        <Match when={props.prompt.type === "text"}>
          <TextField
            type={bedrockKeys() && ["secretAccessKey", "sessionToken"].includes(props.prompt.key) ? "password" : "text"}
            autocomplete="off"
            spellcheck={false}
            label={promptLabel(props.prompt)}
            placeholder={promptPlaceholder(props.prompt)}
            value={props.fields[props.prompt.key] ?? ""}
            onChange={(next) => props.setField(props.prompt.key, next)}
            validationState={props.invalid ? "invalid" : undefined}
            error={props.invalid ? props.error : undefined}
          />
        </Match>
        <Match when={props.prompt.type === "select"}>
          <div style={{ display: "flex", "flex-direction": "column", gap: "4px" }}>
            <label
              style={{
                "font-size": "var(--kilo-font-size-12)",
                "font-weight": "500",
                color: "var(--text-weak-base)",
              }}
            >
              {promptLabel(props.prompt)}
            </label>
            <Select
              options={props.prompt.type === "select" ? props.prompt.options : []}
              current={
                props.prompt.type === "select"
                  ? props.prompt.options.find((item) => item.value === props.fields[props.prompt.key])
                  : undefined
              }
              value={(item) => item.value}
              label={(item) => optionText(props.prompt, item)}
              onSelect={(item) => props.setField(props.prompt.key, item?.value ?? "")}
              variant="secondary"
              size="small"
              triggerVariant="settings"
            />
            <Show when={props.invalid && props.error}>
              <span style={{ "font-size": "var(--kilo-font-size-12)", color: "var(--vscode-errorForeground)" }}>
                {props.error}
              </span>
            </Show>
          </div>
        </Match>
      </Switch>
    )
  }

  const PromptFields: Component<{
    prompts: Prompt[]
    fields: Record<string, string>
    setField: (key: string, value: string) => void
    invalidKey?: string
    error?: string
  }> = (props) => (
    <>
      <For each={props.prompts}>
        {(prompt) => (
          <PromptField
            prompt={prompt}
            fields={props.fields}
            setField={props.setField}
            invalid={props.invalidKey === prompt.key}
            error={props.error}
          />
        )}
      </For>
      <Show when={props.error && !props.invalidKey}>
        <div style={{ color: "var(--vscode-errorForeground)", "font-size": "var(--kilo-font-size-13)" }}>
          {props.error}
        </div>
      </Show>
    </>
  )

  onCleanup(action.dispose)

  onMount(() => {
    if (methods().length !== 1) return
    selectMethod(0)
  })

  function openExternal(url: string) {
    vscode.postMessage({ type: "openExternal", url })
  }

  function reset() {
    action.clear()
    setState({
      methodIndex: undefined,
      authorization: undefined,
      phase: undefined,
      error: undefined,
      field: undefined,
      failed: undefined,
    })
  }

  function back() {
    if (methods().length === 1) {
      dialog.close()
      return
    }
    reset()
  }

  function fail(message: string) {
    const failed = state.authorization?.method === "auto" || state.phase === "authorizing"
    setState({
      ...state,
      phase: undefined,
      error: failed ? undefined : message,
      field: undefined,
      failed: failed ? message : undefined,
    })
  }

  function succeed() {
    showToast({
      variant: "success",
      icon: "circle-check",
      title: language.t("provider.connect.toast.connected.title", { provider: name() }),
      description: language.t("provider.connect.toast.connected.description", { provider: name() }),
    })
    dialog.close()
  }

  function authorize(inputs?: Record<string, string>) {
    const index = state.methodIndex
    if (index === undefined) return

    setState({
      ...state,
      phase: "authorizing",
      error: undefined,
      field: undefined,
      failed: undefined,
    })
    action.send(
      {
        type: "authorizeProviderOAuth",
        providerID: props.providerID,
        method: index,
        inputs,
      },
      {
        onOAuthReady: (message) => {
          setState({
            ...state,
            authorization: message.authorization,
            phase: undefined,
            error: undefined,
            failed: undefined,
          })
        },
        onError: (message) => fail(message.message),
      },
    )
  }

  function selectMethod(index: number) {
    const current = methods()[index]
    action.clear()
    const needsPrompts = current?.type === "oauth" && (current.prompts?.length ?? 0) > 0
    setState({
      methodIndex: index,
      authorization: undefined,
      phase: current?.type === "oauth" ? (needsPrompts ? "prompts" : "authorizing") : undefined,
      error: undefined,
      field: undefined,
      failed: undefined,
    })
    if (current?.type !== "oauth" || needsPrompts) return

    authorize()
  }

  function connect(apiKey: string, metadata?: Record<string, string>) {
    setState({
      ...state,
      phase: "connecting",
      error: undefined,
      field: undefined,
      failed: undefined,
    })
    action.send(
      {
        type: "connectProvider",
        providerID: props.providerID,
        apiKey,
        metadata,
      },
      {
        onConnected: succeed,
        onError: (message) => fail(message.message),
      },
    )
  }

  function complete(code?: string) {
    const index = state.methodIndex
    if (index === undefined) return

    setState({
      ...state,
      phase: "connecting",
      error: undefined,
      field: undefined,
      failed: undefined,
    })
    action.send(
      {
        type: "completeProviderOAuth",
        providerID: props.providerID,
        method: index,
        code,
      },
      {
        onConnected: succeed,
        onError: (message) => fail(message.message),
      },
    )
  }

  const title = () => language.t("provider.connect.title", { provider: name() })

  const MethodSelection: Component = () => {
    return (
      <div class="dialog-confirm-body" style={{ display: "flex", "flex-direction": "column", gap: "12px" }}>
        <div class="provider-connect-body">{language.t("provider.connect.selectMethod", { provider: name() })}</div>
        <div style={{ display: "flex", "flex-direction": "column", gap: "8px" }}>
          <For each={methods()}>
            {(item, index) => (
              <Button variant="secondary" size="large" onClick={() => selectMethod(index())}>
                {item.type === "api" ? item.label || language.t("provider.connect.method.apiKey") : item.label}
              </Button>
            )}
          </For>
        </div>
        <div class="dialog-confirm-actions">
          <Button variant="ghost" size="large" onClick={() => dialog.close()}>
            {language.t("common.cancel")}
          </Button>
        </div>
      </div>
    )
  }

  const ApiView: Component = () => {
    const [value, setValue] = createSignal("")
    const [fields, setFields] = createStore<Record<string, string>>({})
    const prompts = createMemo(() => method()?.prompts?.filter((prompt) => visible(prompt, fields)) ?? [])
    const apiKeyOptional = () => isLocalProviderOptionalApiKey(props.providerID)

    function apiKeyDescription() {
      if (bedrockKeys()) {
        return language.t("provider.connect.bedrock.description")
      }
      if (vertexCredentials()) {
        return language.t("provider.connect.vertex.description")
      }
      if (props.providerID === ATOMIC_CHAT_PROVIDER_KEY) {
        return language.t("provider.connect.atomicChat.description")
      }
      if (apiKeyOptional()) {
        return language.t("provider.connect.apiKey.description.local", { provider: name() })
      }
      return language.t("provider.connect.apiKey.description", { provider: name() })
    }

    function apiKeyLabel() {
      if (bedrockKeys()) {
        return language.t("provider.connect.bedrock.accessKeyId.label")
      }
      if (vertexCredentials()) {
        return language.t("provider.connect.vertex.credentials.label")
      }
      if (apiKeyOptional()) {
        return language.t("provider.connect.apiKey.label.optional", { provider: name() })
      }
      return language.t("provider.connect.apiKey.label", { provider: name() })
    }

    function apiKeyRequired() {
      if (bedrockKeys()) return language.t("provider.connect.bedrock.accessKeyId.required")
      if (vertexCredentials()) return language.t("provider.connect.vertex.credentials.required")
      return language.t("provider.connect.apiKey.required")
    }

    function submit(e: SubmitEvent) {
      e.preventDefault()
      const trimmed = value().trim()
      const apiKey = trimmed || (apiKeyOptional() ? LOCAL_PROVIDER_API_KEY_PLACEHOLDER : "")
      if (!apiKey) {
        setState({ ...state, error: apiKeyRequired(), field: "apiKey" })
        return
      }
      const serviceAccount = (() => {
        if (!vertexCredentials()) return undefined
        try {
          const parsed = JSON.parse(apiKey) as Record<string, unknown>
          if (parsed.type !== "service_account") return undefined
          if (typeof parsed.client_email !== "string" || !parsed.client_email.trim()) return undefined
          if (typeof parsed.private_key !== "string" || !parsed.private_key.trim()) return undefined
          return parsed
        } catch {
          return undefined
        }
      })()
      if (vertexCredentials() && !serviceAccount) {
        setState({ ...state, error: language.t("provider.connect.vertex.credentials.invalid"), field: "apiKey" })
        return
      }
      const metadata: Record<string, string> = {}
      for (const prompt of prompts()) {
        const field = (fields[prompt.key] ?? "").trim()
        if (!field && !optional(prompt)) {
          setState({
            ...state,
            error: language.t("provider.connect.prompt.required", { field: promptLabel(prompt) }),
            field: prompt.key,
          })
          return
        }
        if (!field) continue
        metadata[prompt.key] = field
      }
      if (
        vertexCredentials() &&
        !metadata.project &&
        !(typeof serviceAccount?.project_id === "string" && serviceAccount.project_id.trim())
      ) {
        setState({
          ...state,
          error: language.t("provider.connect.vertex.project.required"),
          field: "project",
        })
        return
      }
      if (bedrockKeys()) metadata.authType = "accessKey"
      if (vertexCredentials()) metadata.authType = "serviceAccount"
      connect(apiKey, Object.keys(metadata).length > 0 ? metadata : undefined)
    }

    return (
      <form
        class="dialog-confirm-body"
        style={{ display: "flex", "flex-direction": "column", gap: "16px" }}
        onSubmit={submit}
      >
        <div class="provider-connect-body">
          <Show when={props.providerID === "fluence"} fallback={apiKeyDescription()}>
            {language.t("provider.connect.fluence.description.prefix")}
            <a
              href="https://inference.fluence.cloud/app/keys"
              onClick={(e) => {
                e.preventDefault()
                e.stopPropagation()
                openExternal("https://inference.fluence.cloud/app/keys")
              }}
              class="provider-connect-byok-link"
            >
              {language.t("provider.connect.fluence.description.keysLink")}
            </a>
            {language.t("provider.connect.fluence.description.middle")}
            <a
              href="https://inference.fluence.cloud/docs"
              onClick={(e) => {
                e.preventDefault()
                e.stopPropagation()
                openExternal("https://inference.fluence.cloud/docs")
              }}
              class="provider-connect-byok-link"
            >
              {language.t("provider.connect.fluence.description.docsLink")}
            </a>
            {language.t("provider.connect.fluence.description.suffix")}
          </Show>
        </div>
        <TextField
          autofocus
          type={vertexCredentials() ? "text" : "password"}
          multiline={vertexCredentials()}
          style={{
            "max-height": vertexCredentials() ? "min(240px, 35vh)" : undefined,
            "overflow-y": vertexCredentials() ? "auto" : undefined,
          }}
          autocomplete="off"
          spellcheck={false}
          label={apiKeyLabel()}
          placeholder={
            bedrockKeys()
              ? language.t("provider.connect.bedrock.accessKeyId.placeholder")
              : vertexCredentials()
                ? language.t("provider.connect.vertex.credentials.placeholder")
                : apiKeyOptional()
                  ? language.t("provider.connect.apiKey.placeholder.optional")
                  : language.t("provider.connect.apiKey.placeholder")
          }
          value={value()}
          onChange={setValue}
          validationState={state.field === "apiKey" ? "invalid" : undefined}
          error={state.field === "apiKey" ? state.error : undefined}
        />
        <PromptFields
          prompts={prompts()}
          fields={fields}
          setField={(key, value) => setFields(key, value)}
          invalidKey={state.field}
          error={state.error}
        />
        <div class="dialog-confirm-actions provider-connect-actions">
          <div class="provider-connect-byok">
            {language.t("provider.connect.kiloGateway.byok.prefix")}
            <a
              href="https://blog.kilo.ai/p/kilo-gateway-now-supports-byok-20-providers"
              onClick={(e) => {
                e.preventDefault()
                e.stopPropagation()
                openExternal("https://blog.kilo.ai/p/kilo-gateway-now-supports-byok-20-providers")
              }}
              class="provider-connect-byok-link"
            >
              {language.t("provider.connect.kiloGateway.byok.link")}
            </a>
            {language.t("provider.connect.kiloGateway.byok.suffix")}
          </div>
          <Button variant="ghost" size="large" type="button" onClick={back}>
            {language.t("common.goBack")}
          </Button>
          <Button variant="primary" size="large" type="submit" disabled={state.phase === "connecting"}>
            {language.t("common.submit")}
          </Button>
        </div>
      </form>
    )
  }

  const OAuthCodeView: Component = () => {
    const [value, setValue] = createSignal("")

    onMount(() => {
      if (!state.authorization?.url) return
      openExternal(state.authorization.url)
    })

    function submit(e: SubmitEvent) {
      e.preventDefault()
      const code = value().trim()
      if (!code) {
        setState({ ...state, error: language.t("provider.connect.oauth.code.required") })
        return
      }
      complete(code)
    }

    return (
      <form
        class="dialog-confirm-body"
        style={{ display: "flex", "flex-direction": "column", gap: "16px" }}
        onSubmit={submit}
      >
        <div class="provider-connect-body">
          {language.t("provider.connect.oauth.code.visit.prefix")}
          <a
            href={state.authorization?.url ?? "#"}
            onClick={(e) => {
              e.preventDefault()
              e.stopPropagation()
              if (!state.authorization?.url) return
              openExternal(state.authorization.url)
            }}
          >
            {language.t("provider.connect.oauth.code.visit.link")}
          </a>
          {language.t("provider.connect.oauth.code.visit.suffix", { provider: name() })}
        </div>
        <TextField
          autofocus
          type="text"
          label={language.t("provider.connect.oauth.code.label", { method: method()?.label ?? "" })}
          placeholder={language.t("provider.connect.oauth.code.placeholder")}
          value={value()}
          onChange={setValue}
          validationState={state.error ? "invalid" : undefined}
          error={state.error}
        />
        <div class="dialog-confirm-actions">
          <Button variant="ghost" size="large" type="button" onClick={back}>
            {language.t("common.goBack")}
          </Button>
          <Button variant="primary" size="large" type="submit" disabled={state.phase === "connecting"}>
            {language.t("common.submit")}
          </Button>
        </div>
      </form>
    )
  }

  const OAuthPromptsView: Component = () => {
    const [fields, setFields] = createStore<Record<string, string>>({})
    const prompts = createMemo(() => method()?.prompts?.filter((prompt) => visible(prompt, fields)) ?? [])

    function submit(e: SubmitEvent) {
      e.preventDefault()
      const inputs: Record<string, string> = {}
      for (const prompt of prompts()) {
        const value = (fields[prompt.key] ?? "").trim()
        if (!value && !optional(prompt)) {
          setState({
            ...state,
            error: language.t("provider.connect.prompt.required", { field: promptLabel(prompt) }),
            field: prompt.key,
          })
          return
        }
        if (!value) continue
        inputs[prompt.key] = value
      }
      authorize(Object.keys(inputs).length > 0 ? inputs : undefined)
    }

    return (
      <form
        class="dialog-confirm-body"
        style={{ display: "flex", "flex-direction": "column", gap: "16px" }}
        onSubmit={submit}
      >
        <PromptFields
          prompts={prompts()}
          fields={fields}
          setField={(key, value) => setFields(key, value)}
          invalidKey={state.field}
          error={state.error}
        />
        <div class="dialog-confirm-actions">
          <Button variant="ghost" size="large" type="button" onClick={back}>
            {language.t("common.goBack")}
          </Button>
          <Button variant="primary" size="large" type="submit">
            {language.t("common.submit")}
          </Button>
        </div>
      </form>
    )
  }

  const OAuthAutoView: Component = () => {
    const code = createMemo(() => {
      const instructions = state.authorization?.instructions
      if (!instructions) return ""
      if (!instructions.includes(":")) return instructions
      return instructions.split(":")[1]?.trim() ?? instructions
    })

    onMount(() => {
      if (state.authorization?.url) openExternal(state.authorization.url)
      complete()
    })

    return (
      <div class="dialog-confirm-body" style={{ display: "flex", "flex-direction": "column", gap: "16px" }}>
        <div class="provider-connect-body">
          {language.t("provider.connect.oauth.auto.visit.prefix")}
          <a
            href={state.authorization?.url ?? "#"}
            onClick={(e) => {
              e.preventDefault()
              e.stopPropagation()
              if (!state.authorization?.url) return
              openExternal(state.authorization.url)
            }}
          >
            {language.t("provider.connect.oauth.auto.visit.link")}
          </a>
          {language.t("provider.connect.oauth.auto.visit.suffix", { provider: name() })}
        </div>
        <Show when={code()}>
          <div>
            <div class="provider-connect-code-label">{language.t("provider.connect.oauth.auto.confirmationCode")}</div>
            <div class="provider-connect-code">{code()}</div>
          </div>
        </Show>
        <div class="provider-connect-status">
          <Spinner />
          <span>
            {state.error
              ? language.t("provider.connect.status.failed", { error: state.error })
              : language.t("provider.connect.status.waiting")}
          </span>
        </div>
        <div class="dialog-confirm-actions">
          <Button variant="ghost" size="large" type="button" onClick={() => dialog.close()}>
            {language.t("common.cancel")}
          </Button>
        </div>
      </div>
    )
  }

  return (
    <Dialog title={title()} fit>
      <Switch>
        <Match when={state.methodIndex === undefined}>
          <MethodSelection />
        </Match>
        <Match when={state.phase === "prompts"}>
          <OAuthPromptsView />
        </Match>
        <Match when={state.phase === "authorizing"}>
          <div class="dialog-confirm-body">
            <div class="provider-connect-status">
              <Spinner />
              <span>{language.t("provider.connect.status.inProgress")}</span>
            </div>
          </div>
        </Match>
        <Match when={state.failed}>
          <div class="dialog-confirm-body" style={{ display: "flex", "flex-direction": "column", gap: "16px" }}>
            <div>{formatError(state.failed, language.t("common.requestFailed"))}</div>
            <div class="dialog-confirm-actions">
              <Button variant="ghost" size="large" onClick={back}>
                {language.t("common.goBack")}
              </Button>
            </div>
          </div>
        </Match>
        <Match when={method()?.type === "api"}>
          <ApiView />
        </Match>
        <Match when={state.authorization?.method === "code"}>
          <OAuthCodeView />
        </Match>
        <Match when={state.authorization?.method === "auto"}>
          <OAuthAutoView />
        </Match>
        <Match when={true}>
          <div class="dialog-confirm-body" style={{ display: "flex", "flex-direction": "column", gap: "16px" }}>
            <div>{formatError(state.error ?? state.failed, language.t("common.requestFailed"))}</div>
            <div class="dialog-confirm-actions">
              <Button variant="ghost" size="large" onClick={back}>
                {language.t("common.goBack")}
              </Button>
            </div>
          </div>
        </Match>
      </Switch>
    </Dialog>
  )
}

export default ProviderConnectDialog
