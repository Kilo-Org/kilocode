import { provider as kiloCloud } from "@/kilocode/session-hosting/kilo-cloud"
import {
  WorkspaceEnvironmentFailures,
  WorkspaceEnvironmentPage,
  WorkspaceEnvironmentSelection,
  workspaceEnvironmentFailure,
  type CreateWorkspaceInput,
  type WorkspaceEnvironmentListInput,
} from "@/kilocode/session-hosting/types"
import { expect } from "bun:test"
import { Effect, Layer, Schema } from "effect"
import { testEffect } from "../../lib/effect"
import contract from "./fixtures/hosted-workspace-v7.json"
import { testAccount, testHostedEnv } from "./hosted-account-fixture"

const it = testEffect(Layer.empty)

const CONTROL = "kilo-test-control-value"
const ORG = "11111111-1111-4111-8111-111111111111"
const OTHER_ORG = "99999999-9999-4999-8999-999999999999"
const WORKSPACE = "worktree_12345678-1234-1234-1234-123456789abc"
const CLOUD = "workspace_12345678-1234-1234-1234-999999999999"
const SESSION = "ses_00000000000000000000000001"
const PRIMARY = "example/primary"
const ENVIRONMENT_ID = "33333333-3333-4333-8333-333333333333"
const PROFILE = "44444444-4444-4444-8444-444444444444"
const OPERATION = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
const REPO = { type: "github" as const, repo: PRIMARY, branch: "main" }
const ENVIRONMENT_SELECTION = { id: ENVIRONMENT_ID, configurationRevision: 4 }
const ENVIRONMENT = {
  id: ENVIRONMENT_ID,
  name: "Build environment",
  description: null,
  configurationRevision: 4,
  repositories: [
    { platform: "github" as const, repoFullName: "example/primary" },
    { platform: "github" as const, repoFullName: "example/additional" },
  ],
}
const PAGE = { hostedEnvironmentsVersion: 1 as const, environments: [ENVIRONMENT], nextPage: 2 }
const PROFILE_SELECTOR = { id: PROFILE }
const AGENT = { mode: "code", model: "anthropic/claude-sonnet-4" }

type ErrorCase = { code: string; message: string }
type Fixture = {
  contractVersion: number
  procedures: { listHostedWorkspaceEnvironments: string }
  requests: { procedure: string; fields: string[]; example: Record<string, unknown> }[]
  responses: { procedure: string; fields: string[]; example: Record<string, unknown> }[]
  errors: ErrorCase[]
}
const fixture = contract as unknown as Fixture

type State = {
  list: "ok" | "absent" | "version" | "invalid"
  listFail?: ErrorCase
  createFail?: ErrorCase
  creates: number
  leaks: boolean
}

type Call = {
  method: string
  path: string
  search: string
  auth: string | null
  org: string | null
  body: string
}

const statuses: Record<string, number> = {
  BAD_REQUEST: 400,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  SERVICE_UNAVAILABLE: 503,
}

function harness() {
  const calls: Call[] = []
  const state: State = { list: "ok", creates: 0, leaks: false }
  const envelope = (data: unknown) => Response.json({ result: { data } })
  const reject = (error: ErrorCase) =>
    Response.json(
      { error: { message: error.message, data: { code: error.code } } },
      { status: statuses[error.code] ?? 400 },
    )
  const environment = () => {
    if (!state.leaks) return PAGE
    return {
      ...PAGE,
      environments: [
        {
          ...ENVIRONMENT,
          secret: "SECRET_VALUE",
          variables: { PRIVATE: "PRIVATE_VALUE" },
          setupCommands: ["echo PRIVATE_COMMAND"],
          targetUrl: "https://private.invalid/control",
          repositories: [
            {
              ...ENVIRONMENT.repositories[0],
              cloneUrl: "https://private.invalid/clone",
              controlToken: CONTROL,
            },
            ...ENVIRONMENT.repositories.slice(1),
          ],
        },
      ],
    }
  }

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url)
      const body = request.method === "POST" ? await request.text() : ""
      calls.push({
        method: request.method,
        path: url.pathname,
        search: url.search,
        auth: request.headers.get("authorization"),
        org: request.headers.get("x-kilocode-organizationid"),
        body,
      })

      if (url.pathname === "/trpc/listHostedWorkspaceEnvironments") {
        if (state.list === "absent") return Response.json({ error: "NOT_FOUND" }, { status: 404 })
        if (state.listFail) return reject(state.listFail)
        if (state.list === "version") return envelope({ hostedEnvironmentsVersion: 2, environments: [] })
        if (state.list === "invalid") {
          return envelope({ hostedEnvironmentsVersion: 1, environments: [{ nope: true }] })
        }
        return envelope(environment())
      }

      if (url.pathname === "/trpc/createHostedWorkspace") {
        state.creates += 1
        if (state.createFail) return reject(state.createFail)
        const input = Object(JSON.parse(body))
        return envelope({
          workspaceId: WORKSPACE,
          cloudAgentSessionId: CLOUD,
          kiloSessionId: SESSION,
          ...(input.message === undefined ? {} : { messageId: input.message.id }),
          replayed: state.creates > 1,
        })
      }

      return Response.json({ error: "NOT_FOUND" }, { status: 404 })
    },
  })

  return { url: `http://127.0.0.1:${server.port}`, calls, state, stop: () => server.stop(true) }
}

