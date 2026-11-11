# Kilo Swarm teams: design and API contract

Status: **Draft for review** (Deliverable 0). Nothing below is implemented yet; see [Shipped](#shipped) for what has landed.

Audience: CLI maintainers and the Kilo Desktop team, which builds its UI against this contract. The VS Code extension can adopt the same API later ([VS Code parity](#vs-code-parity)).

## Contents

- [Goals and non-goals](#goals-and-non-goals)
- [What exists today](#what-exists-today) (verified on `main` at `2649e61b9e`)
- [Concepts](#concepts)
- [Shared conventions](#shared-conventions)
- [K1 Board push event](#k1-board-push-event)
- [K9 Worker models](#k9-worker-models)
- [K2 Background subagents and the team roster](#k2-background-subagents-and-the-team-roster)
- [K3 Checkpoints](#k3-checkpoints)
- [K4 Autonomy modes](#k4-autonomy-modes)
- [K7 User to child session](#k7-user-to-child-session)
- [K5 Task with a target directory](#k5-task-with-a-target-directory)
- [K6 Boards across directories](#k6-boards-across-directories)
- [K8 Plan and work items](#k8-plan-and-work-items)
- [Trust and permission model](#trust-and-permission-model)
- [Storage and migrations](#storage-and-migrations)
- [Backward compatibility](#backward-compatibility)
- [VS Code parity](#vs-code-parity)
- [Milestones](#milestones)
- [Open questions](#open-questions)
- [Shipped](#shipped)

## Goals and non-goals

Goals:

- A client can run and steer a **team**: one coordinator (the root session) plus workers (Task children), some of which run in other directories or repositories.
- The user can talk to any worker, approve structured checkpoints, choose how autonomous the team is, and follow a plan as a graph of work items.
- Workers can use cheaper models when the user opts in.
- Every new capability is reachable over HTTP + SSE through the generated SDK (`@kilocode/sdk`).

Non-goals for this contract:

- Teams that span several root sessions. Agent Manager sessions stay separate roots with separate boards.
- Server-side creation of git worktrees for workers. Clients create worktrees and grant them ([K5](#k5-task-with-a-target-directory)).
- Automatically resuming background work after a process restart. Restart is reported honestly ([K2](#k2-background-subagents-and-the-team-roster)); the user resumes explicitly.
- Changing the meaning of board posts. They stay untrusted peer data and never wake agents.

## What exists today

Verified against the code, with corrections to the original brief in **bold**.

| Area | Current behaviour | Where |
|---|---|---|
| Board store | One board per root session. Participants are the root plus descendants. Message types `INFO`, `ASK`, `RESULT`, `HOLD`, `VETO`; 4 KiB per message, 1,000 messages and 2 MiB per board. `revision = next_seq - 1`; reset sets `cleared_seq = revision` and **does not change `revision`**. | `packages/opencode/src/kilocode/board/store.ts` |
| Board scope | **Descendants with a different `directory` or `project_id` are rejected**: `walk` fails with `Session lineage crosses a project or worktree boundary`, and the roster CTE drops them. | `store.ts` `walk`, `lineage` |
| Board author | `from` is `"main"` (root) or a session ID. **There is no user author.** Identity is set by the runtime, never by tool arguments. | `kilocode/tool/board.ts` |
| Board notices | Agents learn about new posts from a fixed notice appended to their next tool result; bodies are never injected. | `board/context.ts`, `board/notice.ts` |
| Board routes | `GET /kilocode/session/{sessionID}/board?before&limit`, `POST /kilocode/session/{sessionID}/board/reset {revision}`. Session-path routing sends them to the session's own directory. | `kilocode/server/httpapi/groups/kilocode.ts` |
| Board events | **None.** VS Code peeks (`limit=1`) when its 1 s background-jobs poll changes or a session updates. JetBrains peeks on events. | `kilo-vscode/webview-ui/src/components/chat/SwarmBoard.tsx` |
| Board toggle | On by default. `shared_agent_board: false` or `KILO_EXPERIMENTAL_SHARED_AGENT_BOARD=false` turns it off. | `board/enabled.ts` |
| Steering | A client marks a text part sent to a child with `metadata.kind = "subagent_steer"`; the child then posts `INFO` to its parent **authored by the child**, prefixed "The user steered this subagent directly". The TUI only allows this while the child runs. | `kilocode/session/steering.ts`, `packages/tui/src/kilocode/steer.ts` |
| Task children | Created in the **parent's instance directory**; the task tool has no directory input. Permissions: parent denies and `external_directory` rules are inherited; `question` and `suggest` are always denied. | `tool/task.ts`, `kilocode/tool/task.ts` |
| Child questions | The question tool is denied in children. Child permission asks are published (`permission.asked` with the child `sessionID`) and wait for any client that tracks the child; headless `kilo run` denies them. | `permission/index.ts`, `kilocode/permission/headless.ts` |
| Model selection | Per-call `model`/`provider`/`variant` → resume (`session.model`) → workflow → saved per-agent (CLI only) → agent `model:` → `subagent_model` → parent. **Only saved and `subagent_model` choices are availability-checked**; unavailable ones are skipped with a debug log. Per-call overrides are documented "only when the user explicitly requests it". | `KiloTask.resolveModel`, `KiloTask.defaultModel` |
| Resolved model | Stored on the child (`Session.model`, user and assistant messages) and in the task tool part metadata (`model`, `variant`). **Not a typed field on background jobs** (only inside free-form `metadata`), and the reason for the choice is not recorded. | `prompt.ts`, `tool/task.ts` |
| Background subagents | **On by default**; `KILO_EXPERIMENTAL_BACKGROUND_SUBAGENTS=false` is a kill switch. Jobs live in an in-memory registry per parent instance; restart loses them. Completion is injected into the parent as a synthetic prompt (which wakes it and supersedes a running turn at the next step). | `packages/core/src/background-job.ts`, `tool/task.ts` |
| Questions | In-memory `Deferred` per directory; `GET /question`, `POST /question/{requestID}/reply`, `POST /question/{requestID}/reject`; events `question.asked`, `question.replied`, `question.rejected`. Lost on restart. | `question/index.ts` |
| Open sessions | `POST /session/viewed` records `{viewer, attached, visible}` per client with a 120 s TTL, independent of cloud presence. | `kilocode/presence/service.ts` |
| Events | Kilo events use `Event.define` in `packages/schema/src/kilocode/*` registered in `event-manifest.ts`; SDK types are `Event<PascalCase(type)>` (for example `EventSessionDrained`). Both `/event` (per instance) and `/global/event` deliver them. | `packages/schema` |

## Concepts

| Term | Meaning |
|---|---|
| Team | The root session plus every descendant that belongs to its board. Identified by the root session ID. |
| Coordinator | The root session's agent. Only the coordinator proposes checkpoints. |
| Worker | A descendant session created by the task tool (foreground or background). |
| Grant | A directory the user allowed the team to use in addition to the root's own directory ([K5](#k5-task-with-a-target-directory)). |
| Checkpoint | A structured proposal from the coordinator that waits for a user decision ([K3](#k3-checkpoints)). |
| Autonomy | Per-team setting that decides when the coordinator must stop for a checkpoint ([K4](#k4-autonomy-modes)). |
| Work item | One node of the approved plan graph ([K8](#k8-plan-and-work-items)). |

A root session becomes a **team** when a team record exists for it: either a client calls `PUT /kilocode/session/{sessionID}/team`, or the config sets `swarm.autonomy`. Root sessions without a team record behave exactly as today (see [Backward compatibility](#backward-compatibility)). Board, push events, roster, model reporting and user steering work for every root session; checkpoints, autonomy gating, grants and work items require a team.

## Shared conventions

**Paths.** Every new route is under `/kilocode/session/{sessionID}/…`. For team routes `{sessionID}` must be the **root** session (no `parentID`); otherwise the route fails with `400 InvalidRequestError` "Open the team from its owning session." Session-path routing (`server/shared/workspace-routing.ts`) is extended so these routes run in the root session's directory, the same way board routes do today. Clients may still send `?directory=`; it is ignored for routing, as for board routes.

**Auth.** Normal server auth (Basic with `KILO_SERVER_USERNAME`/`KILO_SERVER_PASSWORD`, or `?auth_token=`). No new auth mechanism. Deciding a checkpoint is an ordinary authenticated route call, which is what makes it user authority.

**Errors.** Existing shapes, unchanged:

| Status | Body | When |
|---|---|---|
| 400 | `{ "name": "BadRequest", "data": { "message", "kind" } }` | Schema validation (missing field, out-of-range value) |
| 400 | `{ "_tag": "InvalidRequestError", "message", "kind"?, "field"? }` | Semantic errors (not a root, Swarm disabled, directory not granted) |
| 404 | `{ "name": "NotFoundError", "data": { "message" } }` | Unknown session, checkpoint or work item |
| 409 | `{ "_tag": "ConflictError", "message", "resource"? }` | Stale revision, checkpoint already decided |
| 500 | `{ "_tag": "UnknownError", "message" }` | Storage failure |

**Events.** New events are live-only `Event.define` definitions (no durable replay). Each carries `sessionID` = the **root** session ID, so session-scoped client routing works unchanged. Each event's envelope `directory` is the **root session's directory**, so it is delivered on the root's `/event` stream and on `/global/event`. Clients that watch workers in other directories must use `/global/event` (or the root directory's `/event`). After reconnecting, clients refetch state; events carry revisions so a client can drop stale ones.

**Revisions.** `Team.revision` and `WorkItems.revision` are integers that increase by at least 1 on every change and never decrease for a given root. Board events also carry `cleared`, because a reset leaves `revision` unchanged.

**Times.** Epoch milliseconds, as in the rest of the API.

**Feature gate.** Everything in this document is off when Kilo Swarm is off (`shared_agent_board: false` or `KILO_EXPERIMENTAL_SHARED_AGENT_BOARD=false`), except the K9(a) model reporting, which is always on. With Swarm off: no new events, the new tools are not registered, `GET …/team` returns `enabled: false`, and mutating team routes fail with `400 InvalidRequestError` "Kilo Swarm is disabled."

## K1 Board push event

### Behaviour

After every committed `board_post` (including user-authored mirrors from [K7](#k7-user-to-child-session)) and every successful reset, the server publishes `board.updated`. Publication happens after the database transaction commits; a failure to publish is logged and never fails the post or reset. Idempotent retries of the same tool call (which return the existing row) do not publish again.

### Event `board.updated`

```ts
// packages/schema/src/kilocode/board-event.ts
{
  type: "board.updated",
  properties: {
    sessionID: SessionID   // root session that owns the board
    revision: number       // next_seq - 1 after the change
    cleared: number        // cleared_seq after the change; equals revision right after a reset
    reason: "post" | "reset"
    messageID?: string     // set when reason = "post"
  }
}
```

SDK type: `EventBoardUpdated`.

Client rule: refresh (peek or full load) when `revision` or `cleared` differs from the last board you loaded. Keep the existing poll-driven peek as a fallback for servers older than this release (capability flag `swarm.boardEvents`, see [Backward compatibility](#backward-compatibility)).

### Data model, tools, permissions

None changed.

## K9 Worker models

### (a) Report the resolved model

Every worker reports which model actually ran and why it was chosen.

```ts
// packages/opencode/src/kilocode/swarm/model.ts (shared by job, roster and tool metadata)
type WorkerModel = {
  providerID: string
  modelID: string
  variant?: string
  source:
    | "explicit"       // per-call model/provider/variant, documented as user-requested
    | "coordinator"    // per-call choice from swarm.worker_models (K9b)
    | "resume"         // task_id resume reused session.model
    | "workflow"       // command workflow model
    | "saved"          // CLI saved per-agent model
    | "agent"          // agent `model:`
    | "subagent_model" // subagent_model / subagent_variant config
    | "parent"         // fallback to the calling agent's model
  skipped?: { providerID: string; modelID: string; source: string; reason: "unavailable" | "ambiguous" }[]
}
```

Where it appears:

| Surface | Change |
|---|---|
| `GET /kilocode/background-jobs?sessionID=` | Each `BackgroundJobInfo` gains typed optional fields `sessionID` (worker), `parentID`, `agent`, `directory`, `model: WorkerModel`. Existing fields and free-form `metadata` stay. |
| Task tool part `state.metadata` | Gains `modelSource` and `modelSkipped` next to the existing `model` and `variant`. |
| Child `Session.model` | Unchanged (already the resolved `{ id, providerID, variant }`). |
| Team roster ([K2](#k2-background-subagents-and-the-team-roster)) | `TeamMember.model: WorkerModel`. |

The previously silent skip becomes visible: skipped candidates are listed in `skipped`, and the debug log is raised to `info`. Workflow and agent `model:` choices remain unchecked for availability, as today; if they fail, the child's run fails with the provider error, as today.

### (b) Opt-in coordinator choice

New config (shared `Config.Info`, `kilocode_change`, mirrored in the cloud config schema):

```jsonc
{
  "swarm": {
    "worker_models": [
      { "model": "kilo/anthropic/claude-haiku-4.5", "use": "exploration, search, summaries" },
      { "model": "kilo/openai/gpt-5-mini", "variant": "low", "use": "mechanical edits" }
    ]
  }
}
```

| Field | Type | Meaning |
|---|---|---|
| `swarm.worker_models` | array, default absent | Opt-in list. Absent or empty keeps today's rule. |
| `[].model` | `"provider/model"` string | A model the coordinator may pick without an explicit user request. |
| `[].variant` | string, optional | Variant to use with it. |
| `[].use` | string ≤ 200 chars, optional | Hint shown to the coordinator. |

Behaviour when the list is non-empty:

- The task tool description replaces "Only override model … when the user explicitly requests it" with a section listing the allowed models and their `use` hints, and tells the coordinator it may choose one of them for a worker, preferring cheaper ones for exploration.
- A per-call `model` that matches an entry (same provider/model, variant equal or omitted) is accepted and reported as `source: "coordinator"`. Unavailable entries fail the call with the usual explicit error, so the coordinator can pick another.
- A per-call `model` outside the list is still accepted (it may come from an explicit user request, which the server cannot distinguish) and reported as `source: "explicit"`.

When the list is absent, nothing changes: the description keeps the explicit-request rule and per-call choices are reported as `explicit`.

## K2 Background subagents and the team roster

### Assessment

- The kill switch defaults to **on**, so background subagents have effectively graduated for users already. The gap is durability and honesty, not the flag.
- The job registry is in memory per parent instance: after a restart, `GET /kilocode/background-jobs` is empty and a client cannot tell whether a worker finished, failed or was cut off.
- Child sessions and messages are durable, and `KiloSessionTurn` markers already detect turns left behind by a crashed process. That is enough to derive a final state if the roster itself is stored.

### Plan to graduate

1. Persist a roster row per worker (below) at start, on every state change and at the end.
2. On process start, mark rows that were `running`/`busy`/`retry` and are owned by a dead process as `offline`. Then derive: if the worker's last assistant message finished after the row's last update, `completed` or `error`; otherwise keep `offline`.
3. Keep `KILO_EXPERIMENTAL_BACKGROUND_SUBAGENTS=false` as a kill switch; publish the capability as `swarm.backgroundWorkers` and document background workers as stable.
4. No automatic resume. The user (or coordinator) resumes with `task` + `task_id`, or by steering the worker ([K7](#k7-user-to-child-session)).
5. Graduation criteria: a restart test (start background worker, kill the process, restart, roster shows `offline` then `completed` after a manual resume), board-live tests green, docs updated.

### Data model

`kilo_team_member` (one row per worker; see [Storage](#storage-and-migrations)). The roster includes members of any root session, team or not.

### Endpoint `GET /kilocode/session/{sessionID}/team`

Response `Team`:

```ts
type Team = {
  sessionID: string            // root
  enabled: boolean             // Kilo Swarm on
  team: boolean                // a team record exists (autonomy, grants, checkpoints, work items apply)
  revision: number
  autonomy: "autonomous" | "checkpoints" | "step" | null   // null when team = false
  directories: Grant[]         // K5; [] when team = false
  members: TeamMember[]        // ordered: running first, then by start time desc; max 200
  truncated: boolean
}

type TeamMember = {
  sessionID: string
  parentID: string             // root ID for direct children
  agent: string
  title: string
  directory: string            // absolute; may differ from the root (K5)
  projectID: string
  background: boolean
  state: "running" | "busy" | "retry" | "offline" | "completed" | "error" | "cancelled" | "unknown"
  live: boolean                // a job for it exists in this process
  attention: ("question" | "permission")[]  // pending prompts the user must answer (K7)
  model?: WorkerModel          // K9a
  workItemID?: string          // K8
  timeStarted: number
  timeCompleted?: number
  error?: string               // short, redacted
}
```

`state` reuses the board's `Execution` states. `attention` lists pending `question.asked`/`permission.asked` requests whose `sessionID` is the member, so a client can surface a blocked worker even when nobody has it open.

### Event `team.updated`

```ts
{ type: "team.updated", properties: { sessionID: string /* root */, revision: number } }
```

SDK type `EventTeamUpdated`. Published on member start, state change, attention change, autonomy or grant change. Clients refetch `GET …/team` when `revision` is newer.

### Tools

None. `board_read` participants gain `directory` ([K6](#k6-boards-across-directories)).

## K3 Checkpoints

A checkpoint is a **trusted decision channel**: the coordinator proposes, the user decides through an authenticated route, and the decision resumes the coordinator as user authority. Decisions are never board posts.

### Tool `checkpoint`

Registered for root sessions of a team (hidden otherwise, denied in Task children).

```ts
// parameters
{
  kind: "plan" | "contract" | "decision" | "step"
  title: string                 // 1..200 chars
  body: string                  // markdown, 1..32 KiB
  items?: PlanItem[]            // only for kind = "plan"; becomes work items on approval (K8)
  supersedes?: string           // checkpoint ID this revises after "request_changes"
}

type PlanItem = {
  key: string                   // ^[a-z0-9][a-z0-9-]{0,39}$, unique within the plan
  title: string                 // 1..200 chars
  detail?: string               // ≤ 4 KiB
  directory?: string            // must be granted (K5)
  agent?: string                // intended subagent type
  depends_on?: string[]         // keys of other items in the same plan
}
```

Execution:

1. The runtime stores the checkpoint (`status: "pending"`), publishes `team.checkpoint.updated`, and asks permission `checkpoint` (default `allow`).
2. In `autonomous` mode the checkpoint is immediately `approved` with `decidedBy: "auto"` and the tool returns at once ([K4](#k4-autonomy-modes)). Otherwise the tool call **blocks** until a decision, like the question tool.
3. On a decision, the tool returns a result the model treats as the user's answer:

| Decision | Tool output (model-visible) | Side effects |
|---|---|---|
| `approve` | `The user approved checkpoint "<title>".` + comment if any | `kind = "plan"` with `items`: work items created ([K8](#k8-plan-and-work-items)) |
| `request_changes` | `The user requested changes to "<title>": <comment>. Revise and propose again with supersedes="<id>".` | none |
| `abort` | `The user aborted the run at "<title>". Stop working and give a one-line final answer.` | After the tool result is stored, the root's current turn is interrupted and the team's running background workers are cancelled; open work items become `cancelled`. |

4. If the coordinator's turn is interrupted while waiting (user presses stop, process exits), the checkpoint stays `pending` with `waiting: false`. Deciding it later records the decision and delivers it to the root as a synthetic prompt (same mechanism as background results), which starts a new turn. `abort` on a non-waiting checkpoint only records the decision and cancels workers.
5. Proposing a new checkpoint while another one from the same session is pending fails the tool call ("A checkpoint is already waiting for the user").

Children cannot propose checkpoints in this version (see [Open questions](#open-questions)).

### Data model

```ts
type Checkpoint = {
  id: string                    // "chk_<ulid>"
  sessionID: string             // root
  proposerID: string            // session that called the tool (the root in v1)
  kind: "plan" | "contract" | "decision" | "step"
  title: string
  body: string
  items?: PlanItem[]
  supersedes?: string
  status: "pending" | "approved" | "changes_requested" | "aborted" | "cancelled"
  waiting: boolean              // a live tool call is blocked on it in this process
  decision?: { decision: "approve" | "request_changes" | "abort"; comment?: string }
  decidedBy?: "user" | "auto"
  timeCreated: number
  timeDecided?: number
}
```

`cancelled` is used when the root session is deleted or the checkpoint is superseded without a decision.

### Endpoints

| Method and path | Request | Response |
|---|---|---|
| `GET /kilocode/session/{sessionID}/checkpoints` | query `status?` (repeatable), `limit?` 1..100 (default 50), `before?` (checkpoint ID cursor) | `{ items: Checkpoint[], cursor?: string, hasMore: boolean }`, newest first |
| `GET /kilocode/session/{sessionID}/checkpoints/{checkpointID}` | — | `Checkpoint` |
| `POST /kilocode/session/{sessionID}/checkpoints/{checkpointID}/decision` | `{ decision: "approve" \| "request_changes" \| "abort", comment?: string (≤ 4 KiB) }` | `Checkpoint` (decided) |

Decision errors: 404 unknown checkpoint; 409 `ConflictError` if it is not `pending`; 400 if `request_changes` has no comment.

SDK operation IDs: `kilocode.team.checkpoints`, `kilocode.team.checkpoint`, `kilocode.team.checkpoint.decide`.

### Event `team.checkpoint.updated`

```ts
{ type: "team.checkpoint.updated", properties: { sessionID: string /* root */, checkpoint: Checkpoint } }
```

SDK type `EventTeamCheckpointUpdated`. Published on create, decision, cancel, and when `waiting` changes.

### Sequence

```mermaid
sequenceDiagram
  participant C as Coordinator (root)
  participant S as Server
  participant D as Desktop
  C->>S: checkpoint {kind: plan, title, body, items}
  S-->>D: team.checkpoint.updated (pending, waiting)
  Note over C: tool call blocked
  D->>S: POST …/checkpoints/{id}/decision {approve}
  S-->>D: team.checkpoint.updated (approved)
  S-->>D: team.work.updated (items created)
  S->>C: tool result "The user approved…"
```

## K4 Autonomy modes

### Modes

| Mode | Coordinator must stop for | Enforced by the server |
|---|---|---|
| `autonomous` | nothing; checkpoints are recorded and auto-approved | none |
| `checkpoints` (default for a team) | a `plan` before implementation, a `contract` when workers must agree on interfaces, a `decision` when blocked by a choice only the user can make | `task` for an agent that can edit (its `edit` permission is not `deny`) fails until a `plan` checkpoint is approved |
| `step` | everything in `checkpoints`, plus a `step` checkpoint before each wave of workers | as `checkpoints`, plus every `task` launch requires an **open** approved `step` or `plan` checkpoint; proposing any new checkpoint closes the open one |

Read-only exploration (`explore` and other agents whose `edit` evaluates to `deny`) is always allowed before a plan, so the coordinator can research before planning. Refused task calls return a tool error that tells the coordinator which checkpoint to propose.

### Coordinator instructions

For a team's root session, a system-prompt block (Kilo-owned, inserted next to `BoardContext.instructions`) describes the active mode, the checkpoint kinds and the gating above. An autonomy change takes effect at the coordinator's next provider turn; it does not interrupt a running turn or a pending checkpoint.

### API

`PUT /kilocode/session/{sessionID}/team`

```ts
// request (all fields optional; at least one required)
{
  autonomy?: "autonomous" | "checkpoints" | "step"
  directories?: { path: string; label?: string }[]   // K5, replaces the whole list
  revision?: number                                  // optimistic check; 409 when stale
}
// response: Team
```

The first `PUT` creates the team record (default autonomy `checkpoints`). Set it right after `POST /session` and before the first prompt to start a session in a given mode. Config `swarm.autonomy` makes every new root session a team with that mode. Changing to a less strict mode while a checkpoint is pending leaves the checkpoint pending; switching to `autonomous` does **not** auto-approve it.

Publishes `team.updated`. SDK operation IDs: `kilocode.team.get`, `kilocode.team.update`.

## K7 User to child session

### Sending a message to a worker

`POST /kilocode/session/{sessionID}/steer` where `{sessionID}` is a **worker** (has `parentID`). Fails with 400 for a root session (use `POST /session/{id}/prompt_async`).

```ts
// request
{
  text: string                     // 1..32 KiB
  delivery?: "steer" | "queue"     // default "steer"
}
// response
{
  messageID: string
  delivery: "steer" | "queue"
  state: "running" | "idle"        // worker state when admitted
}
```

The server builds the prompt itself: it uses the worker's own agent, model and variant (so the worker does not switch to the client's primary selection, a bug the TUI works around client-side), and marks the text part `metadata.kind = "subagent_steer"`. The existing client-side marker on `prompt_async` keeps working.

| Delivery | Worker busy | Worker idle |
|---|---|---|
| `steer` | Admitted now; the current turn ends at the next step boundary and the message runs next (today's v1 behaviour). | Starts a new turn. |
| `queue` | Waits until the worker's current run finishes, then runs as the next turn without interrupting. | Starts a new turn. |

### Mirror on the board

Every steer (route or marked `prompt_async`) is mirrored as a **user-authored** board message, replacing today's child-authored post:

```ts
{ from: "user", fromLabel: "User", to: "<parent: 'main' or session ID>", type: "INFO",
  body: "To <worker label>: <text excerpt ≤ ~3.5 KiB>" }
```

`from: "user"` is a reserved identity. Only the server writes it, from an authenticated prompt; agents cannot post as `user`. The coordinator sees it through the normal notice + `board_read`. The mirror is informational: it does not grant permissions or change the coordinator's scope ([Trust model](#trust-and-permission-model)).

### What the parent receives

| Situation | Parent's awaited result |
|---|---|
| Parent's Task call (foreground or background job) still waits for the worker | The result is the worker's final reply after **all** admitted turns, including the user's (today's `drain.wait` behaviour). The task result gains `<user_messages count="N">` listing excerpts of the user's messages, so the coordinator knows the outcome reflects a redirect. |
| Worker already finished (parent's Task call returned) | The user's turn runs; when it completes, the worker posts its final reply to the board as `RESULT` to its parent (authored by the worker, excerpted to 4 KiB). The parent is **not** woken (posts never wake). The worker can still be resumed with `task_id`. |
| User aborts the worker (`POST /session/{id}/abort`) while the parent waits | The parent's result is `<task … state="error">` with "Cancelled by the user", as today. |

### Questions and permission prompts from a worker

- **Open** means the worker session appears in `visible` of at least one live viewer reported through the existing `POST /session/viewed` (120 s TTL).
- While a worker is open, it gets the `question` tool (today it is always denied in children). The tool is evaluated per provider turn, so it appears when the user opens the worker and disappears when they close it.
- A question asked while open stays pending until answered or dismissed. If no viewer has the worker open for 120 s, the question is dismissed and the worker gets "The user is not watching this subagent. Decide yourself or report the open question in your result."
- Permission asks from workers already reach clients (`permission.asked` with the worker `sessionID`); nothing changes except that the roster now flags them in `attention`. Headless `kilo run` still denies them.
- Question and permission routes are **directory-scoped**. For a worker in another directory ([K5](#k5-task-with-a-target-directory)), reply with `?directory=<worker directory>` (the event envelope's `directory`).

### Events

No new event type. The worker's normal `session.*`, `message.*`, `question.*` and `permission.*` events apply; `board.updated` and `team.updated` fire for the mirror and attention changes.

## K5 Task with a target directory

### Tool change

The task tool gains a Kilo parameter:

```ts
directory?: string | null   // absolute path; must be the root's directory, inside it, or inside a grant
```

The description lists the team's grants (`path` and `label`). Without a team, only the root's own directory (and paths inside it) is valid, so existing behaviour is unchanged.

### Grants

Set by the client through `PUT /kilocode/session/{sessionID}/team` (`directories`). Validation when granting:

- absolute, exists, is a directory, resolved with `realpath`;
- not a filesystem root, not the user's home directory itself, not inside Kilo's data or state directories;
- at most 32 grants per team.

The coordinator cannot add grants. A `directory` argument that is not the root directory, inside it, or inside a grant fails with "Directory is not granted to this team: <path>".

### Execution

- The child session is created **in the target directory's instance** (`session.directory = <target>`, its own project), and its prompt loop runs there. It therefore loads that directory's `AGENTS.md`, `.kilo/` config, agents, skills, MCP servers and instructions.
- The background job stays registered in the parent's instance (so `GET /kilocode/background-jobs?sessionID=<parent>` lists it), while the work runs in the child's instance.
- The `kilo_team_member` row records `directory` and `granted: true`; this row is what lets the board accept the cross-directory lineage ([K6](#k6-boards-across-directories)).

### Permissions

- The child's instance boundary is the target directory, so reads and edits inside it follow the agent's normal rules; nothing depends on a global allow-all.
- Inherited: the parent's `deny` rules and Kilo inherited denies (as today). **Not** inherited: the parent's `external_directory` allow rules and any session-level allow-everything. The parent's directory is external to the child.
- Asks inside the target directory reach the user through [K7](#k7-user-to-child-session) while the worker is open, and are flagged in `attention` otherwise.
- Sandbox inheritance (`experimental.sandbox`) uses the target directory as the writable workspace.

## K6 Boards across directories

- **Lineage:** a descendant may differ in `directory` or `project_id` from its parent only if its `kilo_team_member` row has `granted: true`. Otherwise the existing "Session lineage crosses a project or worktree boundary" error stays. The roster CTE uses the same rule.
- **Routing:** board, team, checkpoint and work-item routes always take the **root** session ID and run in the root's directory; the "Session is not in the routed directory" check compares the root session with the routed instance, so it passes for cross-directory teams.
- **Tools:** workers in other directories post and read with their own `sessionID` as today; no directory check is involved.
- **Roster and labels:** `BoardStore.Participant` and `board_read` participants gain `directory` (absolute) and `title`; `label` stays the title. Clients show `title (basename(directory))` when the directory differs from the root.
- **Events:** `board.updated` is published with the root's directory ([Shared conventions](#shared-conventions)).

`BoardMessage` and `SessionBoard` shapes are unchanged.

## K8 Plan and work items

### Data model

```ts
type WorkItem = {
  id: string                 // "wi_<ulid>"
  sessionID: string          // root
  key: string                // from the plan item; unique per team
  checkpointID?: string      // approved plan it came from
  title: string
  detail?: string
  directory?: string
  agent?: string
  ownerID?: string           // worker session working on it
  status: "pending" | "in_progress" | "blocked" | "done" | "failed" | "cancelled"
  dependsOn: string[]        // work item IDs
  note?: string              // last status note, ≤ 1 KiB
  origin: "plan" | "agent"
  position: number
  timeCreated: number
  timeUpdated: number
}

type WorkItems = { sessionID: string; revision: number; items: WorkItem[] }   // max 500 items
```

### Lifecycle

- Created atomically when a `plan` checkpoint with `items` is approved (by the user or automatically). Approving a plan that `supersedes` an earlier approved plan cancels that plan's items that are still `pending`.
- `task` gains an optional Kilo parameter `work_item?: string` (ID or key). Launching a worker with it sets `ownerID` and `in_progress`; the worker finishing sets `done` (success) or `failed` (error) unless an agent already set a final status.
- Agents update items with the `work_item` tool. Abort ([K3](#k3-checkpoints)) cancels open items.
- `blocked` is set only by agents, with a `note`.

### Tool `work_item`

Available to every member of a team that has work items (coordinator and workers).

```ts
{
  action: "update" | "add"
  item?: string                    // ID or key; required for "update"
  status?: "pending" | "in_progress" | "blocked" | "done" | "failed"
  note?: string                    // ≤ 1 KiB
  title?: string                   // required for "add"
  key?: string                     // required for "add"
  depends_on?: string[]            // for "add": IDs or keys
  directory?: string               // for "add": must be granted
}
```

`add` creates `origin: "agent"` items; only the coordinator may add, and in `step` mode adding requires an open approved checkpoint. Workers may only update items they own or items without an owner.

### Endpoints

| Method and path | Request | Response |
|---|---|---|
| `GET /kilocode/session/{sessionID}/work-items` | — | `WorkItems` |
| `POST /kilocode/session/{sessionID}/work-items/{itemID}/cancel` | `{ note?: string }` | `WorkItem` |

SDK operation IDs: `kilocode.team.workItems`, `kilocode.team.workItem.cancel`.

### Event `team.work.updated`

```ts
{ type: "team.work.updated", properties: { sessionID: string /* root */, revision: number, items: WorkItem[] /* changed items only */ } }
```

SDK type `EventTeamWorkUpdated`.

### Fallback when there are no work items

Teams without an approved plan, and sessions that are not teams, have no work items (`items: []`). Clients draw progress from the existing sources: `GET /session/{id}/todo` + `todo.updated` for each session, and task tool parts (`metadata.sessionId`, `background`, `model`) for the worker tree.

## Trust and permission model

| Channel | Who writes it | Authority |
|---|---|---|
| Board messages from agents | Agents, identity set by the runtime | Untrusted peer data. Never wakes agents, never grants permissions. Unchanged. |
| Board messages `from: "user"` | Server only, from an authenticated steer | Authentic but informational. Tells the coordinator what the user told a worker; carries no extra authority. |
| Checkpoint decisions | Authenticated `POST …/decision` only | User authority. Delivered as the `checkpoint` tool result (or a synthetic prompt when nobody is waiting). Never readable or writable through board tools. |
| Steer messages | Authenticated `POST …/steer` or `prompt_async` | A normal user prompt to that worker. |
| Autonomy and grants | Authenticated `PUT …/team` only | User authority; agents cannot change them. |

New permissions:

| Permission | Default | Read-only guards | Notes |
|---|---|---|---|
| `checkpoint` | allow (root sessions of a team) | allowed in `plan`, denied in `ask` | Lets a planning agent propose a plan. Always denied in Task children. |
| `work_item` | allow | denied in `ask` and `plan` | Read-only agents do not change work state. |
| `question` in workers | denied unless the worker is open ([K7](#k7-user-to-child-session)) | unchanged | Computed per provider turn, not stored on the session. |

Inheritance: a parent that denies `checkpoint`, `work_item` or `board_*` passes those denies to children, as `board_*` denies are passed today.

## Storage and migrations

New Kilo tables in `packages/core/src/kilocode/swarm/sql.ts`, one migration per milestone under `packages/core/src/database/migration/` with `kilocode_change` markers (pattern: `20260828074139_kilocode_board.ts`). Existing tables are not altered.

| Table | Key columns | Milestone |
|---|---|---|
| `kilo_team_member` | `session_id` PK (FK session, cascade), `root_session_id`, `parent_session_id`, `agent`, `directory`, `project_id`, `granted` int, `background` int, `state`, `owner` (process token), `model` json, `work_item_id`, `time_started`, `time_updated`, `time_completed`, `error` | K2 (`granted`, `work_item_id` used from K5/K8) |
| `kilo_team` | `root_session_id` PK (FK session, cascade), `autonomy`, `directories` json, `revision`, `work_revision`, `time_created`, `time_updated` | K3+K4 |
| `kilo_checkpoint` | `id` PK, `root_session_id` FK, `proposer_session_id`, `source_message_id`, `source_call_id`, `kind`, `title`, `body`, `items` json, `supersedes`, `status`, `decision` json, `decided_by`, `time_created`, `time_decided`; index `(root_session_id, time_created)` | K3+K4 |
| `kilo_work_item` | `id` PK, `root_session_id` FK, `key` (unique with root), `checkpoint_id`, `title`, `detail`, `directory`, `agent`, `owner_session_id`, `status`, `depends_on` json, `note`, `origin`, `position`, `time_created`, `time_updated` | K8 |

The board tables are unchanged. `kilo_board_message.sender_session_id` may now hold the reserved value `user`.

Deleting the root session cascades to all team rows. Deleting a worker removes its member row and clears `owner_session_id` on its work items.

## Backward compatibility

- **Toggle:** `shared_agent_board` / `KILO_EXPERIMENTAL_SHARED_AGENT_BOARD` keep their meaning and now gate all Swarm team features ([Shared conventions](#shared-conventions)).
- **Existing tools** (`board_post`, `board_read`, `task`) keep their names and parameters; new task parameters (`directory`, `work_item`) are optional. Existing routes keep their paths and response shapes; added fields are optional.
- **Stored data:** no existing table or column changes. Old boards, messages and sessions read the same.
- **Sessions that are not teams** behave exactly as today: no checkpoint tool, no autonomy instructions, no task gating. They still get `board.updated`, the roster and model reporting.
- **Steering:** the `subagent_steer` marker keeps working. The only visible change is that the board mirror is authored by `user` instead of the worker.
- **Capabilities:** `GET /experimental/capabilities` gains `swarm: { boardEvents, team, checkpoints, steer, crossDirectory, workItems, backgroundWorkers }` booleans so clients can feature-detect each milestone.
- **Config:** new keys under `swarm` (`autonomy`, `worker_models`) are mirrored in the cloud config schema (`apps/web/src/app/config.json/extras.ts` in Kilo-Org/cloud).

## VS Code parity

Optional; what the existing SwarmBoard would need:

| Item | Extension work |
|---|---|
| K1 | Add `board.updated` to `sessionScopedTransientEvents` (`src/services/cli-backend/connection-utils.ts`), map it in `mapSSEEventToWebviewMessage`, and peek in `useSwarmBoard` when `revision`/`cleared` changes; keep the poll-driven peek as fallback. |
| K2, K9 | Show the roster (`GET …/team`) in the board popover, with state, directory and model badges. |
| K3, K4 | Checkpoint card with Approve / Request changes / Abort in the session dock; autonomy selector on new sessions. |
| K7 | Use `POST …/steer` instead of `prompt_async` + marker; report open subagent tabs through `session/viewed` (already sent). |
| K5, K6 | Directory label in roster and board avatars; grant UI for Agent Manager worktrees. |
| K8 | Optional task-graph view; fall back to todos. |

JetBrains would need the same, through its existing board probe.

## Milestones

| PR | Items | Contents |
|---|---|---|
| 1 | K1 + K9 | `board.updated`; `WorkerModel` on jobs and tool metadata; `swarm.worker_models` |
| 2 | K2 | `kilo_team_member`, restart reconciliation, `GET …/team`, `team.updated` |
| 3 | K3 + K4 | `kilo_team`, `kilo_checkpoint`, `checkpoint` tool, decision routes, autonomy, `PUT …/team` |
| 4 | K7 | `POST …/steer`, user-authored mirror, `queue` delivery, open-worker questions |
| 5 | K5 + K6 | task `directory`, grants, cross-directory lineage and roster |
| 6 | K8 | `kilo_work_item`, `work_item` tool, work-item routes and event |

Each PR: tests under `packages/opencode/test/kilocode/swarm/` (store tests plus board-live style end-to-end tests with the scripted LLM server), SDK regeneration, kilo-docs updates (Kilo Swarm in settings, tools index, agent-manager orchestration, custom subagents), a changeset, and an update to [Shipped](#shipped).

## Open questions

1. **Default autonomy for non-team sessions.** This draft keeps today's behaviour unless a client or `swarm.autonomy` opts in. Should every root session with Swarm on become a `checkpoints` team instead? That would change behaviour for all VS Code and CLI users.
   *Kilo Desktop:* keep it opt-in. Desktop sets the mode at kickoff through `PUT …/team`; the CLI and VS Code stay unchanged.
2. **Children proposing checkpoints.** Excluded in v1. Should workers be able to ask for a `decision` that routes to the user through the coordinator's queue?
   *Kilo Desktop:* not needed for v1; `attention` plus the open-worker question covers it.
3. **Client-spawned workers.** Should a client be able to start a worker directly (`POST …/team/workers {agent, prompt, directory, model}`) instead of asking the coordinator?
   *Kilo Desktop:* yes, as a later milestone. Desktop's "add an agent in another workspace" needs it; until then Desktop asks the coordinator.
4. **Step gating.** Is server-side refusal of `task` calls in `checkpoints`/`step` modes wanted, or should gating be instructions-only to avoid surprising failures?
   *Kilo Desktop:* keep server-side refusal, in `checkpoints` and `step` only. The multi-workspace prototype showed instructions alone don't stop a model coding before the contract is agreed.
5. **Abort scope.** Abort cancels the root turn, all running workers and open work items. Should it instead only stop the coordinator and leave running workers?
   *Kilo Desktop:* stop everything by default, so Abort means what it says; a "stop the coordinator only" option can come later.
6. **Worker question timeout.** 120 s without a viewer dismisses a worker's question. Is that right, or should questions wait indefinitely and only show in `attention`?
   *Kilo Desktop:* don't dismiss after 120 s; keep the question pending and flagged in `attention`. Desktop shows "needs you" even when the worker's pane is closed.
7. **Coordinator model choice enforcement.** Per-call models outside `swarm.worker_models` stay allowed (they may be user-requested). Should the server reject them when the list is set?
   *Kilo Desktop:* don't reject; reporting `source` (K9a) is enough.
8. **Cross-project sessions in lists.** A worker in another repository belongs to that repository's project. It is a child, so root-session lists hide it, but should project views show it anywhere?
9. **User edits to work items** beyond cancel (reorder, reassign, add).
10. **Doc placement.** This contract lives in `docs/`. The repo also has feature proposals under `packages/kilo-docs/pages/contributing/features/` (published); move a summary there once shipped?
11. **Visibility without cloud presence.** K7 makes a worker's questions depend on `POST /session/viewed`, but `KiloViewers` forwards the viewed session IDs to Kilo's cloud event service whenever the user is signed in. Kilo Desktop doesn't send viewed sessions today and would be adding a new kind of data leaving the machine. Proposal: a local-only visibility signal (a flag on the viewed snapshot, or a separate route) that K7 uses and presence ignores.

## Shipped

Each milestone appends its shipped paths, events and SDK type names here.

### K2 roster, first slice (branch `feat/swarm-team-roster`)

- `GET /kilocode/session/{sessionID}/team` → `Team` (SDK `kilocode.team.get`, types `Team`, `TeamMember`, `WorkerModel`), with session-path routing like the board routes. Errors as in [Shared conventions](#shared-conventions); a worker's ID fails with "Open the team from its owning session."
- `GET /experimental/capabilities` gains `swarm: KiloSwarmCapabilities` (`team: true` while Kilo Swarm is on; the other flags `false`).
- Differences from K2 as specified, to close in the rest of PR 2:
  - The roster is **derived on read** (`src/kilocode/swarm/team.ts`): the board's lineage, the process's jobs and statuses, pending questions and permissions, and each worker's last assistant turn. There is no `kilo_team_member` table yet. A worker whose last turn never finished and that nothing runs is `offline`; one that never ran is `unknown`.
  - `revision` is the newest session or job timestamp in the team, not a stored counter.
  - `WorkerModel` carries `providerID`, `modelID`, `variant` from the worker session; `source` and `skipped` come with K9a.
  - No `team.updated` event yet; clients refetch when a member's session status changes.
  - Members in other directories are not listed (K5/K6).
