/** @jsxImportSource solid-js */
/**
 * StoryProviders — wraps composite stories with all required contexts.
 *
 * Instead of instantiating the full VSCodeProvider → ServerProvider → SessionProvider
 * chain (which requires a real extension host / SSE connection), we provide mock
 * context values directly. Where a real provider is safe to instantiate without an
 * extension host (VSCodeProvider, ServerProvider, ProviderProvider), we use the real
 * thing so components that call useVSCode()/useServer()/useProvider()/useIndexing()
 * don't throw.
 */

import { createSignal, createMemo, type ParentComponent } from "solid-js"
import { VSCodeProvider } from "../context/vscode"
import { ServerProvider } from "../context/server"
import { FeedbackProvider } from "../context/feedback"
import { ProviderContext } from "../context/provider"
import { flattenModels, findModel as _findModel } from "../context/provider-utils"
import { ConfigProvider, ConfigContext } from "../context/config"
import { DisplayProvider } from "../context/display"
import { DataProvider, type OpenDiffFn, type OpenFileFn } from "@kilocode/kilo-ui/context/data"
import { DiffComponentProvider } from "@kilocode/kilo-ui/context/diff"
import { CodeComponentProvider } from "@kilocode/kilo-ui/context/code"
import { FileComponentProvider } from "@kilocode/kilo-ui/context/file"
import { DialogProvider } from "@kilocode/kilo-ui/context/dialog"
import { MarkedProvider } from "@kilocode/kilo-ui/context/marked"
import { I18nProvider, pluralCategory, pluralKey } from "@kilocode/kilo-ui/context"
import type { UiI18nPluralKey } from "@kilocode/kilo-ui/context"
import { Diff } from "@kilocode/kilo-ui/diff"
import { Code } from "@kilocode/kilo-ui/code"
import { File } from "@kilocode/kilo-ui/file"
import { SessionContext } from "../context/session"
import { createQuestionDraft } from "../context/question-drafts"
import { NotificationsContext } from "../context/notifications"
import { LanguageContext } from "../context/language"
import { IndexingProvider } from "../context/indexing"
import { KiloEmbeddingModelsProvider } from "../context/kilo-embedding-models"
import { MemoryProvider } from "../context/memory"
import { TranscriptSearchProvider } from "../context/transcript-search"
import { dict as uiEn } from "@kilocode/kilo-ui/i18n/en"
import { dict as appEn } from "../i18n/en"
import { dict as amEn } from "../../agent-manager/i18n/en"
import { dict as kiloEn } from "@kilocode/kilo-i18n/en"
import { hasIndexingPlugin } from "@kilocode/kilo-indexing/detect"
import { resolveTemplate } from "../context/language-utils"
import type {
  Config,
  FeatureFlags,
  KilocodeNotification,
  PermissionRequest,
  ProviderAuthState,
  SessionCloseReason,
  QuestionRequest,
  SuggestionRequest,
} from "../types/messages"

type PluginSpec = string | [string, Record<string, unknown>]

// Merged English dictionary (same merge order as the real LanguageProvider)
const dict: Record<string, string> = { ...appEn, ...amEn, ...uiEn, ...kiloEn }

/** Story-local translator. Usable outside the provider tree, unlike useLanguage. */
export function t(key: string, params?: Record<string, string | number | boolean | undefined>) {
  return resolveTemplate(dict[key] ?? key, params)
}

const plural = (key: UiI18nPluralKey, count: number, params?: Record<string, string | number | boolean>) =>
  t(pluralKey(key, pluralCategory("en", count)), { ...params, count })

// ---------------------------------------------------------------------------
// Default mock data (empty session)
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Mock providers — pre-loaded Kilo Gateway model for stories
// ---------------------------------------------------------------------------

