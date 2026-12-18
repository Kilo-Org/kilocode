import * as McpSession from "@/kilocode/mcp/session" // kilocode_change
import { HttpServerRequest } from "effect/unstable/http" // kilocode_change
import { MCP } from "@/mcp"
import { RuntimeFlags } from "@/effect/runtime-flags" // kilocode_change
import { Effect, Schema } from "effect"
import { HttpApiBuilder, HttpApiError } from "effect/unstable/httpapi"
import { InstanceHttpApi } from "../api"
import { McpServerNotFoundError } from "../errors"
// kilocode_change start - client-driven authentication payload
import {
  AddPayload,
  AuthAuthenticatePayload,
  AuthCallbackPayload,
  StatusMap,
  UnsupportedOAuthError,
} from "../groups/mcp"
// kilocode_change end
import { McpApps } from "@/kilocode/mcp/apps" // kilocode_change
import { Permission } from "@/permission" // kilocode_change

export const mcpHandlers = HttpApiBuilder.group(InstanceHttpApi, "mcp", (handlers) =>
  Effect.gen(function* () {
    const mcp = yield* MCP.Service
    const flags = yield* RuntimeFlags.Service // kilocode_change

    const status = Effect.fn("McpHttpApi.status")(function* () {
      return yield* mcp.status()
    })

    const add = Effect.fn("McpHttpApi.add")(function* (ctx: { payload: typeof AddPayload.Type }) {
      // kilocode_change start - the ACP adapter labels only session-provided servers
      const session = (yield* HttpServerRequest.HttpServerRequest).headers[McpSession.header]
      const result = (yield* mcp
        .add(ctx.payload.name, ctx.payload.config)
        .pipe(Effect.provideService(McpSession.Current, session))).status
      // kilocode_change end
      return yield* Schema.decodeUnknownEffect(StatusMap)(
        "status" in result ? { [ctx.payload.name]: result } : result,
      ).pipe(Effect.mapError(() => new HttpApiError.BadRequest({})))
    })

    const authStart = Effect.fn("McpHttpApi.authStart")(function* (ctx: { params: { name: string } }) {
      return yield* Effect.gen(function* () {
        if (!(yield* mcp.supportsOAuth(ctx.params.name))) {
          return yield* new UnsupportedOAuthError({ error: `MCP server ${ctx.params.name} does not support OAuth` })
        }
        return yield* mcp.startAuth(ctx.params.name)
      }).pipe(
        Effect.catchTag("MCP.NotFoundError", (error) =>
          Effect.fail(new McpServerNotFoundError({ name: error.name, message: `MCP server not found: ${error.name}` })),
        ),
      )
    })

    const authCallback = Effect.fn("McpHttpApi.authCallback")(function* (ctx: {
      params: { name: string }
      payload: typeof AuthCallbackPayload.Type
    }) {
      return yield* mcp
        .finishAuth(ctx.params.name, ctx.payload.code)
        .pipe(
          Effect.catchTag("MCP.NotFoundError", (error) =>
            Effect.fail(
              new McpServerNotFoundError({ name: error.name, message: `MCP server not found: ${error.name}` }),
            ),
          ),
        )
    })

    // kilocode_change start - pass client-driven browser options through to the MCP service
    const authAuthenticate = Effect.fn("McpHttpApi.authAuthenticate")(function* (ctx: {
      params: { name: string }
      payload: typeof AuthAuthenticatePayload.Type | null
    }) {
      // kilocode_change end
      return yield* Effect.gen(function* () {
        if (!(yield* mcp.supportsOAuth(ctx.params.name))) {
          return yield* new UnsupportedOAuthError({ error: `MCP server ${ctx.params.name} does not support OAuth` })
        }
        return yield* mcp.authenticate(ctx.params.name, undefined, ctx.payload ?? undefined) // kilocode_change
      }).pipe(
        Effect.catchTag("MCP.NotFoundError", (error) =>
          Effect.fail(new McpServerNotFoundError({ name: error.name, message: `MCP server not found: ${error.name}` })),
        ),
      )
    })

    // kilocode_change start - cancel an active OAuth flow without deleting credentials
    const authCancel = Effect.fn("McpHttpApi.authCancel")(function* (ctx: { params: { name: string } }) {
      const status = yield* mcp.status()
      if (!(ctx.params.name in status))
        return yield* new McpServerNotFoundError({
          name: ctx.params.name,
          message: `MCP server not found: ${ctx.params.name}`,
        })
      yield* mcp.cancelAuth(ctx.params.name)
      return { success: true as const }
    })
    // kilocode_change end

    const authRemove = Effect.fn("McpHttpApi.authRemove")(function* (ctx: { params: { name: string } }) {
      const status = yield* mcp.status()
      if (!(ctx.params.name in status))
        return yield* new McpServerNotFoundError({
          name: ctx.params.name,
          message: `MCP server not found: ${ctx.params.name}`,
        })
      yield* mcp.removeAuth(ctx.params.name)
      return { success: true as const }
    })

    const connect = Effect.fn("McpHttpApi.connect")(function* (ctx: { params: { name: string } }) {
      yield* mcp
        .connect(ctx.params.name)
        .pipe(
          Effect.catchTag("MCP.NotFoundError", (error) =>
            Effect.fail(
              new McpServerNotFoundError({ name: error.name, message: `MCP server not found: ${error.name}` }),
            ),
          ),
        )
      return true
    })

    const disconnect = Effect.fn("McpHttpApi.disconnect")(function* (ctx: { params: { name: string } }) {
      const session = (yield* HttpServerRequest.HttpServerRequest).headers[McpSession.header] // kilocode_change
      yield* mcp
        .disconnect(ctx.params.name)
        .pipe(
          Effect.provideService(McpSession.Current, session), // kilocode_change
          Effect.catchTag("MCP.NotFoundError", (error) =>
            Effect.fail(
              new McpServerNotFoundError({ name: error.name, message: `MCP server not found: ${error.name}` }),
            ),
          ),
        )
      return true
    })

    // kilocode_change start - MCP Apps experimental resource/tool endpoints; logic lives in @/kilocode/mcp/apps
    const readResource = McpApps.readResource(mcp, flags)
    const callTool = McpApps.callTool(mcp, flags, yield* Permission.Service)
    // kilocode_change end

    return handlers
      .handle("status", status)
      .handle("add", add)
      .handle("authStart", authStart)
      .handle("authCallback", authCallback)
      .handle("authAuthenticate", authAuthenticate)
      .handle("authCancel", authCancel) // kilocode_change
      .handle("authRemove", authRemove)
      .handle("connect", connect)
      .handle("disconnect", disconnect)
      .handle("readResource", readResource) // kilocode_change
      .handle("callTool", callTool) // kilocode_change
  }),
)
