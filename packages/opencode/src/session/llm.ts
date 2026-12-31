import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { llmClient } from "@opencode-ai/core/effect/app-node-platform"
import { PermissionV1 } from "@opencode-ai/core/v1/permission"
import { Provider } from "@/provider/provider"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { serviceUse } from "@opencode-ai/core/effect/service-use"
import { Log } from "@opencode-ai/core/util/log" // kilocode_change
import { Context, Effect, Layer } from "effect"
import * as Stream from "effect/Stream"
import { streamText, wrapLanguageModel, type ModelMessage, type Tool } from "ai"
import type { LLMEvent } from "@opencode-ai/llm"
import { LLMClient } from "@opencode-ai/llm/route"
import type { LLMClientService } from "@opencode-ai/llm/route"
import { GitLabWorkflowLanguageModel } from "gitlab-ai-provider"
import { ProviderTransform } from "@/provider/transform"
import { Config } from "@/config/config"
import type { Agent } from "@/agent/agent"
import type { MessageV2 } from "./message-v2"
import { usable } from "./overflow" // kilocode_change
import { Plugin } from "@/plugin"
import { Permission } from "@/permission"
import { EventV2Bridge } from "@/event-v2-bridge"
import { EventV2 } from "@opencode-ai/core/event"
// kilocode_change start - workflow tool calls resolve their permission through the shared map
// import { Wildcard } from "@/util/wildcard"
// kilocode_change end
import { SessionID } from "@/session/schema"
import { Auth } from "@/auth"
// kilocode_change start
import { InstanceState } from "@/effect/instance-state"
import { KiloSession } from "@/kilocode/session"
import { KiloLLM } from "@/kilocode/session/llm"
import { KiloWorkflowTools } from "@/kilocode/session/workflow-tools"
import { KiloSessionOverflow } from "@/kilocode/session/overflow"
import { KiloToolSchema } from "@/kilocode/session/tool-schema"
import { KiloMessageDiagnostics } from "@/kilocode/session/message-diagnostics"
import { SessionExport } from "@/kilocode/session-export"
import { getActiveOrg } from "@/kilocode/session-export/eligibility"
import { normalizeUsageForExport, observeFullStreamForExport } from "@/kilocode/session-export/llm"
import { KiloCustomRouter } from "@/kilocode/auto-routing/router"
import { openaiMessages, openaiTools } from "@/kilocode/auto-routing/messages"
import { token } from "@/kilocode/provider/catalog"
import { KiloRoutedModel } from "@/kilocode/session/routed-model"
import * as ManagedInference from "@/kilocode/provider/managed-inference"
import * as UtsGateway from "@/kilocode/provider/uts-gateway"
import { operation as accountOperation } from "@/kilocode/auto-routing/client"
import { ModelsDev } from "@/provider/models"
import { Identity } from "@kilocode/kilo-telemetry"
// kilocode_change end
import { EffectBridge } from "@/effect/bridge"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { LLMAISDK } from "./llm/ai-sdk"
import { LLMNativeRuntime } from "./llm/native-runtime"
import { LLMRequestPrep } from "./llm/request"

const log = Log.create({ service: "llm" }) // kilocode_change

export const OUTPUT_TOKEN_MAX = ProviderTransform.OUTPUT_TOKEN_MAX

export type StreamInput = {
  user: SessionV1.User
  sessionID: string
  parentSessionID?: string
  model: Provider.Model
  agent: Agent.Info
  permission?: PermissionV1.Ruleset
  system: string[]
  messages: ModelMessage[]
  small?: boolean
  tools: Record<string, Tool>
  retries?: number
  toolChoice?: "auto" | "required" | "none"
  preflight?: boolean // kilocode_change - enable proactive threshold compaction for normal session turns
  reportedContextTokens?: number // kilocode_change - provider-reported context size from the last finished turn, source of truth for the output cap
}

export type StreamRequest = StreamInput & {
  abort: AbortSignal
}

