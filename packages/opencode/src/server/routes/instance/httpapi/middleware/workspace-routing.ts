import { WorkspaceV2 } from "@opencode-ai/core/workspace"
import type { Target } from "@/control-plane/types"
import { Workspace } from "@/control-plane/workspace"
import { WorkspaceAdapterRuntime } from "@/control-plane/workspace-adapter-runtime"
import { Session } from "@/session/session"
import { HttpApiProxy } from "./proxy"
import * as Fence from "@/server/shared/fence"
import { getWorkspaceRouteSessionID, isLocalWorkspaceRoute, workspaceProxyURL } from "@/server/shared/workspace-routing"
import { forkTargetDirectory } from "@/kilocode/server/routes/fork-routing" // kilocode_change - fork honors explicit target directory
import { HostedRouting, type Routed } from "@/kilocode/server/routes/hosted-routing" // kilocode_change - opaque hosted attachments
import { isLocalAccountRoute, isManagedFimRoute, fimTargetStaysLocal } from "@/kilocode/account/local-routing" // kilocode_change - managed account lifecycle stays local
import { NotFoundError } from "@/storage/storage"
import { Flag } from "@opencode-ai/core/flag/flag"
import { Context, Data, Effect, Layer, Option, Schema, Stream } from "effect" // kilocode_change
import { HttpClient, HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/unstable/http" // kilocode_change
import { HttpApiMiddleware } from "effect/unstable/httpapi"
import * as Socket from "effect/unstable/socket/Socket"
import { InvalidRequestError } from "../errors"

// Query fields this middleware reads from the URL. Spread into every
// endpoint query schema in groups that apply WorkspaceRoutingMiddleware,
// otherwise HttpApi rejects requests carrying these params with 400.
// HttpApiMiddleware in effect-smol cannot declare query params today —
// remove this once upstream supports middleware-declared query schemas.
export const WorkspaceRoutingQueryFields = {
  directory: Schema.optional(Schema.String),
  workspace: Schema.optional(Schema.String),
}

export const WorkspaceRoutingQuery = Schema.Struct(WorkspaceRoutingQueryFields)

type RemoteTarget = Extract<Target, { type: "remote" }>

type RequestPlan = Data.TaggedEnum<{
  InvalidWorkspace: {}
  MissingWorkspace: { readonly workspaceID: WorkspaceV2.ID }
  // kilocode_change start - the FIM target inspection may buffer and replay the body
  Local: {
    readonly directory: string
    readonly workspaceID?: WorkspaceV2.ID
    readonly request?: HttpServerRequest.HttpServerRequest
  }
  // kilocode_change end
  Remote: {
    readonly request: HttpServerRequest.HttpServerRequest
    readonly workspace: Workspace.Info
    readonly target: RemoteTarget
    readonly url: URL
  }
  // kilocode_change start - opaque hosted attachment
  Hosted: {
    readonly plan: Routed
    readonly request: HttpServerRequest.HttpServerRequest
  }
  // kilocode_change end
  // kilocode_change start - a managed FIM body over the inspection budget cannot be classified
  TooLarge: {}
  // kilocode_change end
}>
const RequestPlan = Data.taggedEnum<RequestPlan>()
const InvalidWorkspaceID = Symbol("InvalidWorkspaceID")

export class WorkspaceRouteContext extends Context.Service<
  WorkspaceRouteContext,
  {
    readonly directory: string
    readonly workspaceID?: WorkspaceV2.ID
  }
>()("@opencode/ExperimentalHttpApiWorkspaceRouteContext") {}

export class WorkspaceRoutingMiddleware extends HttpApiMiddleware.Service<
  WorkspaceRoutingMiddleware,
  {
    provides: WorkspaceRouteContext
    requires: Session.Service
  }
>()("@opencode/ExperimentalHttpApiWorkspaceRouting") {}

function requestURL(request: HttpServerRequest.HttpServerRequest): URL {
  return new URL(request.url, "http://localhost")
}

function configuredWorkspaceID(): WorkspaceV2.ID | undefined {
  return Flag.KILO_WORKSPACE_ID ? WorkspaceV2.ID.make(Flag.KILO_WORKSPACE_ID) : undefined
}

function selectedWorkspaceID(url: URL, sessionWorkspaceID?: WorkspaceV2.ID): WorkspaceV2.ID | undefined {
  const workspaceParam = url.searchParams.get("workspace")
  return sessionWorkspaceID ?? (workspaceParam ? WorkspaceV2.ID.make(workspaceParam) : undefined)
}

function selectedV2WorkspaceID(
  url: URL,
  sessionWorkspaceID?: WorkspaceV2.ID,
): WorkspaceV2.ID | typeof InvalidWorkspaceID | undefined {
  if (sessionWorkspaceID) return sessionWorkspaceID
  const workspaceParam = url.searchParams.get("workspace")
  if (!workspaceParam) return undefined
  const workspaceID = Schema.decodeUnknownOption(WorkspaceV2.ID)(workspaceParam)
  if (Option.isNone(workspaceID)) return InvalidWorkspaceID
  return workspaceID.value
}

function defaultDirectory(request: HttpServerRequest.HttpServerRequest, url: URL): string {
  return url.searchParams.get("directory") || request.headers["x-kilo-directory"] || process.cwd()
}

function shouldStayOnControlPlane(request: HttpServerRequest.HttpServerRequest, url: URL): boolean {
  return isLocalWorkspaceRoute(request.method, url.pathname) || url.pathname.startsWith("/console")
}

function resolveWorkspace(
  id: WorkspaceV2.ID | undefined,
  envWorkspaceID: WorkspaceV2.ID | undefined,
): Effect.Effect<Workspace.Info | void, never, Workspace.Service> {
  if (!id || envWorkspaceID) return Effect.void
  return Workspace.Service.use((workspace) => workspace.get(id))
}

function missingWorkspaceResponse(id: WorkspaceV2.ID): HttpServerResponse.HttpServerResponse {
  return HttpServerResponse.text(`Workspace not found: ${id}`, {
    status: 500,
    contentType: "text/plain; charset=utf-8",
  })
}

function fimTooLargeResponse(): HttpServerResponse.HttpServerResponse {
  return HttpServerResponse.text("FIM request body exceeds the 16 MiB routing limit", {
    status: 413,
    contentType: "text/plain; charset=utf-8",
  })
}

function resolveTarget(workspace: Workspace.Info): Effect.Effect<Target> {
  return WorkspaceAdapterRuntime.target(workspace)
}

function proxyRemote(
  client: HttpClient.HttpClient,
  request: HttpServerRequest.HttpServerRequest,
  workspace: Workspace.Info,
  target: RemoteTarget,
  url: URL,
): Effect.Effect<HttpServerResponse.HttpServerResponse, never, Socket.WebSocketConstructor | Workspace.Service> {
  return Effect.gen(function* () {
    const syncing = yield* Workspace.Service.use((svc) => svc.isSyncing(workspace.id))
    if (!syncing) {
      return HttpServerResponse.text(`broken sync connection for workspace: ${workspace.id}`, {
        status: 503,
        contentType: "text/plain; charset=utf-8",
      })
    }
    const proxyURL = workspaceProxyURL(target.url, url)
    const headers = request.headers as Record<string, string>
    if (headers["upgrade"]?.toLowerCase() === "websocket") return yield* HttpApiProxy.websocket(request, proxyURL)
    const response = yield* HttpApiProxy.http(client, proxyURL, target.headers, request)
    const sync = Fence.parse(new Headers(response.headers))
    if (sync) {
      const syncFailure = yield* Fence.wait(
        workspace.id,
        sync,
        request.source instanceof Request ? request.source.signal : undefined,
      ).pipe(
        Effect.as(undefined),
        Effect.catch((error) => Effect.succeed(HttpServerResponse.text(error.message, { status: 503 }))),
      )
      if (syncFailure) return syncFailure
    }
    return response
  })
}

function planWorkspaceRequest(
  request: HttpServerRequest.HttpServerRequest,
  url: URL,
  workspace: Workspace.Info,
): Effect.Effect<RequestPlan, never, Workspace.Service> {
  return Effect.gen(function* () {
    const target = yield* resolveTarget(workspace)
    if (target.type === "remote") return RequestPlan.Remote({ request, workspace, target, url })
    return RequestPlan.Local({ directory: target.directory, workspaceID: workspace.id })
  })
}

// kilocode_change start - managed FIM routing inspects the payload target
export const FIM_INSPECT_LIMIT = 16 * 1024 * 1024

type FimInspection = Data.TaggedEnum<{
  Local: { readonly request: HttpServerRequest.HttpServerRequest }
  Forward: { readonly request: HttpServerRequest.HttpServerRequest }
  TooLarge: {}
}>
const FimInspection = Data.taggedEnum<FimInspection>()

const FimBodyTooLarge = Symbol("FimBodyTooLarge")

function replayFimBody(
  request: HttpServerRequest.HttpServerRequest,
  bytes: Uint8Array,
  text: string,
  json: unknown,
): HttpServerRequest.HttpServerRequest {
  // Preserve every non-body field and shadow the body accessors so the local
  // handler decodes the same body and the proxy forwards the original bytes.
  const replay = Object.assign(Object.create(Object.getPrototypeOf(request)), request)
  Object.defineProperties(replay, {
    stream: { value: Stream.succeed(bytes), configurable: true },
    text: { value: Effect.succeed(text), configurable: true },
    json: { value: Effect.succeed(json), configurable: true },
    arrayBuffer: { value: Effect.succeed(bytes.slice().buffer as ArrayBuffer), configurable: true },
  })
  return replay as HttpServerRequest.HttpServerRequest
}

export function inspectFimRequest(
  request: HttpServerRequest.HttpServerRequest,
): Effect.Effect<FimInspection> {
  return Effect.gen(function* () {
    // Count each chunk before retaining it so an oversized body stops the
    // upstream stream as soon as the budget is crossed instead of being
    // collected in full and rejected afterwards.
    const collected = yield* request.stream.pipe(
      Stream.mapAccumEffect(
        () => 0,
        (size, part) => {
          const next = size + part.byteLength
          if (next > FIM_INSPECT_LIMIT) return Effect.fail(FimBodyTooLarge)
          return Effect.succeed([next, [part]] as const)
        },
      ),
      Stream.runCollect,
      Effect.map((parts) => ({ type: "ok", parts: Array.from(parts) }) as const),
      Effect.catch((error) =>
        Effect.succeed(
          error === FimBodyTooLarge ? ({ type: "too_large" } as const) : ({ type: "unreadable" } as const),
        ),
      ),
    )
    if (collected.type === "too_large") return FimInspection.TooLarge()
    // An unreadable request stays local rather than reaching a forwarding path
    // with a partially consumed body.
    if (collected.type === "unreadable") return FimInspection.Local({ request })
    const parts = collected.parts
    const size = parts.reduce((total, part) => total + part.byteLength, 0)
    const bytes = new Uint8Array(size)
    let offset = 0
    for (const part of parts) {
      bytes.set(part, offset)
      offset += part.byteLength
    }
    const text = new TextDecoder().decode(bytes)
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      // A malformed body must fail locally rather than reach a remote workspace.
      return FimInspection.Local({ request: replayFimBody(request, bytes, text, undefined) })
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
      return FimInspection.Local({ request: replayFimBody(request, bytes, text, parsed) })
    const provider = "provider" in parsed ? parsed.provider : undefined
    const model = "model" in parsed ? parsed.model : undefined
    if ((provider !== undefined && typeof provider !== "string") || (model !== undefined && typeof model !== "string"))
      return FimInspection.Local({ request: replayFimBody(request, bytes, text, parsed) })
    const replay = replayFimBody(request, bytes, text, parsed)
    return fimTargetStaysLocal(provider, model)
      ? FimInspection.Local({ request: replay })
      : FimInspection.Forward({ request: replay })
  })
}
// kilocode_change end

function planRequest(
  request: HttpServerRequest.HttpServerRequest,
  session?: Session.Info,
): Effect.Effect<RequestPlan, never, Workspace.Service> {
  return Effect.gen(function* () {
    const url = requestURL(request)
    // kilocode_change start - account routes resolve against the local CLI before hosted attachment precedence, workspace lookup and remote forwarding; the router match identifies escaped dynamic ids exactly
    const route = Option.getOrUndefined(yield* Effect.serviceOption(HttpRouter.RouteContext))
    if (
      isLocalAccountRoute(
        request.method,
        url.pathname,
        route ? { path: route.route.path, params: route.params } : undefined,
      )
    ) {
      return RequestPlan.Local({
        directory: defaultDirectory(request, url),
        workspaceID: configuredWorkspaceID(),
      })
    }
    // kilocode_change end
    // kilocode_change start - an opaque hosted attachment takes precedence over Workspace lookup and local/forward classification, but a managed FIM target decision runs before either forwarding path
    const hosted = yield* HostedRouting.resolve(request, url)
    const managedFim = isManagedFimRoute(
      request.method,
      url.pathname,
      route ? { path: route.route.path, params: route.params } : undefined,
    )
    if (hosted) {
      if (hosted.type === "local") return RequestPlan.Local({ directory: hosted.directory })
      if (managedFim) {
        const inspected = yield* inspectFimRequest(request)
        if (inspected._tag === "TooLarge") return RequestPlan.TooLarge()
        if (inspected._tag === "Local")
          return RequestPlan.Local({ directory: defaultDirectory(request, url), request: inspected.request })
        return RequestPlan.Hosted({ plan: hosted, request: inspected.request })
      }
      return RequestPlan.Hosted({ plan: hosted, request })
    }
    // kilocode_change end
    const envWorkspaceID = configuredWorkspaceID()
    const workspaceID = url.pathname.startsWith("/api/")
      ? selectedV2WorkspaceID(url, session?.workspaceID)
      : selectedWorkspaceID(url, session?.workspaceID)
    if (workspaceID === InvalidWorkspaceID) return RequestPlan.InvalidWorkspace()
    const workspace = yield* resolveWorkspace(workspaceID, envWorkspaceID)

    if (workspaceID && workspace === undefined && !envWorkspaceID) {
      return RequestPlan.MissingWorkspace({ workspaceID })
    }

    if (workspace !== undefined && !envWorkspaceID && !shouldStayOnControlPlane(request, url)) {
      // kilocode_change start - only a Kilo-targeted FIM request stays local to
      // receive the managed refusal; direct-provider FIM still forwards with
      // the original body, and a malformed body stays local to fail there.
      const plan = yield* planWorkspaceRequest(request, url, workspace)
      if (plan._tag === "Remote" && managedFim) {
        const inspected = yield* inspectFimRequest(request)
        if (inspected._tag === "TooLarge") return RequestPlan.TooLarge()
        if (inspected._tag === "Local") {
          return RequestPlan.Local({
            directory: defaultDirectory(request, url),
            workspaceID: envWorkspaceID ?? workspaceID,
            request: inspected.request,
          })
        }
        return RequestPlan.Remote({
          request: inspected.request,
          workspace: plan.workspace,
          target: plan.target,
          url: plan.url,
        })
      }
      return plan
      // kilocode_change end
    }

    // kilocode_change start - a fork targeting an explicit directory (e.g. a worktree) must not inherit the source session's directory
    const forkDirectory = forkTargetDirectory(request.method, url, request.headers as Record<string, string | undefined>)
    return RequestPlan.Local({
      directory: forkDirectory || session?.directory || defaultDirectory(request, url),
      workspaceID: envWorkspaceID ?? workspaceID,
    })
    // kilocode_change end
  })
}

function routeWorkspace<E>(
  client: HttpClient.HttpClient,
  effect: Effect.Effect<HttpServerResponse.HttpServerResponse, E, WorkspaceRouteContext>,
  plan: RequestPlan,
): Effect.Effect<HttpServerResponse.HttpServerResponse, E, Socket.WebSocketConstructor | Workspace.Service> {
  return RequestPlan.$match(plan, {
    InvalidWorkspace: () =>
      Effect.succeed(
        HttpServerResponse.jsonUnsafe(
          new InvalidRequestError({
            message: "Invalid workspace query parameter",
            kind: "Query",
            field: "workspace",
          }),
          { status: 400 },
        ),
      ),
    MissingWorkspace: ({ workspaceID }) => Effect.succeed(missingWorkspaceResponse(workspaceID)),
    TooLarge: () => Effect.succeed(fimTooLargeResponse()), // kilocode_change - explicit oversized FIM body
    Remote: ({ request, workspace, target, url }) => proxyRemote(client, request, workspace, target, url),
    Hosted: ({ plan, request }) => HostedRouting.respond(plan, request), // kilocode_change - opaque hosted attachment
    // kilocode_change start - replay a buffered FIM body to the local handler
    Local: ({ directory, workspaceID, request }) => {
      const routed = effect.pipe(
        Effect.provideService(WorkspaceRouteContext, WorkspaceRouteContext.of({ directory, workspaceID })),
      )
      return request ? Effect.provideService(routed, HttpServerRequest.HttpServerRequest, request) : routed
    },
    // kilocode_change end
  })
}

function routeHttpApiWorkspace<E>(
  client: HttpClient.HttpClient,
  effect: Effect.Effect<HttpServerResponse.HttpServerResponse, E, WorkspaceRouteContext>,
): Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  E,
  Session.Service | Workspace.Service | HttpServerRequest.HttpServerRequest | Socket.WebSocketConstructor
> {
  return Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    const sessionID = getWorkspaceRouteSessionID(requestURL(request))
    const session = sessionID
      ? yield* Session.Service.use((svc) => svc.get(sessionID)).pipe(
          Effect.catchIf(
            (error): error is NotFoundError => NotFoundError.isInstance(error),
            () => Effect.succeed(undefined),
          ),
          Effect.catchDefect(() => Effect.succeed(undefined)),
        )
      : undefined
    const plan = yield* planRequest(request, session)
    return yield* routeWorkspace(client, effect, plan)
  })
}

export const workspaceRoutingLayer = Layer.effect(
  WorkspaceRoutingMiddleware,
  Effect.gen(function* () {
    const makeWebSocket = yield* Socket.WebSocketConstructor
    const workspace = yield* Workspace.Service
    const client = yield* HttpClient.HttpClient
    return WorkspaceRoutingMiddleware.of((effect) =>
      routeHttpApiWorkspace(client, effect).pipe(
        Effect.provideService(Socket.WebSocketConstructor, makeWebSocket),
        Effect.provideService(Workspace.Service, workspace),
      ),
    )
  }),
)