const MOCK_PROVIDERS = {
  kilo: {
    id: "kilo",
    name: "Kilo",
    env: [] as string[],
    models: {
      "anthropic/claude-sonnet-4-6": {
        id: "anthropic/claude-sonnet-4-6",
        name: "Anthropic: Claude Sonnet 4.6",
        inputPrice: 0.003,
        outputPrice: 0.015,
        limit: { context: 200000, output: 8192 },
        variants: {
          low: { reasoningEffort: "low" },
          medium: { reasoningEffort: "medium" },
          high: { reasoningEffort: "high" },
        },
      },
    },
  },
}

const MOCK_MODELS = flattenModels(MOCK_PROVIDERS as any)

/** A synchronous mock ProviderContext — provides models without waiting for a postMessage round-trip. */
const MockProviderProvider: ParentComponent<{ kiloAuth?: boolean; training?: boolean; loadFailed?: boolean }> = (
  props,
) => {
  const models = createMemo(() =>
    MOCK_MODELS.map((model) => ({
      ...model,
      mayTrainOnYourPrompts: props.training === true,
    })),
  )
  const value = {
    providers: () => MOCK_PROVIDERS as any,
    connected: () => ["kilo"],
    defaults: () => ({}),
    organizationId: () => null,
    ready: () => true,
    loading: () => false,
    defaultSelection: () => ({ providerID: "kilo", modelID: "anthropic/claude-sonnet-4-6" }),
    models,
    findModel: (sel: any) => _findModel(models(), sel),
    authMethods: () => ({}),
    authStates: () => (props.kiloAuth ? { kilo: "oauth" } : {}) as Record<string, ProviderAuthState>,
    isModelValid: () => true,
    kiloUnavailable: () => false,
    failures: () => [],
    loadFailed: () => props.loadFailed === true,
    trackDialog: () => {},
  }
  return <ProviderContext.Provider value={value}>{props.children}</ProviderContext.Provider>
}

/** @deprecated use MockProviderProvider; kept for callers that still call dispatchMockProviders */
function dispatchMockProviders() {}

export const defaultMockData = {
  session: [],
  session_status: {},
  session_diff: {},
  message: {} as Record<string, any[]>,
  part: {} as Record<string, any[]>,
  permission: {} as Record<string, any[]>,
  question: {},
  provider: { all: new Map(), connected: [], default: {} },
}

// ---------------------------------------------------------------------------
// Mock NotificationsContext value
// ---------------------------------------------------------------------------

function noop() {}

function mockNotificationsValue(items: KilocodeNotification[] = []) {
  return {
    notifications: () => items,
    filteredNotifications: () => items,
    dismiss: noop,
  }
}

// ---------------------------------------------------------------------------
// Mock SessionContext value — only the subset used by components
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

function merge(target: Record<string, unknown>, source: Record<string, unknown>) {
  const result: Record<string, unknown> = { ...target }
  for (const [key, value] of Object.entries(source)) {
    const prev = result[key]
    if (isRecord(value) && isRecord(prev)) {
      result[key] = merge(prev, value)
      continue
    }
    result[key] = value
  }
  return result
}