function client(url: string, organizationID?: string) {
  return kiloCloud({
    env: testHostedEnv(url),
    account: testAccount(CONTROL, "local-fixture-user", organizationID),
  })
}

const listInput = { organizationID: ORG, primaryRepo: PRIMARY, page: 1 } satisfies WorkspaceEnvironmentListInput

const createInput = {
  repository: REPO,
  profile: PROFILE_SELECTOR,
  environment: ENVIRONMENT_SELECTION,
  agent: AGENT,
  operationKey: OPERATION,
  organizationID: ORG,
} satisfies CreateWorkspaceInput

function run<T, E>(
  organizationID: string | undefined,
  test: (app: ReturnType<typeof harness>, cloud: ReturnType<typeof client>) => Effect.Effect<T, E>,
) {
  const app = harness()
  return test(app, client(app.url, organizationID)).pipe(Effect.ensuring(Effect.sync(() => app.stop())))
}

it.effect("matches the actual Cloud v7 fixture contract", () =>
  Effect.sync(() => {
    expect(fixture.contractVersion).toBe(7)
    expect(fixture.procedures.listHostedWorkspaceEnvironments).toBe("query")
    expect(fixture.requests.find((entry) => entry.procedure === "listHostedWorkspaceEnvironments")?.example).toEqual({
      kilocodeOrganizationId: ORG,
      repository: {
        type: "github",
        repo: PRIMARY,
        githubIntegrationId: "22222222-2222-4222-8222-222222222222",
        branch: "main",
      },
      page: 1,
    })
    expect(fixture.requests.find((entry) => entry.procedure === "createHostedWorkspace")?.example).toEqual({
      operationKey: OPERATION,
      clientProvenance: "agent-manager",
      repository: {
        type: "github",
        repo: PRIMARY,
        githubIntegrationId: "22222222-2222-4222-8222-222222222222",
        branch: "main",
      },
      options: { kilocodeOrganizationId: ORG },
      environment: ENVIRONMENT_SELECTION,
      profile: PROFILE_SELECTOR,
      agent: AGENT,
    })
    expect(fixture.responses.find((entry) => entry.procedure === "listHostedWorkspaceEnvironments")?.example).toEqual(
      PAGE,
    )
    expect(Schema.decodeUnknownSync(WorkspaceEnvironmentPage)(PAGE)).toEqual(PAGE)
    expect(Schema.decodeUnknownSync(WorkspaceEnvironmentSelection)(ENVIRONMENT_SELECTION)).toEqual(
      ENVIRONMENT_SELECTION,
    )
    for (const error of fixture.errors) {
      expect(error.message in WorkspaceEnvironmentFailures).toBe(true)
      if (error.message in WorkspaceEnvironmentFailures) {
        expect(statuses[error.code]).toBe(
          WorkspaceEnvironmentFailures[error.message as keyof typeof WorkspaceEnvironmentFailures],
        )
      }
    }
  }),
)

it.effect("lists scoped environments against the fixture and strips private fields", () =>
  run(ORG, (app, cloud) =>
    Effect.gen(function* () {
      app.state.leaks = true
      const page = yield* cloud.listWorkspaceEnvironments!(listInput)
      expect(page).toEqual(PAGE)
      const text = JSON.stringify(page)
      for (const secret of ["SECRET_VALUE", "PRIVATE_VALUE", "PRIVATE_COMMAND", "private.invalid", CONTROL]) {
        expect(text).not.toContain(secret)
      }
      expect(app.calls).toHaveLength(1)
      expect(app.calls[0]).toMatchObject({
        method: "GET",
        path: "/trpc/listHostedWorkspaceEnvironments",
        auth: `Bearer ${CONTROL}`,
        org: ORG,
      })
      expect(JSON.parse(new URL(app.calls[0].search, app.url).searchParams.get("input")!)).toEqual({
        kilocodeOrganizationId: ORG,
        repository: { type: "github", repo: PRIMARY },
        page: 1,
      })
    }),
  ),
)