export interface Interface {
  readonly stream: (input: StreamInput) => Stream.Stream<LLMEvent, unknown>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/LLM") {}

export const use = serviceUse(Service)

const live: Layer.Layer<
  Service,
  never,
  | Auth.Service
  | Config.Service
  | Provider.Service
  | ModelsDev.Service // kilocode_change
  | Plugin.Service
  | Permission.Service
  | EventV2Bridge.Service
  | LLMClientService
  | RuntimeFlags.Service
> = Layer.effect(
  Service,
  Effect.gen(function* () {
    const auth = yield* Auth.Service
    const config = yield* Config.Service
    const provider = yield* Provider.Service
    const plugin = yield* Plugin.Service
    const perm = yield* Permission.Service
    const events = yield* EventV2Bridge.Service
    const llmClient = yield* LLMClient.Service
    const flags = yield* RuntimeFlags.Service

    // kilocode_change start - ADR 0005: a custom auto router that this CLI can
    // serve asks the routing worker for a decision and dispatches it itself.
    const models = yield* ModelsDev.Service
    const checkInference = ManagedInference.check(auth, config)
    const route = Effect.fn("LLM.route")(function* (input: StreamInput) {
      if (!KiloCustomRouter.isCustomRouter({ providerID: input.model.providerID, modelID: input.model.id })) {
        return undefined
      }
      const item = yield* provider.getProvider(input.model.providerID)
      const info = yield* auth.get(input.model.providerID)
      const key = token(item?.options, info)
      const account = yield* Effect.tryPromise({
        try: () => accountOperation(),
        catch: (error) => error,
      })
      // The selected model's catalog stamp must still belong to the account this operation captured.
      const verified = UtsGateway.modelVersion(input.model)
      if (verified === undefined || verified !== account.version)
        throw new Error("The Kilo account changed while this router was selected. Select the model again.")
      const org = account.organizationId
      if (org)
        throw new Error(
          "Custom auto routers are available in Personal mode. Clear the selected organization and select the model again.",
        )
      const choice = input.model.api.id
      const credential = ManagedInference.router(key, org)
      const verify = ManagedInference.verify(models, choice)
      const scope = yield* checkInference({
        credential,
        scope: ManagedInference.selected.get(input.model),
        verify,
      })
      const providers = yield* provider.list()
      const machineId = yield* Effect.promise(() => Identity.getMachineId().catch(() => undefined))
      const bridge = yield* EffectBridge.make()
      const pick = yield* Effect.tryPromise(async () =>
        KiloCustomRouter.resolve({
          modelID: input.model.id,
          messages: openaiMessages(input.messages),
          tools: await openaiTools(input.tools),
          sessionID: input.sessionID,
          requestID: input.user.id,
          mode: input.agent.name,
          machineId,
          token: key,
          account: account.version,
          organizationId: org,
          providers,
          fetch: account.fetch,
          beforeDecide: () => bridge.promise(checkInference({ credential, scope, verify })),
        }),
      ).pipe(Effect.mapError((error) => error.cause))
      if (!pick) return undefined
      const target = KiloCustomRouter.routedModel({ pick, base: input.model, providers })
      if (!target) throw new Error(KiloCustomRouter.errorMessage("custom_router_unavailable", input.model.id))
      const model = { ...target }
      UtsGateway.recordModel(model, verified)
      ManagedInference.routed.set(model, { scope, choice })
      return { model, variant: pick.variant }
    })
    // kilocode_change end

    const run = Effect.fn("LLM.run")(function* (input: StreamRequest) {
      const l = log.clone().tag("providerID", input.model.providerID).tag("modelID", input.model.id) // kilocode_change
      // kilocode_change start - a stale Kilo selection may no longer have a provider in the current picker
      if (input.model.providerID === "kilo") {
        const route = ManagedInference.routed.get(input.model)
        yield* checkInference({
          scope: route?.scope ?? ManagedInference.selected.get(input.model),
          verify: ManagedInference.verify(models, route?.choice ?? input.model.api.id),
        })
      }
      // kilocode_change end
      yield* Effect.logInfo("stream", {
        providerID: input.model.providerID,
        modelID: input.model.id,
        "session.id": input.sessionID,
        small: (input.small ?? false).toString(),
        agent: input.agent.name,
        mode: input.agent.mode,
      })

      const [language, cfg, item, info] = yield* Effect.all(
        [
          provider.getLanguage(input.model),
          config.get(),
          provider.getProvider(input.model.providerID),
          auth.get(input.model.providerID),
        ],
        { concurrency: "unbounded" },
      )
      const isWorkflow = language instanceof GitLabWorkflowLanguageModel
      const base = yield* LLMRequestPrep.prepare({
        ...input,
        provider: item,
        auth: info,
        plugin,
        flags,
        isWorkflow,
      })

      // kilocode_change start - compact at the configured threshold before contacting the provider
      const tools = yield* Effect.promise(() => KiloToolSchema.sanitize(base.tools))
      const isOpenaiOauth = item.id === "openai" && info?.type === "oauth"
      const estimated: ModelMessage[] =
        isOpenaiOauth || isWorkflow
          ? [
              {
                role: "system",
                content: isOpenaiOauth ? String(base.params.options.instructions ?? "") : base.system.join("\n"),
              },
              ...base.messages,
            ]
          : base.messages
      const preflight = input.preflight === true && KiloSessionOverflow.enabled({ cfg, model: input.model })
      const cap = KiloLLM.needsEstimate({ model: input.model, configured: base.params.maxOutputTokens })
      const usage = cap || preflight ? KiloSessionOverflow.measure({ messages: estimated, tools }) : undefined
      const maxOutputTokens = KiloLLM.capOutputTokens({
        model: input.model,
        messages: estimated,
        tools,
        configured: base.params.maxOutputTokens,
        usage,
        reported: input.reportedContextTokens,
      })
      if (
        preflight &&
        usage &&
        KiloSessionOverflow.shouldCompact({
          cfg,
          model: input.model,
          usable: usable({ cfg, model: input.model, outputTokenMax: flags.outputTokenMax }), // kilocode_change
          tokens: usage.normalized,
          tail: usage.tail,
          overhead: usage.overhead,
          continuation: usage.continuation,
          reported: input.reportedContextTokens,
        })
      ) {
        return yield* Effect.fail(new KiloSessionOverflow.PreflightError())
      }
      const prepared = { ...base, tools, params: { ...base.params, maxOutputTokens } }
      // kilocode_change end

      // Wire up toolExecutor for DWS workflow models so that tool calls
      // from the workflow service are executed via opencode's tool system
      // and results sent back over the WebSocket.
      const bridge = yield* EffectBridge.make()
      if (language instanceof GitLabWorkflowLanguageModel) {
        const workflowModel = language as GitLabWorkflowLanguageModel & {
          sessionID?: string
          sessionPreapprovedTools?: string[]
          approvalHandler?: (approvalTools: { name: string; args: string }[]) => Promise<{ approved: boolean }>
        }
        workflowModel.sessionID = input.sessionID
        workflowModel.systemPrompt = prepared.system.join("\n")
        // kilocode_change start - apply the session ruleset to workflow tool calls before dispatch.
        // Agent rules are merged last so they win over inherited session denies (last-match-wins).
        const ruleset = Permission.merge(input.permission ?? [], input.agent.permission ?? [])
        const gate = KiloWorkflowTools.gate({ tools: prepared.tools, ruleset })
        // kilocode_change end
        workflowModel.toolExecutor = async (toolName, argsJson, _requestID) => {
          // kilocode_change start
          const refusal = gate.refuse(toolName)
          if (refusal) {
            return { result: "", error: refusal }
          }
          const t = prepared.tools[toolName]
          // kilocode_change end
          try {
            const result = await t.execute!(JSON.parse(argsJson), {
              toolCallId: _requestID,
              messages: input.messages,
              abortSignal: input.abort,
            })
            const output = typeof result === "string" ? result : (result?.output ?? JSON.stringify(result))
            return {
              result: output,
              metadata: typeof result === "object" ? result?.metadata : undefined,
              title: typeof result === "object" ? result?.title : undefined,
            }
          } catch (e: any) {
            return { result: "", error: e.message ?? String(e) }
          }
        }

        // kilocode_change start - the gate decides which tools need no prompt: a whole-tool
        // deny or ask withholds the tool, and a path-scoped rule leaves it to the tool's own check
        workflowModel.sessionPreapprovedTools = gate.preapproved
        // kilocode_change end

        const approvedToolsForSession = new Set<string>()
        workflowModel.approvalHandler = bridge.bind(async (approvalTools) => {
          const uniqueNames = [...new Set(approvalTools.map((t: { name: string }) => t.name))] as string[]
          // Auto-approve tools that were already approved in this session
          // (prevents infinite approval loops for server-side MCP tools)
          if (uniqueNames.every((name) => approvedToolsForSession.has(name))) {
            return { approved: true }
          }

          const id = PermissionV1.ID.ascending()
          let unsub: EventV2.Unsubscribe | undefined
          try {
            unsub = await bridge.promise(
              events.listen((event) => {
                if (event.type !== Permission.Event.Replied.type) return Effect.void
                const data = event.data as EventV2.Data<typeof Permission.Event.Replied>
                if (data.requestID !== id) return Effect.void
                void data.reply
                return Effect.void
              }),
            )
            const toolPatterns = approvalTools.map((t: { name: string; args: string }) => {
              try {
                const parsed = JSON.parse(t.args) as Record<string, unknown>
                const title = (parsed?.title ?? parsed?.name ?? "") as string
                return title ? `${t.name}: ${title}` : t.name
              } catch {
                return t.name
              }
            })
            const uniquePatterns = [...new Set(toolPatterns)] as string[]
            await bridge.promise(
              perm.ask({
                id,
                sessionID: SessionID.make(input.sessionID),
                permission: "workflow_tool_approval",
                patterns: uniquePatterns,
                metadata: { tools: approvalTools },
                always: uniquePatterns,
                ruleset: [],
              }),
            )
            for (const name of uniqueNames) approvedToolsForSession.add(name)
            workflowModel.sessionPreapprovedTools = [...(workflowModel.sessionPreapprovedTools ?? []), ...uniqueNames]
            return { approved: true }
          } catch {
            return { approved: false }
          } finally {
            if (unsub) await bridge.promise(unsub)
          }
        })
      }

      const instance = yield* InstanceState.context
      // kilocode_change start - capture eligible session export request start
      const isKilo = input.model.api.npm === "@kilocode/kilo-gateway"
      const exporting = SessionExport.enabled
      const org = yield* exporting && isKilo && input.model.isFree === true
        ? Effect.promise(() => getActiveOrg())
        : Effect.succeed({ type: "unknown" as const })
      const started = Date.now()
      const parent = input.parentSessionID ?? KiloSession.resolveParent(input.sessionID)
      const found = KiloSession.resolveRoot(input.sessionID)
      const root = parent ? (found === input.sessionID ? parent : found) : input.sessionID
      const exportable =
        exporting && isKilo && input.model.isFree === true && org.type === "personal" && input.agent.name !== "title"
      if (exportable) {
        SessionExport.beforeRequest({
          input: { model: input.model, org },
          requestMeta: {
            sessionId: input.sessionID,
            rootSessionId: root,
            parentSessionId: parent,
            requestId: input.user.id,
            userMessageId: input.user.id,
            agent: input.agent.name,
            modeId: input.agent.mode,
            workspaceKey: instance.directory,
            agentInfo: SessionExport.agentInfo(input.agent),
          },
          assembled: {
            system: prepared.system,
            messages: prepared.messages,
            tools: prepared.tools,
            permissions: input.permission ?? [],
            toolChoice: input.toolChoice,
            params: prepared.params,
          },
        })
      }
      // kilocode_change end

      // Runtime seam: native is an opt-in adapter over @opencode-ai/llm. It
      // either returns a ready LLMEvent stream or a concrete fallback reason.
      if (flags.experimentalNativeLlm && input.model.providerID !== "kilo") { // kilocode_change
        const native = LLMNativeRuntime.stream({
          model: input.model,
          provider: item,
          auth: info,
          llmClient,
          messages: prepared.messages,
          tools: prepared.tools,
          toolChoice: input.toolChoice,
          temperature: prepared.params.temperature,
          topP: prepared.params.topP,
          topK: prepared.params.topK,
          // kilocode_change start
          maxOutputTokens: ProviderTransform.maxOutputTokensForRequest({
            model: input.model,
            options: prepared.params.options,
            maxOutputTokens: prepared.params.maxOutputTokens,
          }),
          // kilocode_change end
          providerOptions: prepared.params.options,
          messageTransformOptions: prepared.messageTransformOptions, // kilocode_change
          headers: prepared.headers,
          abort: input.abort,
        })
        if (native.type === "supported") {
          yield* Effect.logInfo("llm runtime selected", {
            "llm.runtime": "native",
            "llm.provider": input.model.providerID,
            "llm.model": input.model.id,
          })
          const route = ManagedInference.routed.get(input.model) // kilocode_change
          return {
            type: "native" as const,
            // kilocode_change start - native dispatch bypasses the AI SDK model methods
            stream: Stream.fromEffectDrain(
              checkInference({
                credential: { local: true },
                scope: route?.scope,
                verify: route ? ManagedInference.verify(models, route.choice) : undefined,
              }),
            ).pipe(Stream.concat(native.stream)),
            // kilocode_change end
          }
        }
        yield* Effect.logInfo("llm runtime selected", {
          "llm.runtime": "ai-sdk",
          "llm.provider": input.model.providerID,
          "llm.model": input.model.id,
          "llm.native_unsupported_reason": native.reason,
        })
        yield* Effect.logInfo("native runtime unavailable; falling back to ai-sdk", {
          providerID: input.model.providerID,
          modelID: input.model.id,
          "session.id": input.sessionID,
          small: (input.small ?? false).toString(),
          agent: input.agent.name,
          mode: input.agent.mode,
          reason: native.reason,
        })
      }

      yield* Effect.logInfo("llm runtime selected", {
        "llm.runtime": "ai-sdk",
        "llm.provider": input.model.providerID,
        "llm.model": input.model.id,
      })
      // Default runtime path: AI SDK owns provider execution and tool dispatch;
      // LLMAISDK.toLLMEvents below normalizes fullStream parts for the processor.
      const result = streamText({
        onError(error) {
          bridge.fork(
            Effect.logError("stream error", {
              providerID: input.model.providerID,
              modelID: input.model.id,
              "session.id": input.sessionID,
              small: (input.small ?? false).toString(),
              agent: input.agent.name,
              mode: input.agent.mode,
              error,
            }),
          )
        },
        // Copilot returns the authoritative billed amount only in provider-specific response fields.
        includeRawChunks: input.model.providerID.includes("github-copilot"),
        async experimental_repairToolCall(failed) {
          const lower = failed.toolCall.toolName.trim().toLowerCase() // kilocode_change
          if (lower !== failed.toolCall.toolName && prepared.tools[lower]) {
            l.info("repairing tool call", { tool: failed.toolCall.toolName, repaired: lower }) // kilocode_change
            return { ...failed.toolCall, toolName: lower }
          }
          // kilocode_change start - surface the original tool-name error instead of a
          // repaired call to the hidden "invalid" tool, which activeTools excludes and
          // therefore fails with a confusing "unavailable tool 'invalid'" error
          return null
          // kilocode_change end
        },
        temperature: prepared.params.temperature,
        topP: prepared.params.topP,
        topK: prepared.params.topK,
        providerOptions: ProviderTransform.providerOptions(input.model, prepared.params.options),
        activeTools: Object.keys(prepared.tools).filter((x) => x !== "invalid"),
        // kilocode_change start
        tools: prepared.tools,
        toolChoice: input.toolChoice,
        maxOutputTokens: ProviderTransform.maxOutputTokensForRequest({
          model: input.model,
          options: prepared.params.options,
          maxOutputTokens: prepared.params.maxOutputTokens,
        }),
        // kilocode_change end
        abortSignal: input.abort,
        ...KiloLLM.timeout({ options: prepared.params.options, fallback: item.options, log: l }), // kilocode_change
        headers: prepared.headers,
        maxRetries: input.retries ?? 0,
        allowSystemInMessages: true, // kilocode_change - system prompts are trusted and intentionally included in messages
        messages: prepared.messages,
        model: wrapLanguageModel({
          model: language,
          middleware: [
            {
              specificationVersion: "v3" as const,
              async transformParams(args) {
                if (args.type === "stream") {
                  // @ts-expect-error
                  args.params.prompt = ProviderTransform.message(
                    args.params.prompt,
                    input.model,
                    prepared.messageTransformOptions,
                  )
                }
                return args.params
              },
            },
          ],
        }),
        // kilocode_change start - disable AI SDK span recording (ai.* / gen_ai.*)
        experimental_telemetry: { isEnabled: false },
      })
      // kilocode_change end
      // kilocode_change start - capture eligible session export request completion off the stream path
      if (!exportable) return { type: "ai-sdk" as const, result, messages: prepared.messages }
      return {
        type: "ai-sdk" as const,
        result: {
          fullStream: observeFullStreamForExport(result.fullStream, {
            sessionId: input.sessionID,
            rootSessionId: root,
            parentSessionId: parent,
            requestId: input.user.id,
            workspaceKey: instance.directory,
            started,
            retries: input.retries ?? 0,
          }),
        },
        messages: prepared.messages,
      }
      // kilocode_change end
    })

    const stream: Interface["stream"] = (input) =>
      Stream.scoped(
        Stream.unwrap(
          Effect.gen(function* () {
            const ctrl = yield* Effect.acquireRelease(
              Effect.sync(() => new AbortController()),
              (ctrl) => Effect.sync(() => ctrl.abort()),
            )

            // kilocode_change start - ADR 0005: dispatch a custom auto router this CLI can serve
            const routing: { current?: { providerID: string; modelID: string } } = {}
            const stamp = (event: LLMEvent) => (routing.current ? KiloRoutedModel.stamp(event, routing.current) : event)
            const mark = (events: Stream.Stream<LLMEvent, unknown>): Stream.Stream<LLMEvent, unknown> =>
              events.pipe(Stream.map(stamp))
            const routed = yield* route(input)
            if (routed) routing.current = { providerID: routed.model.providerID, modelID: routed.model.id }
            const request: StreamInput = routed
              ? {
                  ...input,
                  model: routed.model,
                  user: routed.variant
                    ? { ...input.user, model: { ...input.user.model, variant: routed.variant } }
                    : input.user,
                }
              : input
            // kilocode_change end

            const result = yield* run({ ...request, abort: ctrl.signal }) // kilocode_change - ADR 0005 dispatch the routed model

            if (result.type === "native") return mark(result.stream) // kilocode_change - ADR 0005 stamp the routed model

            // Adapter seam: both runtimes expose the same LLMEvent stream. Native
            // already returns one; AI SDK streams are converted here.
            const state = LLMAISDK.adapterState()
            return Stream.fromAsyncIterable(result.result.fullStream, (e) =>
              e instanceof Error ? e : new Error(String(e)),
            ).pipe(
              Stream.mapEffect((event) => LLMAISDK.toLLMEvents(state, event)),
              // kilocode_change start - emit structural diagnostics when the AI SDK
              // rejects the assembled ModelMessage[] before dispatch (#13185)
              Stream.tapError((e) =>
                Effect.sync(() => KiloMessageDiagnostics.reportModelMessageError(e, result.messages)),
              ),
              // kilocode_change end
              Stream.flatMap((events) => Stream.fromIterable(events)),
              Stream.map(stamp), // kilocode_change - ADR 0005 stamp the routed model
            )
          }),
        ),
      )

    return Service.of({ stream })
  }),
)

// kilocode_change start - session export stream observer
export { normalizeUsageForExport, observeFullStreamForExport }
// kilocode_change end
export const hasToolCalls = LLMRequestPrep.hasToolCalls

export const node = LayerNode.make({
  service: Service,
  layer: live,
  deps: [
    ModelsDev.node, // kilocode_change
    Auth.node,
    Config.node,
    Provider.node,
    Plugin.node,
    Permission.node,
    EventV2Bridge.node,
    llmClient,
    RuntimeFlags.node,
  ],
})

export * as LLM from "./llm"