export function mockSessionValue(overrides?: {
  id?: string
  permissions?: PermissionRequest[]
  questions?: QuestionRequest[]
  suggestions?: SuggestionRequest[]
  status?: string
  closeReason?: SessionCloseReason
}) {
  const id = overrides?.id ?? "story-session-001"
  const permissions = overrides?.permissions ?? []
  const qs = overrides?.questions ?? []
  const suggestions = overrides?.suggestions ?? []
  const status = (overrides?.status ?? "idle") as "idle" | "busy"

  return {
    currentSessionID: () => id,
    currentSession: () => ({
      id,
      title: "Story session",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }),
    setCurrentSessionID: noop,
    sessions: () => [],
    status: () => status,
    statusInfo: () => ({ type: status }),
    closeReason: () => overrides?.closeReason,
    statusText: () => (status === "idle" ? undefined : "Thinking…"),
    busyTiming: () => (status === "busy" ? { active: 2000, since: Date.now() } : undefined),
    loading: () => false,
    loadingOlderMessages: () => false,
    hasOlderMessages: () => false,
    submitting: () => false,
    canResume: () => false,
    resume: noop,
    draftSessionID: () => undefined,
    setDraftSessionID: noop,
    userClearedSession: () => false,
    messageMutation: () => undefined,
    messages: () => [],
    visibleMessages: () => [],
    userMessages: () => [],
    allMessages: () => ({}),
    allParts: () => ({}),
    allStatusMap: () => ({}),
    getParts: () => [],
    getSessionToolParts: () => [],
    getSessionToolCount: () => 0,
    dismissedBackgroundJobs: () => new Set<string>(),
    dismissBackgroundJobs: noop,
    isErrorHidden: () => false,
    hydrateParts: noop,
    todos: () => [],
    permissions: () => permissions,
    respondingPermissions: () => new Set<string>(),
    questions: () => qs,
    questionDraft: createQuestionDraft,
    questionErrors: () => new Set<string>(),
    suggestions: () => suggestions,
    suggestionErrors: () => new Set<string>(),
    respondingSuggestions: () => new Set<string>(),
    scopedPermissions: (sid?: string) => (sid ? permissions.filter((p) => p.sessionID === sid) : permissions),
    scopedQuestions: (sid?: string) => (sid ? qs.filter((q) => q.sessionID === sid) : qs),
    scopedSuggestions: (sid?: string) => (sid ? suggestions.filter((item) => item.sessionID === sid) : suggestions),
    selected: () => ({ providerID: "kilo", modelID: "anthropic/claude-sonnet-4-6" }),
    modelForAgent: () => ({ providerID: "kilo", modelID: "anthropic/claude-sonnet-4-6" }),
    selectModel: noop,
    trackScopes: () => noop,
    costBreakdown: () => [],
    showsUsageCosts: () => false,
    contextUsage: () => undefined,
    modelUsage: () => undefined,
    agents: () => [{ name: "code", description: "Code mode", mode: "primary" as const }],
    allAgents: () => [{ name: "code", description: "Code mode", mode: "primary" as const }],
    skills: () => [],
    refreshSkills: noop,
    removeSkill: noop,
    removeAgent: noop,
    removeMcp: noop,
    mcpStatus: () => ({}),
    mcpLoading: () => null,
    connectMcp: noop,
    disconnectMcp: noop,
    mcpAuth: () => ({ needsAuth: [], busy: [] }),
    mcpRemoving: () => [],
    signInMcp: noop,
    cancelMcpSignIn: noop,
    resetMcpAuth: noop,
    mcpAuthResult: () => undefined,
    mcpBundles: () => [],
    refreshMcpBundles: noop,
    selectedAgent: () => "code",
    selectAgent: noop,
    getSessionAgent: () => "code",
    setSessionModel: noop,
    setSessionAgent: noop,
    setSessionVariant: noop,
    revert: () => undefined,
    revertedCount: () => 0,
    summary: () => undefined,
    worktreeStats: () => undefined,
    revertSession: noop,
    unrevertSession: noop,
    favoriteModels: () => [],
    recentModels: () => [],
    modelUsageHistory: () => ({}),
    toggleFavorite: noop,
    variantList: () => [],
    currentVariant: () => undefined,
    variantForAgent: () => undefined,
    variantPreference: () => undefined,
    selectVariant: noop,
    sendMessage: () => true,
    sendCommand: () => true,
    abort: noop,
    compact: noop,
    respondToPermission: noop,
    replyToQuestion: noop,
    rejectQuestion: noop,
    closeQuestion: noop,
    acceptSuggestion: noop,
    dismissSuggestion: noop,
    createSession: noop,
    clearCurrentSession: noop,
    loadSessions: noop,
    loadMoreSessions: noop,
    sessionsHasMore: () => false,
    keepSessions: () => noop,
    sessionsLoadingMore: () => false,
    loadOlderMessages: () => false,
    selectSession: noop,
    // MessageList reads both on mount: `scrollBottomID` must be an accessor
    // because it is passed to `on(...)`. Omitting it throws and takes down
    // every chat story in the visual regression suite.
    scrollBottomID: () => undefined,
    consumeScrollBottom: () => false,
    deleteSession: noop,
    renameSession: noop,
    syncSession: noop,
    exportSessionTranscript: noop,
    cloudPreviewId: () => null,
    selectCloudSession: noop,
  }
}