it.effect("keeps explicit Personal scope free of configured organization values", () =>
  run(ORG, (app, cloud) =>
    Effect.gen(function* () {
      const page = yield* cloud.listWorkspaceEnvironments!({ personal: true, primaryRepo: PRIMARY })
      expect(page).toEqual(PAGE)
      expect(app.calls[0]).toMatchObject({
        method: "GET",
        path: "/trpc/listHostedWorkspaceEnvironments",
        auth: `Bearer ${CONTROL}`,
        org: null,
      })
      expect(JSON.parse(new URL(app.calls[0].search, app.url).searchParams.get("input")!)).toEqual({
        repository: { type: "github", repo: PRIMARY },
      })
    }),
  ),
)

it.effect("rejects mismatched, invalid and conflicting scopes before dispatching", () =>
  run(ORG, (app, cloud) =>
    Effect.gen(function* () {
      expect(
        yield* cloud.listWorkspaceEnvironments!({ ...listInput, organizationID: OTHER_ORG }).pipe(Effect.flip),
      ).toMatchObject({ code: "organization_mismatch", status: 409, retryable: false })
      for (const input of [
        { ...listInput, personal: true as const },
        { ...listInput, organizationID: "not-a-uuid" },
        { ...listInput, primaryRepo: `https://github.com/${PRIMARY}` },
        { ...listInput, page: 0 },
        { ...listInput, page: 101 },
      ]) {
        expect(yield* cloud.listWorkspaceEnvironments!(input).pipe(Effect.flip)).toMatchObject({
          code: "invalid_request",
          retryable: false,
        })
      }
      expect(
        yield* cloud.createWorkspace({ ...createInput, additionalRepositoryIDs: [12, 15] }).pipe(Effect.flip),
      ).toMatchObject({
        code: "invalid_request",
        reason: "hosted_workspace_environment_repository_conflict",
        status: 400,
        retryable: false,
      })
      expect(app.calls).toEqual([])
    }),
  ),
)

it.effect("fails closed with typed unsupported when the catalog contract is absent or changed", () =>
  run(ORG, (app, cloud) =>
    Effect.gen(function* () {
      for (const state of ["absent", "version"] as const) {
        app.state.list = state
        expect(yield* cloud.listWorkspaceEnvironments!(listInput).pipe(Effect.flip)).toMatchObject({
          code: "unavailable",
          reason: "hosted_workspace_environment_unsupported",
          status: 503,
          retryable: false,
        })
      }
      app.state.list = "invalid"
      expect(yield* cloud.listWorkspaceEnvironments!(listInput).pipe(Effect.flip)).toMatchObject({
        code: "invalid_response",
        retryable: false,
      })

      app.state.list = "absent"
      const before = app.calls.filter((call) => call.path === "/trpc/createHostedWorkspace").length
      expect(yield* cloud.createWorkspace(createInput).pipe(Effect.flip)).toMatchObject({
        code: "unavailable",
        reason: "hosted_workspace_environment_unsupported",
        status: 503,
        retryable: false,
      })
      expect(app.calls.filter((call) => call.path === "/trpc/createHostedWorkspace")).toHaveLength(before)
    }),
  ),
)

it.effect("forwards one exact environment intent alongside an independent profile", () =>
  run(ORG, (app, cloud) =>
    Effect.gen(function* () {
      const result = yield* cloud.createWorkspace(createInput)
      expect(result.workspace.workspaceID).toBe(WORKSPACE)
      expect(result.session.sessionID).toBe(SESSION)
      expect(result.replayed).toBe(false)
      expect(app.calls.map((call) => call.path)).toEqual([
        "/trpc/listHostedWorkspaceEnvironments",
        "/trpc/createHostedWorkspace",
      ])
      expect(JSON.parse(new URL(app.calls[0].search, app.url).searchParams.get("input")!)).toEqual({
        kilocodeOrganizationId: ORG,
        repository: REPO,
        page: 1,
      })
      expect(JSON.parse(app.calls[1].body)).toEqual({
        operationKey: OPERATION,
        clientProvenance: "agent-manager",
        repository: REPO,
        environment: ENVIRONMENT_SELECTION,
        profile: PROFILE_SELECTOR,
        agent: AGENT,
        options: { kilocodeOrganizationId: ORG },
      })
      expect(app.calls[1]).toMatchObject({
        method: "POST",
        path: "/trpc/createHostedWorkspace",
        auth: `Bearer ${CONTROL}`,
        org: ORG,
      })
    }),
  ),
)