// ---------------------------------------------------------------------------
// StoryProviders component
// ---------------------------------------------------------------------------

interface StoryProvidersProps {
  data?: any
  permissions?: PermissionRequest[]
  questions?: QuestionRequest[]
  suggestions?: SuggestionRequest[]
  notifications?: KilocodeNotification[]
  status?: string
  sessionID?: string
  /** When provided, injects a mock ConfigContext with this config instead of the real ConfigProvider. */
  config?: Config
  features?: Partial<FeatureFlags>
  globalConfig?: Config
  projectConfig?: Config
  workspaceConfig?: Config
  onConfigChange?: (config: Config) => void
  onGlobalConfigChange?: (config: Config) => void
  onProjectConfigChange?: (config: Config) => void
  onOpenDiff?: OpenDiffFn
  onOpenFile?: OpenFileFn
  kiloAuth?: boolean
  training?: boolean
  /** When true, the mock provider context reports a failed provider read for this project. */
  loadFailed?: boolean
  /** When true, renders children without the default 12px padding wrapper */
  noPadding?: boolean
}

/** Wraps children with either a mock ConfigContext (when config prop is given) or the real ConfigProvider. */
const ConfigWrapper: ParentComponent<{
  config?: Config
  features?: Partial<FeatureFlags>
  globalConfig?: Config
  projectConfig?: Config
  workspaceConfig?: Config
  onConfigChange?: (config: Config) => void
  onGlobalConfigChange?: (config: Config) => void
  onProjectConfigChange?: (config: Config) => void
}> = (props) => {
  if (props.config) {
    const scoped = props.globalConfig !== undefined || props.projectConfig !== undefined
    const [cfg, setCfg] = createSignal(props.config)
    const [global, setGlobal] = createSignal(props.globalConfig ?? props.config)
    const [project, setProject] = createSignal(props.projectConfig ?? props.config)
    // An unscoped story has no workspace layer of its own, so it stays empty and
    // no saved rule is presented as revocable.
    const [workspace, setWorkspace] = createSignal(props.workspaceConfig ?? {})
    const [settings, setSettings] = createSignal<Record<string, unknown>>({})
    const [dirty, setDirty] = createSignal(false)
    const features = createMemo(() => {
      const config = cfg() as Config & {
        plugin?: readonly PluginSpec[] | null
      }

      return {
        indexing: props.features?.indexing ?? hasIndexingPlugin(config.plugin ?? []),
        sandboxControls: props.features?.sandboxControls ?? false,
        backgroundSubagents: props.features?.backgroundSubagents ?? false,
        speechToText: props.features?.speechToText ?? true,
      }
    })

    const value = {
      config: createMemo(() => cfg()),
      globalConfig: createMemo(() => (scoped ? global() : cfg())),
      mergedGlobalConfig: createMemo(() => (scoped ? global() : cfg())),
      homeDir: () => undefined,
      globalDraft: () => ({}),
      projectConfig: createMemo(() => (scoped ? project() : cfg())),
      // The workspace layer is its own scope: never fall back to the effective
      // config, or a saved rule would look workspace-supplied.
      workspaceConfig: createMemo(() => workspace()),
      collections: () => ({}),
      settings,
      shortcuts: () => ({ bindings: {}, selection: false }),
      features,
      loading: () => false,
      isDirty: dirty,
      saving: () => false,
      saveError: () => null,
      clearSaveError: noop,
      updateConfig: (partial: Partial<Config>) => {
        setCfg((prev) => {
          const next = merge(prev as Record<string, unknown>, partial as Record<string, unknown>) as Config
          props.onConfigChange?.(next)
          return next
        })
        setDirty(true)
      },
      updateGlobalConfig: (partial: Partial<Config>) => {
        const update = (prev: Config) => {
          const next = merge(prev as Record<string, unknown>, partial as Record<string, unknown>) as Config
          props.onGlobalConfigChange?.(next)
          props.onConfigChange?.(next)
          return next
        }
        if (scoped) setGlobal(update)
        if (!scoped) setCfg(update)
        setDirty(true)
      },
      updateProjectConfig: (partial: Partial<Config>) => {
        const update = (prev: Config) => {
          const next = merge(prev as Record<string, unknown>, partial as Record<string, unknown>) as Config
          props.onProjectConfigChange?.(next)
          props.onConfigChange?.(next)
          return next
        }
        if (scoped) setProject(update)
        if (!scoped) setCfg(update)
        setDirty(true)
      },
      updateSetting: (key: string, value: unknown) => {
        setSettings((prev) => ({ ...prev, [key]: value }))
        setDirty(true)
      },
      applySetting: (key: string, value: unknown, _writeKey?: string) => {
        setSettings((prev) => ({ ...prev, [key]: value }))
      },
      saveConfig: () => setDirty(false),
      discardConfig: () => setDirty(false),
    }
    return <ConfigContext.Provider value={value}>{props.children}</ConfigContext.Provider>
  }
  return <ConfigProvider>{props.children}</ConfigProvider>
}

export const StoryProviders: ParentComponent<StoryProvidersProps> = (props) => {
  const data = () => props.data ?? defaultMockData
  const session = mockSessionValue({
    id: props.sessionID,
    permissions: props.permissions,
    questions: props.questions,
    suggestions: props.suggestions,
    status: props.status,
  })
  const notifications = mockNotificationsValue(props.notifications)
  const [locale] = createSignal<"en">("en")
  return (
    <VSCodeProvider>
      <ServerProvider>
        <FeedbackProvider>
          <ConfigWrapper
            config={props.config}
            features={props.features}
            globalConfig={props.globalConfig}
            projectConfig={props.projectConfig}
            workspaceConfig={props.workspaceConfig}
            onConfigChange={props.onConfigChange}
            onGlobalConfigChange={props.onGlobalConfigChange}
            onProjectConfigChange={props.onProjectConfigChange}
          >
            <DisplayProvider>
              <MockProviderProvider kiloAuth={props.kiloAuth} training={props.training} loadFailed={props.loadFailed}>
                <DialogProvider>
                  <LanguageContext.Provider
                    value={{
                      locale,
                      setLocale: noop,
                      userOverride: () => "" as any,
                      t,
                    }}
                  >
                    <I18nProvider value={{ locale: () => "en", t, plural }}>
                      <NotificationsContext.Provider value={notifications}>
                        <SessionContext.Provider value={session as any}>
                          <MemoryProvider>
                            <IndexingProvider>
                              <KiloEmbeddingModelsProvider>
                                <DataProvider
                                  data={data()}
                                  directory="/project/"
                                  onOpenDiff={props.onOpenDiff}
                                  onOpenFile={props.onOpenFile}
                                >
                                  <DiffComponentProvider component={Diff}>
                                    <CodeComponentProvider component={Code}>
                                      <FileComponentProvider component={File}>
                                        <MarkedProvider>
                                          <TranscriptSearchProvider>
                                            {props.noPadding ? (
                                              props.children
                                            ) : (
                                              <div style={{ padding: "12px" }}>{props.children}</div>
                                            )}
                                          </TranscriptSearchProvider>
                                        </MarkedProvider>
                                      </FileComponentProvider>
                                    </CodeComponentProvider>
                                  </DiffComponentProvider>
                                </DataProvider>
                              </KiloEmbeddingModelsProvider>
                            </IndexingProvider>
                          </MemoryProvider>
                        </SessionContext.Provider>
                      </NotificationsContext.Provider>
                    </I18nProvider>
                  </LanguageContext.Provider>
                </DialogProvider>
              </MockProviderProvider>
            </DisplayProvider>
          </ConfigWrapper>
        </FeedbackProvider>
      </ServerProvider>
    </VSCodeProvider>
  )
}