it.effect("keeps prompt, message and retry identity while creating with an environment", () =>
  run(ORG, (app, cloud) =>
    Effect.gen(function* () {
      const prompt = { prompt: "Build it", messageID: "msg_018f1e2d3c4bAbCdEfGhIjKlMn" }
      const first = yield* cloud.createWorkspace({ ...createInput, ...prompt })
      expect(first.replayed).toBe(false)
      expect(first.messageID).toBe(prompt.messageID)
      const body = JSON.parse(app.calls[1].body)
      expect(body).toMatchObject({
        operationKey: OPERATION,
        environment: ENVIRONMENT_SELECTION,
        profile: PROFILE_SELECTOR,
        message: { prompt: prompt.prompt, id: prompt.messageID },
      })

      const retry = yield* cloud.createWorkspace({ ...createInput, ...prompt })
      expect(retry.replayed).toBe(true)
      expect(retry.messageID).toBe(prompt.messageID)
      expect(JSON.parse(app.calls[3].body)).toEqual(body)
    }),
  ),
)

it.effect("keeps explicit Personal creates scoped and includes the environment", () =>
  run(ORG, (app, cloud) =>
    Effect.gen(function* () {
      const input = { ...createInput, organizationID: undefined, personal: true as const }
      yield* cloud.createWorkspace(input)
      expect(JSON.parse(new URL(app.calls[0].search, app.url).searchParams.get("input")!)).toEqual({
        repository: REPO,
        page: 1,
      })
      const body = JSON.parse(app.calls[1].body)
      expect(body.environment).toEqual(ENVIRONMENT_SELECTION)
      expect(body).not.toHaveProperty("options")
      expect(app.calls.every((call) => call.org === null)).toBe(true)
    }),
  ),
)

it.effect("leaves no-environment creates unchanged without probing the catalog", () =>
  run(ORG, (app, cloud) =>
    Effect.gen(function* () {
      const { environment: _, ...input } = createInput
      yield* cloud.createWorkspace(input)
      expect(app.calls.map((call) => call.path)).toEqual(["/trpc/createHostedWorkspace"])
      expect(JSON.parse(app.calls[0].body)).not.toHaveProperty("environment")
    }),
  ),
)

it.effect("preserves every typed Cloud v7 environment failure with its status", () =>
  run(ORG, (app, cloud) =>
    Effect.gen(function* () {
      for (const error of fixture.errors) {
        app.state.list = "ok"
        app.state.createFail = error
        const expected = workspaceEnvironmentFailure(error.message as Parameters<typeof workspaceEnvironmentFailure>[0])
        const before = app.calls.filter((call) => call.path === "/trpc/createHostedWorkspace").length
        expect(yield* cloud.createWorkspace(createInput).pipe(Effect.flip)).toMatchObject({
          code: expected.code,
          reason: error.message,
          status: statuses[error.code],
          retryable: expected.retryable,
        })
        expect(app.calls.filter((call) => call.path === "/trpc/createHostedWorkspace")).toHaveLength(before + 1)
      }
      app.state.createFail = undefined
      app.state.listFail = fixture.errors[0]
      expect(yield* cloud.listWorkspaceEnvironments!(listInput).pipe(Effect.flip)).toMatchObject({
        reason: fixture.errors[0].message,
        status: 400,
      })
      app.state.listFail = undefined
      for (const [message, retryable] of [
        ["creation_in_progress", true],
        ["operation_key_reuse_mismatch", false],
      ] as const) {
        app.state.createFail = { code: "CONFLICT", message }
        const before = app.calls.filter((call) => call.path === "/trpc/createHostedWorkspace").length
        expect(yield* cloud.createWorkspace(createInput).pipe(Effect.flip)).toMatchObject({
          code: message,
          status: 409,
          retryable,
        })
        expect(app.calls.filter((call) => call.path === "/trpc/createHostedWorkspace")).toHaveLength(before + 1)
      }
    }),
  ),
)
