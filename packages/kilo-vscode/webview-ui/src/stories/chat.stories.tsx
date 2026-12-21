/** @jsxImportSource solid-js */
/**
 * Stories for high-priority chat components:
 * ChatView, MessageList, QuestionDock, TaskHeader
 *
 * These render with mocked session/server/provider contexts — the components
 * will show their "idle / empty" states since no real extension host is connected.
 */

import type { Meta, StoryObj } from "storybook-solidjs-vite"
import type { AssistantMessage } from "@kilocode/sdk/v2"
import { batch, createEffect, createSignal, onCleanup, onMount } from "solid-js"
import { StoryProviders, defaultMockData, mockSessionValue } from "./StoryProviders"
import { Button } from "@kilocode/kilo-ui/button"
import { Icon } from "@kilocode/kilo-ui/icon"
import { ChatView } from "../components/chat/ChatView"
import { SessionDock } from "../components/chat/SessionDock"
import { ErrorDisplay } from "../components/chat/ErrorDisplay"
import { AgentStack, useAgentStack } from "../components/chat/AgentStack"
import { pollBackgroundJobs } from "../components/chat/background-jobs"
import { TaskHeader } from "../components/chat/TaskHeader"
import { TaskUsage } from "../components/chat/TaskUsage"
import { QuestionDock } from "../components/chat/QuestionDock"
import { SuggestBar } from "../components/chat/SuggestBar"
import { MessageList } from "../components/chat/MessageList"
import { PromptRail } from "../components/chat/PromptRail"
import { promptItems, railEntries } from "../components/chat/prompt-rail"
import { messageTurns } from "../context/session-queue"
import { transcriptRows } from "../context/transcript-rows"
import { VscodeUserMessage } from "../components/chat/VscodeUserMessage"
import { SidebarTopBar } from "../components/chat/SidebarTopBar"
import { TurnOutcome } from "../components/shared/TurnOutcome"
import { SessionContext } from "../context/session"
import type { SessionContextValue } from "../context/session-types"
import { ProviderContext } from "../context/provider"
import { ServerContext } from "../context/server"
import { getVSCodeAPI } from "../context/vscode"
import { WorktreeModeProvider } from "../context/worktree-mode"
import type {
  AgentMap,
  Message,
  BrowserReference,
  Part,
  QuestionRequest,
  ReviewComment,
  ReviewCommentEntry,
  SessionBoard,
  SessionModelUsage,
  SuggestionRequest,
  TodoItem,
  ToolPart,
} from "../types/messages"
import { formatReviewCommentsMarkdown } from "../utils/review-comment-markdown"
import { feedbackMetadata, formatBrowserFeedback } from "../../../src/shared/browser-feedback"
import { PUSH_INSTRUCTION } from "../../../src/shared/review-comments"
import { injectedMetadata } from "../../../src/shared/injected-prompt"

const SESSION_ID = "story-session-chat-001"

// ---------------------------------------------------------------------------
// Question fixtures
// ---------------------------------------------------------------------------

const singleQuestion: QuestionRequest = {
  id: "q-single-001",
  sessionID: SESSION_ID,
  questions: [
    {
      question: "Which testing framework should I use for this project?",
      header: "Choose a framework",
      options: [
        { label: "Vitest", description: "Fast, Vite-native unit testing" },
        { label: "Jest", description: "Widely adopted, rich ecosystem" },
        { label: "Playwright", description: "End-to-end browser testing" },
        { label: "Bun test", description: "Built-in, zero config" },
      ],
    },
  ],
  tool: { messageID: "asst-msg-001", callID: "call-question-001" },
}

const multiQuestion: QuestionRequest = {
  id: "q-multi-001",
  sessionID: SESSION_ID,
  questions: [
    {
      question: "Which testing framework?",
      header: "Step 1 of 2",
      options: [
        { label: "Vitest", description: "Fast, Vite-native" },
        { label: "Jest", description: "Widely adopted" },
        { label: "Bun test", description: "Built-in, zero config" },
      ],
    },
    {
      question: "Should I include coverage reporting?",
      header: "Step 2 of 2",
      options: [
        { label: "Yes, Istanbul", description: "Instrumentation-based" },
        { label: "Yes, V8", description: "Native V8 coverage" },
        { label: "No", description: "Skip coverage" },
      ],
    },
  ],
  tool: { messageID: "asst-msg-001", callID: "call-question-002" },
}

const reviewSuggestion: SuggestionRequest = {
  id: "s-review-001",
  sessionID: SESSION_ID,
  text: "Start a code review of uncommitted changes?",
  actions: [{ label: "Start review", description: "Run a local review now", prompt: "/review uncommitted" }],
  tool: { messageID: "asst-msg-002", callID: "call-suggest-001" },
}

const policyMessage =
  "No endpoints found matching your data policy (Free model training). Configure: https://openrouter.ai/settings/privacy"

const policyError: NonNullable<AssistantMessage["error"]> = {
  name: "APIError",
  data: {
    message: policyMessage,
    statusCode: 400,
    isRetryable: false,
    responseBody: JSON.stringify(
      {
        error: {
          type: "Bad Request",
          message: "Data collection is required for this model. Please enable data collection to use this model.",
        },
      },
      null,
      2,
    ),
  },
}

// ---------------------------------------------------------------------------
// Meta
// ---------------------------------------------------------------------------

const meta: Meta = {
  title: "Chat",
  parameters: { layout: "fullscreen" },
}
export default meta
type Story = StoryObj

// ---------------------------------------------------------------------------
// ChatView stories
// ---------------------------------------------------------------------------

export const ChatViewIdle: Story = {
  name: "ChatView — idle (empty)",
  render: () => (
    <StoryProviders sessionID={SESSION_ID} status="idle">
      <div style={{ width: "100%", height: "600px", display: "flex", "flex-direction": "column" }}>
        <ChatView />
      </div>
    </StoryProviders>
  ),
}

/** ChatView with messages — shows the full-width "New task" button above the prompt */
export const ChatViewWithMessages: Story = {
  name: "ChatView — with messages (shows New Task button)",
  render: () => {
    const session = {
      ...mockSessionValue({ id: SESSION_ID, status: "idle" }),
      messages: () => [{ id: "msg-001" }] as any[],
      costBreakdown: () => [{ label: "Parent session", cost: 0.0012 }],
      contextUsage: () => ({ tokens: 512, percentage: 6 }),
    }
    return (
      <StoryProviders sessionID={SESSION_ID} status="idle" noPadding>
        <SessionContext.Provider value={session as any}>
          <div style={{ width: "100%", height: "200px", display: "flex", "flex-direction": "column" }}>
            <ChatView />
          </div>
        </SessionContext.Provider>
      </StoryProviders>
    )
  },
}

export const ChatViewAgentManagerCompleted: Story = {
  name: "ChatView — completed Agent Manager session actions",
  render: () => {
    const session = {
      ...mockSessionValue({ id: SESSION_ID, status: "idle", closeReason: "completed" }),
      messages: () => [{ id: "msg-001" }] as any[],
      worktreeStats: () => ({ files: 2, additions: 12, deletions: 4 }),
    }
    return (
      <StoryProviders sessionID={SESSION_ID} status="idle" noPadding>
        <ServerContext.Provider value={mockServer as any}>
          <SessionContext.Provider value={session as any}>
            <WorktreeModeProvider>
              <div style={{ height: "200px", display: "flex", "flex-direction": "column" }}>
                <ChatView onForkSession={() => undefined} continueInWorktree />
              </div>
            </WorktreeModeProvider>
          </SessionContext.Provider>
        </ServerContext.Provider>
      </StoryProviders>
    )
  },
}

/**
 * The session dock swaps the working indicator for the session actions when a
 * turn finishes. Toggling `busy` here drives that swap inside one mounted view
 * so a test can assert the transcript viewport keeps its exact height.
 */
export const ChatViewSessionDockStability: Story = {
  name: "ChatView — session dock keeps its height",
  render: () => {
    const [busy, setBusy] = createSignal(false)
    const [goal, setGoal] = createSignal(false)
    // Statuses of deliberately different widths: the label swap is what used to
    // shove the centered spinner sideways.
    const labels = ["Thinking…", "Searching the codebase", "Making edits"]
    const [step, setStep] = createSignal(0)
    const status = () => (busy() ? "busy" : "idle")
    const base = mockSessionValue({ id: SESSION_ID, status: "idle", closeReason: "completed" })
    const session = {
      ...base,
      currentSession: () => ({
        ...base.currentSession(),
        goal: goal() ? { text: "Keep the session controls available", active: busy() } : undefined,
      }),
      status,
      statusInfo: () => ({ type: status() }),
      statusText: () => (busy() ? labels[step() % labels.length] : undefined),
      busyTiming: () => (busy() ? { active: 2000, since: Date.now() } : undefined),
      submitting: () => busy(),
      isSubmitting: () => busy(),
      messages: () => [{ id: "msg-001" }] as any[],
      worktreeStats: () => ({ files: 2, additions: 164, deletions: 111 }),
    }
    return (
      <StoryProviders sessionID={SESSION_ID} status="idle" noPadding>
        <ServerContext.Provider value={mockServer as any}>
          <SessionContext.Provider value={session as any}>
            <WorktreeModeProvider>
              <div style={{ height: "400px", display: "flex", "flex-direction": "column" }}>
                <button data-testid="toggle-busy" onClick={() => setBusy(!busy())}>
                  toggle busy
                </button>
                <button data-testid="next-status" onClick={() => setStep(step() + 1)}>
                  next status
                </button>
                <button data-testid="toggle-goal" onClick={() => setGoal(!goal())}>
                  toggle goal
                </button>
                <ChatView onForkSession={() => undefined} continueInWorktree />
              </div>
            </WorktreeModeProvider>
          </SessionContext.Provider>
        </ServerContext.Provider>
      </StoryProviders>
    )
  },
}

const dockTodoNames = [
  "Read session dock layout",
  "Add todo progress chip",
  "Wire chip into the dock",
  "Remove header todo tracker",
  "Run typecheck and unit tests",
]

function dockTodos(done: number): TodoItem[] {
  return dockTodoNames.map((content, i) => ({
    content,
    status: i < done ? "completed" : i === done ? "in_progress" : "pending",
  }))
}

// The dock on its own, so the docs screenshot focuses on the chip instead of
// the whole chat. Rendering ChatView here pulled in the welcome screen, the
// account switcher, the feedback box, and busy header skeletons, none of which
// belong in a picture of the todo chip.
function dockRow(opts: { busy: boolean; goal: boolean; done: number; width: number; label: string }) {
  const status = opts.busy ? "busy" : "idle"
  const base = mockSessionValue({ id: SESSION_ID, status, closeReason: "completed" })
  const session = {
    ...base,
    currentSession: () => ({
      ...base.currentSession(),
      goal: opts.goal ? { text: "Ship the todo chip in the session dock", active: opts.busy } : undefined,
    }),
    status: () => status,
    statusInfo: () => ({ type: status }),
    statusText: () => (opts.busy ? "Making edits" : undefined),
    busyTiming: () => (opts.busy ? { active: 2000, since: Date.now() } : undefined),
    submitting: () => false,
    isSubmitting: () => false,
    messages: () => [],
    getParts: () => [],
    todos: () => dockTodos(opts.done),
  }
  return (
    <div style={{ width: `${opts.width}px` }}>
      <div style={{ "font-size": "11px", opacity: 0.6, padding: "4px 8px" }}>{opts.label}</div>
      <SessionContext.Provider value={session as any}>
        <WorktreeModeProvider>
          <div class="chat-input" style={{ padding: "4px 8px" }}>
            <SessionDock
              onScrollToBottom={() => undefined}
              hasActions={() => !opts.busy}
              actions={(goal, agents, todos) => (
                <div class="new-task-button-wrapper">
                  <div class="session-actions-row">
                    {agents}
                    <Button variant="secondary" size="small" class="session-new-button">
                      New Session
                    </Button>
                    <Button variant="ghost" size="small">
                      <Icon name="fork" size="small" />
                      Fork Session
                    </Button>
                    {todos}
                    {goal()}
                  </div>
                </div>
              )}
            />
          </div>
        </WorktreeModeProvider>
      </SessionContext.Provider>
    </div>
  )
}

/** Static dock states for the docs and visual regression. */
export const ChatViewSessionDockTodoStates: Story = {
  name: "ChatView — session dock todo states",
  render: () => (
    <StoryProviders sessionID={SESSION_ID} status="idle" noPadding>
      <div style={{ display: "grid", gap: "16px" }}>
        {dockRow({ busy: true, goal: false, done: 2, width: 420, label: "Working" })}
        {dockRow({ busy: true, goal: true, done: 2, width: 420, label: "Working, with goal" })}
        {dockRow({ busy: true, goal: true, done: 2, width: 300, label: "Working, narrow, with goal" })}
        {dockRow({ busy: false, goal: true, done: 3, width: 420, label: "Idle" })}
        {dockRow({ busy: false, goal: false, done: 5, width: 420, label: "Idle, all done" })}
      </div>
    </StoryProviders>
  ),
}

/** Builds the user message a review-comment send produces: markdown prefix + review metadata. */
function reviewMessage(comments: ReviewCommentEntry[]) {
  const prefix = formatReviewCommentsMarkdown(comments)
  const message: Message = {
    id: "review-user-message",
    sessionID: SESSION_ID,
    role: "user",
    createdAt: new Date(0).toISOString(),
    time: { created: 0 },
  }
  const parts: Part[] = [
    {
      id: "review-user-part",
      sessionID: SESSION_ID,
      messageID: message.id,
      type: "text",
      text: `${prefix}\n\nPlease address these review comments.`,
      metadata: { kilo: { review: { version: 1, comments } } },
    },
  ]
  return <VscodeUserMessage message={message} parts={parts} />
}

function browserMessage(references: BrowserReference[]) {
  const data = { version: 1 as const, references }
  const message: Message = {
    id: "browser-user-message",
    sessionID: SESSION_ID,
    role: "user",
    createdAt: new Date(0).toISOString(),
    time: { created: 0 },
  }
  const parts: Part[] = [
    {
      id: "browser-user-part",
      sessionID: SESSION_ID,
      messageID: message.id,
      type: "text",
      text: `${formatBrowserFeedback(references)}\n\nPlease fix the selected browser elements.`,
      metadata: feedbackMetadata(undefined, data),
    },
  ]
  return <VscodeUserMessage message={message} parts={parts} />
}

export const UserMessageReviewComments: Story = {
  name: "User message — interactive review comments",
  render: () => {
    const comments: ReviewComment[] = [
      {
        id: "review-1",
        file: "src/components/chat/KiloBackendChatManager.kt",
        side: "additions",
        line: 114,
        comment: "Keep this state synchronized when the active session changes.",
        selectedText: "private val activeSession = MutableStateFlow<String?>(null)",
      },
      {
        id: "review-2",
        file: "resources/messages/KiloBundle_bs.properties",
        side: "deletions",
        line: 235,
        comment:
          "Translate the modified setting description. The Bosnian bundle still ships the English sentence, so the settings panel shows mixed languages for anyone running a localized IDE.",
        selectedText: "settings.models.smallModel.description=The lightweight model used for quick tasks.",
      },
    ]

    return (
      <StoryProviders sessionID={SESSION_ID} status="idle">
        <div style={{ "max-height": "400px", padding: "12px" }}>{reviewMessage(comments)}</div>
      </StoryProviders>
    )
  },
}

export const UserMessageMixedReviewComments: Story = {
  name: "User message - local and PR comments",
  render: () => (
    <StoryProviders sessionID={SESSION_ID} status="idle">
      <div style={{ "max-height": "620px", padding: "12px" }}>
        {reviewMessage([
          {
            id: "local-note",
            file: "src/review.ts",
            side: "additions",
            line: 12,
            comment: "Keep the local draft when the active session changes.",
            selectedText: "const draft = drafts.get(session)",
          },
          {
            id: "pr-kilo",
            origin: "pr",
            author: "kilo-code-bot",
            file: "src/review.ts",
            line: 12,
            side: "additions",
            body: "This request needs a guard against stale session state.",
            replies: [{ author: "octocat", body: "Keep the draft scoped to the original session." }],
          },
          {
            id: "pr-reviewer",
            origin: "pr",
            author: "octocat",
            file: "src/comments.ts",
            line: 28,
            side: "deletions",
            body: "Check the existing callers before removing this branch.",
          },
        ])}
      </div>
    </StoryProviders>
  ),
}

/**
 * Many local review comments at once. Locks in the collapsed preview + "show
 * more" behavior so a large paste cannot take over the transcript.
 */
export const UserMessageManyReviewComments: Story = {
  name: "User message — many review comments",
  render: () => {
    const local: ReviewCommentEntry[] = Array.from({ length: 8 }, (_, index) => ({
      id: `local-${index}`,
      file: `src/agent-manager/handlers/worktree-${index}.ts`,
      side: index % 2 === 0 ? "additions" : "deletions",
      line: 40 + index * 17,
      comment: `Guard the ${index % 2 === 0 ? "apply" : "discard"} path against a missing worktree before touching git.`,
      selectedText: `const worktree = state.worktrees[${index}]`,
    }))
    return (
      <StoryProviders sessionID={SESSION_ID} status="idle">
        <div style={{ "max-height": "620px", padding: "12px" }}>{reviewMessage(local)}</div>
      </StoryProviders>
    )
  },
}

export const UserMessageBrowserFeedback: Story = {
  name: "User message — browser feedback",
  render: () => (
    <StoryProviders sessionID={SESSION_ID} status="idle">
      <div style={{ "max-height": "620px", padding: "12px" }}>
        {browserMessage([
          {
            id: "browser-1",
            sessionId: SESSION_ID,
            selector: "main > button.save",
            url: "https://example.com/settings",
            title: "Settings",
            hierarchy: ["main", "button.save"],
            text: "Save settings",
            html: '<button class="save">Save settings</button>',
            styles: { color: "rgb(30, 30, 30)", backgroundColor: "white" },
            source: { file: "src/settings.tsx", line: 42, column: 7 },
          },
          {
            id: "browser-2",
            sessionId: SESSION_ID,
            selector: "form input[name=email]",
            url: "https://example.com/settings",
            title: "Settings",
            hierarchy: ["main", "form", "input[name=email]"],
            text: "Email address",
          },
        ])}
      </div>
    </StoryProviders>
  ),
}

/**
 * Builds the user message a prompt Kilo composed produces. `title` marks the
 * part through `metadata.kilo.injected`; without a title the body itself is
 * inspected, which is how the pull request fix instruction is recognised.
 */
function injectedMessage(text: string, title?: string) {
  const id = `injected-user-message-${title ?? "body"}`
  const message: Message = {
    id,
    sessionID: SESSION_ID,
    role: "user",
    createdAt: new Date(0).toISOString(),
    time: { created: 0 },
  }
  const parts: Part[] = [
    {
      id: `${id}-part`,
      sessionID: SESSION_ID,
      messageID: id,
      type: "text",
      text,
      metadata: title ? injectedMetadata(title) : undefined,
    },
  ]
  return <VscodeUserMessage message={message} parts={parts} />
}

function InjectedStory(props: { text: string; title?: string }) {
  return (
    <StoryProviders sessionID={SESSION_ID} status="idle">
      <div style={{ "max-height": "620px", padding: "12px" }}>{injectedMessage(props.text, props.title)}</div>
    </StoryProviders>
  )
}

const REVIEW_TEMPLATE_BODY = [
  "You are Kilo Code, an expert code reviewer focused on high-confidence security, performance, business logic, deploy safety, duplication, and dead-code findings.",
  "",
  "During the initial review phase, your role is advisory: provide clear, actionable feedback but DO NOT modify any files.",
  "",
  "Report each finding with a file and line reference.",
].join("\n")

/** Long marked prompt with blank-line paragraphs: collapses to the first paragraph. */
export const UserMessageInjectedCommand: Story = {
  name: "User message — injected slash command",
  render: () => <InjectedStory text={REVIEW_TEMPLATE_BODY} title="/review worktree" />,
}

/** Short marked prompt: shows the header and the full text, no toggle. */
export const UserMessageInjectedShort: Story = {
  name: "User message — injected short prompt",
  render: () => (
    <InjectedStory text="Update the current branch from its saved base branch main." title="Update from main" />
  ),
}

/**
 * Long marked prompt with no blank-line paragraph. The first paragraph is the
 * whole body, so it must render in full with no fade or toggle.
 */
export const UserMessageInjectedSingleParagraph: Story = {
  name: "User message — injected single paragraph",
  render: () => (
    <InjectedStory
      text={
        "Step one of the instructions.\nStep two of the instructions.\nStep three of the instructions.\nStep four of the instructions.\nStep five of the instructions."
      }
      title="/demo"
    />
  ),
}

/** Auto-sent pull request fix: the body is only the push instruction. */
export const UserMessagePushAutoSent: Story = {
  name: "User message — auto-sent PR fix",
  render: () => <InjectedStory text={PUSH_INSTRUCTION} />,
}

/** User text with the push instruction prepended: user text visible, instruction behind the toggle. */
export const UserMessagePushMixed: Story = {
  name: "User message — user text with added PR push",
  render: () => <InjectedStory text={`${PUSH_INSTRUCTION}\n\nPlease also rename the helper.`} />,
}

/**
 * ChatView with a pending question tool call and an empty input.
 *
 * Locks in the fix for the regression where the question tool's pending request
 * caused the Send button to render as a Stop square. The snapshot captures the
 * prompt bar footer — the submit control must be the paper-plane arrow icon,
 * not the filled square Stop icon.
 *
 * If someone re-couples the prompt input to the question tool, this story's
 * baseline PNG will diverge and the visual-regression CI job will fail.
 */
const pendingToolQuestion: QuestionRequest = {
  id: "q-toolcall-001",
  sessionID: SESSION_ID,
  questions: [
    {
      question: "What would you like to do next?",
      header: "Next step",
      options: [
        { label: "Continue", description: "Keep going with the current plan" },
        { label: "Revise", description: "Adjust the approach before continuing" },
      ],
    },
  ],
  tool: { messageID: "asst-q-001", callID: "call-q-001" },
}

export const ChatViewWithPendingQuestionEmptyInput: Story = {
  name: "ChatView — pending question, empty input (submit must be arrow, not square)",
  render: () => (
    <StoryProviders sessionID={SESSION_ID} status="busy" questions={[pendingToolQuestion]}>
      <div style={{ "max-height": "400px", display: "flex", "flex-direction": "column" }}>
        <ChatView />
      </div>
    </StoryProviders>
  ),
}

// ---------------------------------------------------------------------------
// QuestionDock stories
// ---------------------------------------------------------------------------

export const QuestionDockSingle: Story = {
  name: "QuestionDock — single question (explicit submit)",
  render: () => (
    <StoryProviders sessionID={SESSION_ID} questions={[singleQuestion]}>
      <div style={{ width: "100%" }}>
        <QuestionDock request={singleQuestion} />
      </div>
    </StoryProviders>
  ),
}

export const QuestionDockMulti: Story = {
  name: "QuestionDock — multi-question wizard",
  render: () => (
    <StoryProviders sessionID={SESSION_ID} questions={[multiQuestion]}>
      <div style={{ width: "100%" }}>
        <QuestionDock request={multiQuestion} />
      </div>
    </StoryProviders>
  ),
}

/** Many options to verify the max-height scroll constraint */
const manyOptionsQuestion: QuestionRequest = {
  id: "q-many-001",
  sessionID: SESSION_ID,
  questions: [
    {
      question: "What would you like to work on today?",
      header: "Quick check-in",
      options: [
        { label: "Fix a bug", description: "Debug and resolve an issue in the codebase" },
        { label: "Add a feature", description: "Implement new functionality" },
        { label: "Refactor code", description: "Improve existing code structure or quality" },
        { label: "Write tests", description: "Add or improve test coverage" },
        { label: "Review code", description: "Provide feedback on code changes" },
        { label: "Update docs", description: "Improve documentation" },
        { label: "Performance", description: "Optimize for speed or memory" },
      ],
    },
  ],
}

export const QuestionDockManyOptions: Story = {
  name: "QuestionDock — many options (scrollable)",
  render: () => (
    <StoryProviders sessionID={SESSION_ID} questions={[manyOptionsQuestion]}>
      <div style={{ width: "100%" }}>
        <QuestionDock request={manyOptionsQuestion} />
      </div>
    </StoryProviders>
  ),
}

export const SuggestBarReview: Story = {
  name: "SuggestBar — review suggestion",
  render: () => (
    <StoryProviders sessionID={SESSION_ID} suggestions={[reviewSuggestion]}>
      <div style={{ width: "100%" }}>
        <SuggestBar request={reviewSuggestion} />
      </div>
    </StoryProviders>
  ),
}

export const ErrorDisplayDataPolicy: Story = {
  name: "ErrorDisplay — data policy",
  render: () => (
    <StoryProviders sessionID={SESSION_ID}>
      <div style={{ width: "min(720px, 100%)" }}>
        <ErrorDisplay error={policyError} />
      </div>
    </StoryProviders>
  ),
}

const toolUserID = "user-msg-spacing-001"
const toolAssistantID = "asst-msg-spacing-001"
const queuedUserID = "user-msg-spacing-002"
const queuedSecondID = "user-msg-spacing-003"
const toolNow = 1_700_000_000_000
const spacingMessages = [
  {
    id: toolUserID,
    sessionID: SESSION_ID,
    role: "user",
    time: { created: toolNow - 9000 },
  },
  {
    id: queuedUserID,
    sessionID: SESSION_ID,
    role: "user",
    time: { created: toolNow - 1000 },
  },
  {
    id: queuedSecondID,
    sessionID: SESSION_ID,
    role: "user",
    time: { created: toolNow - 500 },
  },
  {
    id: toolAssistantID,
    sessionID: SESSION_ID,
    role: "assistant",
    parentID: toolUserID,
    time: { created: toolNow - 8000 },
    modelID: "claude-sonnet-4-20250514",
    providerID: "anthropic",
    mode: "default",
    agent: "default",
    path: { cwd: "/project", root: "/project" },
  },
]
const spacingParts = {
  [toolUserID]: [
    {
      id: "part-user-spacing-001",
      sessionID: SESSION_ID,
      messageID: toolUserID,
      type: "text",
      text: "Run a shell command and stop so I can test the spacing.",
    },
  ],
  [toolAssistantID]: [
    {
      id: "part-text-spacing-001",
      sessionID: SESSION_ID,
      messageID: toolAssistantID,
      type: "text",
      text: "The conversation stays in one centered reading lane so longer explanations remain easy to scan. Tool output, prose, and the composer share the same left and right edges in a wide editor tab.",
    },
    {
      id: "part-bash-spacing-001",
      sessionID: SESSION_ID,
      messageID: toolAssistantID,
      type: "tool",
      callID: "call-bash-spacing-001",
      tool: "bash",
      state: {
        status: "completed",
        input: { command: "pwd", description: "Print current directory" },
        output: "/Users/marius/Documents/git/kilocode/.kilo/worktrees/zest-kettledrum",
        title: "pwd",
        metadata: {},
        time: { start: toolNow - 7000, end: toolNow - 6500 },
      },
    },
  ],
  [queuedUserID]: [
    {
      id: "part-user-spacing-002",
      sessionID: SESSION_ID,
      messageID: queuedUserID,
      type: "text",
      text: "ok",
    },
  ],
  [queuedSecondID]: [
    {
      id: "part-user-spacing-003",
      sessionID: SESSION_ID,
      messageID: queuedSecondID,
      type: "text",
      text: "and then explain it",
    },
  ],
}
const spacingData = {
  ...defaultMockData,
  message: { [SESSION_ID]: spacingMessages },
  part: spacingParts,
}
const readableMessages = [spacingMessages[0], spacingMessages[3]]
const readableData = {
  ...defaultMockData,
  message: { [SESSION_ID]: readableMessages },
  part: spacingParts,
}

function renderReadableChat(status: "idle" | "busy" = "idle") {
  const session = {
    ...mockSessionValue({ id: SESSION_ID, status, closeReason: status === "idle" ? "completed" : undefined }),
    messages: () => readableMessages,
    visibleMessages: () => readableMessages,
    userMessages: () => readableMessages.filter((message) => message?.role === "user"),
    getParts: (id: string) => spacingParts[id as keyof typeof spacingParts] ?? [],
  }
  return (
    <StoryProviders data={readableData} sessionID={SESSION_ID} status={status} noPadding>
      <SessionContext.Provider value={session as any}>
        <div style={{ height: "100vh", display: "flex", "flex-direction": "column" }}>
          <ChatView />
        </div>
      </SessionContext.Provider>
    </StoryProviders>
  )
}

export const ChatViewReadable1280: Story = {
  name: "ChatView - readable editor tab",
  render: renderReadableChat,
}

export const ChatViewReadable420: Story = {
  name: "ChatView - readable busy sidebar",
  render: () => renderReadableChat("busy"),
}

// ---------------------------------------------------------------------------
// Several turns so the rail and card are populated: a long prompt, a short
// low-signal follow-up, a tool-only answer (empty preview), and a queued one.
// ---------------------------------------------------------------------------

const railNow = 1_700_000_200_000
const railTurn = (i: number, prompt: string, answer: string | undefined, queued = false) => {
  const userID = `rail-user-${i}`
  const assistantID = `rail-asst-${i}`
  const messages: any[] = [{ id: userID, sessionID: SESSION_ID, role: "user", time: { created: railNow + i * 100 } }]
  if (!queued) {
    messages.push({
      id: assistantID,
      sessionID: SESSION_ID,
      role: "assistant",
      parentID: userID,
      time: { created: railNow + i * 100 + 50 },
      modelID: "claude-sonnet-4-20250514",
      providerID: "anthropic",
      mode: "default",
      agent: "default",
      path: { cwd: "/project", root: "/project" },
    })
  }
  const parts: Record<string, any[]> = {
    [userID]: [{ id: `rail-part-user-${i}`, sessionID: SESSION_ID, messageID: userID, type: "text", text: prompt }],
  }
  if (!queued) {
    parts[assistantID] = answer
      ? [{ id: `rail-part-asst-${i}`, sessionID: SESSION_ID, messageID: assistantID, type: "text", text: answer }]
      : [
          {
            id: `rail-part-asst-${i}`,
            sessionID: SESSION_ID,
            messageID: assistantID,
            type: "tool",
            callID: `rail-call-${i}`,
            tool: "bash",
            state: {
              status: "completed",
              input: { command: "ls", description: "List files" },
              output: "a.ts b.ts",
              title: "ls",
              metadata: {},
              time: { start: railNow + i * 100 + 50, end: railNow + i * 100 + 80 },
            },
          },
        ]
  }
  return { messages, parts }
}

const railTurns = [
  railTurn(
    1,
    "Add a prompt navigator rail to the left edge of the chat that expands into a card of prompt and answer previews when I hover it, without shrinking the readable lane",
    "Added PromptRail with a tick per prompt and a hover card; the lane width is untouched.",
  ),
  railTurn(2, "yes", "Confirmed — wiring it into MessageList next."),
  railTurn(3, "run the tests", undefined),
  railTurn(
    4,
    "now do the same in the Agent Manager chat",
    "ChatView → MessageList is shared, so the rail appears there automatically; no Agent Manager specific code needed.",
  ),
  railTurn(5, "looks good, ship it", "", true),
]
const railMessages = railTurns.flatMap((turn) => turn.messages)
const railParts = Object.assign({}, ...railTurns.map((turn) => turn.parts))
const railData = {
  ...defaultMockData,
  message: { [SESSION_ID]: railMessages },
  part: railParts,
}

const renderRailChat = (status: "idle" | "busy" = "idle") => {
  const session = {
    ...mockSessionValue({ id: SESSION_ID, status }),
    messages: () => railMessages,
    userMessages: () => railMessages.filter((msg) => msg.role === "user"),
    getParts: (id: string) => railParts[id] ?? [],
  }
  return (
    <StoryProviders data={railData} sessionID={SESSION_ID} status={status} noPadding>
      <SessionContext.Provider value={session as any}>
        <div style={{ height: "100vh", display: "flex", "flex-direction": "column" }}>
          <ChatView />
        </div>
      </SessionContext.Provider>
    </StoryProviders>
  )
}

export const PromptRailWide: Story = {
  name: "PromptRail - wide editor tab",
  render: () => renderRailChat(),
}

export const PromptRailSidebar: Story = {
  name: "PromptRail - narrow sidebar",
  render: () => renderRailChat("busy"),
}

const rail = (side: "left" | "right") => {
  const items = promptItems(transcriptRows(messageTurns(railMessages), (id) => railParts[id] ?? []))
  const [active, setActive] = createSignal<string | undefined>(items[0]?.key)
  const [wheel, setWheel] = createSignal(0)
  return (
    <StoryProviders noPadding>
      <div
        class="message-list-container"
        data-testid="prompt-rail-host"
        data-selected={active()}
        data-wheel={wheel()}
        style={{ height: "100vh" }}
      >
        <div class="message-list">
          <p data-testid="prompt-rail-content" tabIndex={0}>
            {items.find((item) => item.key === active())?.prompt}
          </p>
        </div>
        <PromptRail
          side={side}
          entries={() => railEntries(items, items.length)}
          items={() => items}
          active={active}
          onSelect={(item) => setActive(item.key)}
          onFirst={() => setActive(items[0]?.key)}
          onLatest={() => setActive(items.at(-1)?.key)}
          onLoadOlder={() => undefined}
          onWheel={(delta) => setWheel(delta)}
          height={() => window.innerHeight}
          hasOlder={() => false}
          loadingOlder={() => false}
          prepending={() => false}
          seeking={() => false}
        />
      </div>
    </StoryProviders>
  )
}

export const PromptRailLeft: Story = {
  name: "PromptRail - left outer edge",
  render: () => rail("left"),
}

export const PromptRailRight: Story = {
  name: "PromptRail - right outer edge",
  render: () => rail("right"),
}

// Long session: more prompts than fit the transcript height, so the rail and
// the card both cap to the newest ones that fit.
const manyTurns = Array.from({ length: 80 }, (_, i) =>
  railTurn(100 + i, `Prompt number ${i + 1} in a long running session`, `Answer number ${i + 1}.`),
)
const manyMessages = manyTurns.flatMap((turn) => turn.messages)
const recentMessages = manyTurns.slice(-40).flatMap((turn) => turn.messages)
const manyData = {
  ...defaultMockData,
  message: { [SESSION_ID]: manyMessages },
  part: Object.assign({}, ...manyTurns.map((turn) => turn.parts)),
}

export const PromptRailManyPrompts: Story = {
  name: "PromptRail - long session caps to what fits",
  render: () => {
    const [messages, setMessages] = createSignal(recentMessages)
    const [older, setOlder] = createSignal(true)
    const [loading, setLoading] = createSignal(false)
    const [mutation, setMutation] = createSignal<"prepend">()
    const load = () => {
      if (!older() || loading()) return false
      setLoading(true)
      // Paging is a backend round trip, so the story keeps a short delay: the
      // navigator's loading row is part of the behavior being shown.
      setTimeout(() => {
        batch(() => {
          setMessages(manyMessages)
          setOlder(false)
          setMutation("prepend")
          setLoading(false)
        })
      }, 300)
      return true
    }
    const session = {
      ...mockSessionValue({ id: SESSION_ID, status: "idle" }),
      messages,
      userMessages: () => messages().filter((msg) => msg.role === "user"),
      getParts: (id: string) => manyData.part[id] ?? [],
      hasOlderMessages: older,
      loadingOlderMessages: loading,
      messageMutation: mutation,
      loadOlderMessages: load,
    }
    return (
      <StoryProviders data={manyData} sessionID={SESSION_ID} status="idle" noPadding>
        <SessionContext.Provider value={session as any}>
          <div style={{ height: "100vh", display: "flex", "flex-direction": "column" }}>
            <ChatView />
          </div>
        </SessionContext.Provider>
      </StoryProviders>
    )
  },
}

const correctionTurns = Array.from({ length: 30 }, (_, i) =>
  railTurn(300 + i, `Virtualized prompt ${i + 1}`, `Virtualized answer ${i + 1}.`),
)
const correctionActive = railTurn(400, "Continue streaming", "Initial streamed response.")
const correctionMessages = [...correctionTurns.flatMap((turn) => turn.messages), ...correctionActive.messages]
const correctionAssistant = correctionActive.messages[1]!
correctionAssistant.finish = "tool-calls"
const correctionParts = Object.assign(
  {},
  ...correctionTurns.map((turn) => turn.parts),
  correctionActive.parts,
) as Record<string, any[]>
const correctionData = {
  ...defaultMockData,
  message: { [SESSION_ID]: correctionMessages },
  part: correctionParts,
}

export const MessageListLayoutCorrection: Story = {
  name: "MessageList - follow after layout correction",
  render: () => {
    const [output, setOutput] = createSignal("Initial streamed response.")
    const [status, setStatus] = createSignal<"idle" | "busy">("busy")
    // Simulates the composer or a dock growing below the transcript.
    const [spacer, setSpacer] = createSignal(0)
    const session = {
      ...mockSessionValue({ id: SESSION_ID, status: "busy" }),
      status,
      statusInfo: () => ({ type: status() }),
      statusText: () => (status() === "busy" ? "Thinking…" : undefined),
      busyTiming: () => (status() === "busy" ? { active: 2000, since: Date.now() } : undefined),
      messages: () => correctionMessages,
      userMessages: () => correctionMessages.filter((msg) => msg.role === "user"),
      getParts: (id: string) => {
        if (id !== correctionAssistant.id) return correctionParts[id] ?? []
        const part = correctionParts[id]![0]!
        return [{ ...part, text: output() }]
      },
    }
    return (
      <StoryProviders data={correctionData} sessionID={SESSION_ID} status="busy" noPadding>
        <SessionContext.Provider value={session as any}>
          <div
            class="auto-scroll-correction-fixture"
            style={{ height: "100vh", display: "flex", "flex-direction": "column" }}
          >
            <style>{`
              .auto-scroll-correction-controls {
                position: fixed;
                inset: 8px 8px auto auto;
                z-index: 10;
                display: flex;
                gap: 8px;
              }
            `}</style>
            <div class="auto-scroll-correction-controls">
              <button
                type="button"
                data-testid="append-stream"
                onClick={() => setOutput((value) => `${value}\n\n${"More streamed output. ".repeat(30)}`)}
              >
                Append stream
              </button>
              <button
                type="button"
                data-testid="toggle-status"
                onClick={() => setStatus((value) => (value === "busy" ? "idle" : "busy"))}
              >
                Toggle status
              </button>
              <button type="button" data-testid="grow-viewport-spacer" onClick={() => setSpacer((v) => v + 160)}>
                Grow spacer
              </button>
            </div>
            <ChatView />
            <div data-testid="viewport-spacer" style={{ height: `${spacer()}px`, "flex-shrink": "0" }} />
          </div>
        </SessionContext.Provider>
      </StoryProviders>
    )
  },
}

export const MessageListToolToQueuedUserSpacing: Story = {
  name: "MessageList — queued users stay at bottom",
  render: () => {
    const session = {
      ...mockSessionValue({ id: SESSION_ID, status: "busy" }),
      messages: () => spacingMessages,
      userMessages: () => spacingMessages.filter((msg) => msg.role === "user"),
    }
    return (
      <StoryProviders data={spacingData} sessionID={SESSION_ID} status="busy" noPadding>
        <SessionContext.Provider value={session as any}>
          <div style={{ height: "420px", display: "flex", "flex-direction": "column" }}>
            <MessageList />
          </div>
        </SessionContext.Provider>
      </StoryProviders>
    )
  },
}

// ---------------------------------------------------------------------------
// MessageList — sub-agent (task tool) to queued user spacing
// Verifies the same vertical gap applies when the last assistant part is a
// sub-agent's expanded task tool, not just a regular tool like bash.
// ---------------------------------------------------------------------------

const subUserID = "user-msg-subagent-spacing-001"
const subAssistantID = "asst-msg-subagent-spacing-001"
const subQueuedUserID = "user-msg-subagent-spacing-002"
const subChildSessionID = "story-session-child-subagent-001"
const subNow = 1_700_000_100_000
const subagentSpacingMessages = [
  {
    id: subUserID,
    sessionID: SESSION_ID,
    role: "user",
    time: { created: subNow - 9000 },
  },
  {
    id: subAssistantID,
    sessionID: SESSION_ID,
    role: "assistant",
    parentID: subUserID,
    time: { created: subNow - 8000 },
    modelID: "claude-sonnet-4-20250514",
    providerID: "anthropic",
    mode: "default",
    agent: "default",
    path: { cwd: "/project", root: "/project" },
  },
  {
    id: subQueuedUserID,
    sessionID: SESSION_ID,
    role: "user",
    time: { created: subNow - 1000 },
  },
]
const subagentSpacingParts = {
  [subUserID]: [
    {
      id: "part-user-subagent-spacing-001",
      sessionID: SESSION_ID,
      messageID: subUserID,
      type: "text",
      text: "Delegate a search to a sub-agent so I can test the spacing.",
    },
  ],
  [subAssistantID]: [
    {
      id: "part-task-subagent-spacing-001",
      sessionID: SESSION_ID,
      messageID: subAssistantID,
      type: "tool",
      callID: "call-task-subagent-spacing-001",
      tool: "task",
      state: {
        status: "completed",
        input: { description: "Find auth usage", subagent_type: "explore" },
        output: "done",
        title: "Find auth usage",
        metadata: { sessionId: subChildSessionID },
        time: { start: subNow - 7000, end: subNow - 6500 },
      },
    },
  ],
  [subQueuedUserID]: [
    {
      id: "part-user-subagent-spacing-002",
      sessionID: SESSION_ID,
      messageID: subQueuedUserID,
      type: "text",
      text: "continue",
    },
  ],
}
const subagentSpacingData = {
  ...defaultMockData,
  message: {
    [SESSION_ID]: subagentSpacingMessages,
    [subChildSessionID]: [],
  },
  part: subagentSpacingParts,
}

export const MessageListSubagentToQueuedUserSpacing: Story = {
  name: "MessageList — sub-agent to queued user spacing",
  render: () => {
    const session = {
      ...mockSessionValue({ id: SESSION_ID, status: "idle" }),
      messages: () => subagentSpacingMessages,
      userMessages: () => subagentSpacingMessages.filter((msg) => msg.role === "user"),
    }
    return (
      <StoryProviders data={subagentSpacingData} sessionID={SESSION_ID} status="idle" noPadding>
        <SessionContext.Provider value={session as any}>
          <div style={{ height: "420px", display: "flex", "flex-direction": "column" }}>
            <MessageList />
          </div>
        </SessionContext.Provider>
      </StoryProviders>
    )
  },
}

// ---------------------------------------------------------------------------
// TurnOutcome - abnormal terminal state cards
// ---------------------------------------------------------------------------

const outcomeMessage: Message = {
  id: "asst-msg-outcome-001",
  sessionID: SESSION_ID,
  role: "assistant",
  createdAt: new Date(subNow).toISOString(),
  finish: "unknown",
}

export const TurnOutcomeUnknown: Story = {
  name: "TurnOutcome - response ended without a finish reason",
  render: () => {
    const session = {
      ...mockSessionValue({ id: SESSION_ID, status: "idle", closeReason: "completed" }),
      visibleMessages: () => [outcomeMessage],
    }
    return (
      <StoryProviders sessionID={SESSION_ID} status="idle" noPadding>
        <SessionContext.Provider value={session as any}>
          <TurnOutcome />
        </SessionContext.Provider>
      </StoryProviders>
    )
  },
}

export const TurnOutcomeFailed: Story = {
  name: "TurnOutcome - failed turn fallback",
  render: () => {
    const session = {
      ...mockSessionValue({ id: SESSION_ID, status: "idle", closeReason: "error" }),
      visibleMessages: () => [{ ...outcomeMessage, id: "asst-msg-outcome-002", finish: "error" }],
    }
    return (
      <StoryProviders sessionID={SESSION_ID} status="idle" noPadding>
        <SessionContext.Provider value={session as any}>
          <TurnOutcome />
        </SessionContext.Provider>
      </StoryProviders>
    )
  },
}

// ---------------------------------------------------------------------------
// TaskHeader
// ---------------------------------------------------------------------------

const headerNow = 1_700_000_000_000
const headerUserID = "user-task-header-001"
const headerAssistantID = "asst-task-header-001"
const headerMessages: Message[] = [
  {
    id: headerUserID,
    sessionID: SESSION_ID,
    role: "user",
    content: "Can you use the update_todo_list tool to create a CLI interface implementation plan?",
    createdAt: new Date(headerNow - 12000).toISOString(),
    time: { created: headerNow - 12000 },
  },
  {
    id: headerAssistantID,
    sessionID: SESSION_ID,
    role: "assistant",
    parentID: headerUserID,
    content: "I'll track the CLI interface implementation with a todo list.",
    createdAt: new Date(headerNow - 10000).toISOString(),
    time: { created: headerNow - 10000 },
    modelID: "anthropic/claude-sonnet-4-6",
    providerID: "kilo",
    mode: "default",
    agent: "code",
    path: { cwd: "/project", root: "/project" },
    // Real token counts, so the header renders its loaded state rather than the
    // loading skeletons.
    tokens: { input: 21_300, output: 58, reasoning: 1_200, cache: { read: 3_100, write: 0 } },
  },
]
const headerParts: Record<string, Part[]> = {
  [headerAssistantID]: [
    {
      id: "part-header-read-001",
      sessionID: SESSION_ID,
      messageID: headerAssistantID,
      type: "tool",
      tool: "read",
      state: {
        status: "completed",
        input: { filePath: "packages/opencode/src/cli/index.ts" },
        output: "export async function main() { /* existing CLI bootstrap */ }",
        title: "Read CLI entrypoint",
      },
    },
    {
      id: "part-header-text-001",
      sessionID: SESSION_ID,
      messageID: headerAssistantID,
      type: "text",
      text: "I found the existing command registration and argument parsing flow.",
    },
    {
      id: "part-header-glob-001",
      sessionID: SESSION_ID,
      messageID: headerAssistantID,
      type: "tool",
      tool: "glob",
      state: {
        status: "completed",
        input: { pattern: "packages/opencode/src/**/*.ts" },
        output:
          "packages/opencode/src/cli/index.ts\npackages/opencode/src/command/run.ts\npackages/opencode/src/config/config.ts",
        title: "Find CLI files",
      },
    },
    {
      id: "part-header-edit-001",
      sessionID: SESSION_ID,
      messageID: headerAssistantID,
      type: "tool",
      tool: "edit",
      state: {
        status: "completed",
        input: { filePath: "packages/opencode/src/cli/index.ts" },
        output: "Updated the command registry to expose the new interface hook.",
        title: "Update CLI registry",
      },
    },
    {
      id: "part-header-bash-001",
      sessionID: SESSION_ID,
      messageID: headerAssistantID,
      type: "tool",
      tool: "bash",
      state: {
        status: "completed",
        input: { command: "bun run check-types:webview", description: "Typecheck webview" },
        output: "Checked 1 project. No type errors found.",
        title: "Run typecheck",
      },
    },
    {
      id: "part-header-write-001",
      sessionID: SESSION_ID,
      messageID: headerAssistantID,
      type: "tool",
      tool: "write",
      state: {
        status: "completed",
        input: { filePath: "packages/opencode/src/cli/interface.ts" },
        output: "Created the CLI interface implementation scaffold.",
        title: "Create interface scaffold",
      },
    },
    {
      id: "part-header-text-002",
      sessionID: SESSION_ID,
      messageID: headerAssistantID,
      type: "text",
      text: "Next I am wiring the implementation into the existing command path.",
    },
    {
      id: "part-header-bash-002",
      sessionID: SESSION_ID,
      messageID: headerAssistantID,
      type: "tool",
      tool: "bash",
      state: {
        status: "running",
        input: { command: "bun test packages/opencode/test/cli.test.ts", description: "Run CLI tests" },
        title: "Run CLI tests",
      },
    },
  ],
}

export const TaskHeaderBusy: Story = {
  name: "TaskHeader — busy session",
  render: () => {
    const session = {
      ...mockSessionValue({ id: SESSION_ID, status: "busy" }),
      messages: () => headerMessages,
      visibleMessages: () => headerMessages,
      currentSession: () => ({
        id: SESSION_ID,
        title: "Task: Can you use the update_todo_list tool to create a CLI interface implementation?",
        createdAt: new Date(headerNow - 12000).toISOString(),
        updatedAt: new Date(headerNow).toISOString(),
      }),
      getParts: (id: string) => headerParts[id] ?? [],
      contextUsage: () => ({ tokens: 34300, percentage: 17 }),
      costBreakdown: () => [{ label: "Session", cost: 0.64 }],
    }
    return (
      <StoryProviders sessionID={SESSION_ID} status="busy" noPadding>
        <SessionContext.Provider value={session as any}>
          <div style={{ width: "100%" }}>
            <TaskHeader />
          </div>
        </SessionContext.Provider>
      </StoryProviders>
    )
  },
}

export const TaskHeaderSkeleton: Story = {
  name: "TaskHeader — loading, first turn",
  render: () => {
    const message: Message = {
      id: headerUserID,
      sessionID: SESSION_ID,
      role: "user",
      content: "Can you use the update_todo_list tool to create a CLI interface implementation plan?",
      createdAt: new Date(headerNow).toISOString(),
      time: { created: headerNow },
    }
    const session = {
      ...mockSessionValue({ id: SESSION_ID, status: "busy" }),
      messages: () => [message],
      visibleMessages: () => [message],
      currentSession: () => ({
        id: SESSION_ID,
        title: "Can you use the update_todo_list tool to create a CLI interface implementation plan?",
        createdAt: new Date(headerNow).toISOString(),
        updatedAt: new Date(headerNow).toISOString(),
      }),
      getParts: () => [],
    }
    return (
      <StoryProviders sessionID={SESSION_ID} status="busy" noPadding>
        <SessionContext.Provider value={session as any}>
          <div style={{ width: "100%" }}>
            <TaskHeader />
          </div>
        </SessionContext.Provider>
      </StoryProviders>
    )
  },
}

// ---------------------------------------------------------------------------
// TaskHeader for a subagent session
// ---------------------------------------------------------------------------

const subagentHeaderMessages: Message[] = [
  {
    id: "user-subagent-header-001",
    sessionID: SESSION_ID,
    role: "user",
    content: "Explore the CLI core performance critical paths and report the slowest stages.",
    createdAt: new Date(headerNow - 8000).toISOString(),
    time: { created: headerNow - 8000 },
    model: { providerID: "kilo", modelID: "anthropic/claude-sonnet-4-6", variant: "high" },
  },
  {
    id: "asst-subagent-header-001",
    sessionID: SESSION_ID,
    role: "assistant",
    parentID: "user-subagent-header-001",
    content: "Profiling the CLI startup and session switching paths.",
    createdAt: new Date(headerNow - 6000).toISOString(),
    time: { created: headerNow - 6000 },
    providerID: "kilo",
    modelID: "anthropic/claude-sonnet-4-6",
    variant: "high",
    tokens: { input: 18_400, output: 320, reasoning: 2_100, cache: { read: 6_200, write: 0 } },
  },
]

function subagentHeaderSession() {
  return {
    ...mockSessionValue({ id: SESSION_ID, status: "idle" }),
    messages: () => subagentHeaderMessages,
    visibleMessages: () => subagentHeaderMessages,
    currentSession: () => ({
      id: SESSION_ID,
      parentID: "parent-session-001",
      title: "Explore CLI core performance (@explore subagent)",
      createdAt: new Date(headerNow - 8000).toISOString(),
      updatedAt: new Date(headerNow).toISOString(),
    }),
    contextUsage: () => ({ tokens: 26_800, percentage: 13 }),
    costBreakdown: () => [{ label: "Session", cost: 0.01 }],
  }
}

export const TaskHeaderSubagent: Story = {
  name: "TaskHeader — subagent with model and reasoning effort",
  render: () => (
    <StoryProviders sessionID={SESSION_ID} noPadding>
      <SessionContext.Provider value={subagentHeaderSession() as any}>
        <div style={{ width: "100%" }}>
          <TaskHeader readonly />
        </div>
      </SessionContext.Provider>
    </StoryProviders>
  ),
}

export const AgentMapDockButton: Story = {
  name: "Agent map button with running agents",
  args: { names: ["Trace overflow recovery", "Trace outbound request size", "Check request limits"] },
  render: (args: { names: string[] }) => {
    const tools: ToolPart[] = args.names.map((description, index) => ({
      id: `task-${index}`,
      sessionID: SESSION_ID,
      messageID: headerAssistantID,
      type: "tool",
      tool: "task",
      state: { status: "completed", input: { description }, output: "Started background agent", title: description },
      metadata: { sessionId: `child-${index}`, background: true },
    }))
    const session = {
      ...mockSessionValue({ id: SESSION_ID }),
      getSessionToolParts: () => tools,
      allStatusMap: () => Object.fromEntries(tools.map((_, index) => [`child-${index}`, { type: "busy" as const }])),
    }
    const Stack = () => {
      pollBackgroundJobs()
      const state = useAgentStack()
      return <AgentStack state={state} label />
    }
    return (
      <StoryProviders sessionID={SESSION_ID} noPadding>
        <SessionContext.Provider value={session as unknown as SessionContextValue}>
          <div style={{ padding: "160px 12px 12px" }}>
            <Stack />
          </div>
        </SessionContext.Provider>
      </StoryProviders>
    )
  },
}

// ---------------------------------------------------------------------------
// Agent map
// ---------------------------------------------------------------------------

const MAP_START = headerNow - 30 * 60_000

// Running nodes carry an end time here so the captured durations do not tick
// between screenshot runs. The extension omits it while a node runs.
const agentMap: AgentMap = {
  root: SESSION_ID,
  nodes: [
    {
      id: SESSION_ID,
      kind: "root",
      title: "Refactor the billing module",
      agent: "code",
      model: { providerID: "kilo", modelID: "anthropic/claude-sonnet-4-6" },
      status: "running",
      started: MAP_START,
      tokens: { input: 210_400, output: 18_200, reasoning: 9_100, cache: { read: 208_100, write: 0 } },
      cost: 1.42,
    },
    {
      id: "ses_audit",
      kind: "task",
      parent: SESSION_ID,
      title: "Audit invoice rounding",
      agent: "explore",
      status: "running",
      background: true,
      started: MAP_START + 60_000,
      finished: MAP_START + 60_000 + 29 * 60_000 + 17_000,
      tokens: { input: 300_100, output: 12_400, reasoning: 0, cache: { read: 218_400, write: 0 } },
      cost: 0.61,
    },
    {
      id: "ses_providers",
      kind: "task",
      parent: SESSION_ID,
      title: "Map payment provider calls",
      agent: "general",
      status: "done",
      started: MAP_START + 90_000,
      finished: MAP_START + 90_000 + 12 * 60_000 + 24_000,
      tokens: { input: 260_000, output: 9_800, reasoning: 0, cache: { read: 136_000, write: 0 } },
    },
    {
      id: "ses_webhooks",
      kind: "task",
      parent: "ses_providers",
      title: "Trace webhook retries",
      agent: "explore",
      status: "done",
      started: MAP_START + 3 * 60_000,
      finished: MAP_START + 3 * 60_000 + 4 * 60_000 + 2_000,
      tokens: { input: 88_000, output: 3_100, reasoning: 0, cache: { read: 41_000, write: 0 } },
    },
    {
      id: "ses_currency",
      kind: "task",
      parent: SESSION_ID,
      title: "Check currency formatting",
      agent: "explore",
      status: "error",
      started: MAP_START + 2 * 60_000,
      finished: MAP_START + 2 * 60_000 + 41_000,
      tokens: { input: 12_000, output: 400, reasoning: 0, cache: { read: 0, write: 0 } },
    },
    {
      id: "ses_tax",
      kind: "session",
      parent: SESSION_ID,
      title: "Migrate tax tables",
      agent: "code",
      status: "waiting",
      started: MAP_START + 5 * 60_000,
      finished: MAP_START + 5 * 60_000 + 23 * 60_000 + 50_000,
      tokens: { input: 150_000, output: 21_000, reasoning: 4_000, cache: { read: 250_500, write: 0 } },
    },
    {
      id: "proc_dev",
      kind: "process",
      parent: "ses_tax",
      title: "Dev server",
      command: "bun run dev",
      status: "running",
      started: MAP_START + 6 * 60_000,
      finished: MAP_START + 6 * 60_000 + 2 * 60_000 + 9_000,
      pid: 48213,
      ports: [5173],
    },
  ],
}

const agentMapTools: ToolPart[] = [
  {
    id: "map-task-audit",
    sessionID: SESSION_ID,
    messageID: headerAssistantID,
    type: "tool",
    tool: "task",
    state: {
      status: "completed",
      input: {
        description: "Audit invoice rounding",
        subagent_type: "explore",
        prompt:
          "Find every place invoices round amounts and report where the rounding mode differs from banker's rounding.",
      },
      output: "Started background agent",
      title: "Audit invoice rounding",
    },
    metadata: { sessionId: "ses_audit", background: true },
  },
]

/** Answers the map request with the fixture, opens the map, then the selected node. */
function AgentMapScene(props: { select?: string }) {
  // The map asks for data only while its view is active, as the host reports.
  window.postMessage({ type: "webviewActiveChanged", active: true }, "*")
  const api = getVSCodeAPI()
  const post = api.postMessage
  api.postMessage = (message) => {
    if (message.type !== "requestAgentMap") return post(message)
    queueMicrotask(() =>
      window.postMessage(
        { type: "agentMapLoaded", sessionID: message.sessionID, requestID: message.requestID, map: agentMap },
        "*",
      ),
    )
  }
  onCleanup(() => {
    api.postMessage = post
  })
  onMount(() => {
    const step = () => {
      if (!document.querySelector('[data-slot="agent-map-canvas"], [data-slot="agent-map-detail"]')) {
        // The open dialog shows a spinner until the map arrives. Opening it again
        // would remount it, and that mutation would click again before the reply lands.
        if (document.querySelector(".agent-map")) return false
        document.querySelector<HTMLButtonElement>('[data-slot="agent-map-trigger"]')?.click()
        return false
      }
      if (!props.select) return true
      const node = document.querySelector<HTMLButtonElement>(`[data-slot="agent-map-node"][data-id="${props.select}"]`)
      node?.click()
      return !!node
    }
    if (step()) return
    const observer = new MutationObserver(() => {
      if (step()) observer.disconnect()
    })
    observer.observe(document.body, { childList: true, subtree: true })
    onCleanup(() => observer.disconnect())
  })
  const session = {
    ...mockSessionValue({ id: SESSION_ID, status: "idle" }),
    messages: () => subagentHeaderMessages,
    visibleMessages: () => subagentHeaderMessages,
    currentSession: () => ({
      id: SESSION_ID,
      title: "Refactor the billing module",
      createdAt: new Date(MAP_START).toISOString(),
      updatedAt: new Date(headerNow).toISOString(),
    }),
    getSessionToolParts: (id: string) => (id === SESSION_ID ? agentMapTools : []),
  }
  // The screenshot covers the story root, so it fills the viewport the dialog covers.
  return (
    <SessionContext.Provider value={session as unknown as SessionContextValue}>
      <div style={{ height: "720px" }}>
        <TaskHeader />
      </div>
    </SessionContext.Provider>
  )
}

export const AgentMapTree: Story = {
  name: "Agent map, sidebar width",
  render: () => (
    <StoryProviders sessionID={SESSION_ID} noPadding>
      <AgentMapScene />
    </StoryProviders>
  ),
}

export const AgentMapTree1280: Story = {
  name: "Agent map, editor width",
  render: () => (
    <StoryProviders sessionID={SESSION_ID} noPadding>
      <AgentMapScene />
    </StoryProviders>
  ),
}

export const AgentMapDetail: Story = {
  name: "Agent map, node details",
  render: () => (
    <StoryProviders sessionID={SESSION_ID} noPadding>
      <AgentMapScene select="ses_audit" />
    </StoryProviders>
  ),
}

const usageTokens = { input: 25_900_000, output: 52_000, reasoning: 4_100, cache: { read: 10_500_000, write: 80_000 } }
const usageData = {
  sessionIDs: [SESSION_ID, "story-subagent-001"],
  totals: {
    steps: 4,
    cost: 0.097214,
    tokens: { input: 25_908_400, output: 52_710, reasoning: 4_220, cache: { read: 10_514_000, write: 80_900 } },
  },
  models: [
    { providerID: "kilo", modelID: "qwen/qwen3.7-plus-20260602", steps: 3, cost: 0.067214, tokens: usageTokens },
    {
      providerID: "minimax",
      modelID: "minimax-m3",
      steps: 1,
      cost: 0.03,
      tokens: { input: 8_400, output: 710, reasoning: 120, cache: { read: 14_000, write: 900 } },
    },
  ],
} satisfies SessionModelUsage
const usageProviders = {
  kilo: {
    id: "kilo",
    name: "Kilo Gateway",
    models: {
      "qwen/qwen3.7-plus": { id: "qwen/qwen3.7-plus", name: "Qwen: Qwen3.7 Plus (20% off)" },
    },
  },
  minimax: {
    id: "minimax",
    name: "MiniMax",
    models: { "minimax-m3": { id: "minimax-m3", name: "MiniMax M3" } },
  },
}
const usageProvider = {
  providers: () => usageProviders,
  connected: () => ["kilo", "minimax"],
  defaults: () => ({}),
  defaultSelection: () => ({ providerID: "kilo", modelID: "qwen/qwen3.7-plus" }),
  models: () => [],
  findModel: () => undefined,
  authMethods: () => ({}),
  authStates: () => ({}),
  isModelValid: () => true,
  kiloUnavailable: () => false,
  failures: () => [],
  loadFailed: () => false,
  trackDialog: () => {},
}

const usageStory = (open: boolean) => () => (
  <StoryProviders sessionID={SESSION_ID} status="idle" noPadding>
    <ProviderContext.Provider value={usageProvider as any}>
      <div style={{ "max-height": "560px", overflow: "auto" }}>
        <TaskUsage
          defaultOpen={open}
          usage={usageData}
          showCosts
          tokens={{
            input: usageData.totals.tokens.input,
            output: usageData.totals.tokens.output,
            cached: usageData.totals.tokens.cache.read,
          }}
        />
      </div>
    </ProviderContext.Provider>
  </StoryProviders>
)

export const TaskUsageCollapsed: Story = {
  name: "Task usage — collapsed",
  render: usageStory(false),
}

export const TaskUsageExpanded: Story = {
  name: "Task usage — provider and model breakdown",
  render: usageStory(true),
}

export const TaskUsageExpanded200: Story = {
  name: "Task usage — provider and model breakdown, narrow",
  render: usageStory(true),
}

// ---------------------------------------------------------------------------
// Welcome screen with AccountSwitcher + KiloNotifications
// ---------------------------------------------------------------------------

const MOCK_NOTIFICATION = {
  id: "notif-1",
  title: "Try BYOK for Kilo Gateway",
  message: "Bring your own API key for even more flexibility with Kilo Gateway models.",
  action: { actionText: "Learn more", actionURL: "https://kilo.ai/docs" },
}

/** Mock server context with profile data so AccountSwitcher is visible */
const mockServer = {
  connectionState: () => "connected" as const,
  serverInfo: () => undefined,
  extensionVersion: () => "1.0.0",
  errorMessage: () => undefined,
  errorDetails: () => undefined,
  isConnected: () => true,
  profileData: () => ({
    profile: {
      email: "dev@kilo.dev",
      name: "Dev User",
      organizations: [{ id: "org-1", name: "Kilo Org", role: "member" }],
    },
    balance: { balance: 5.0 },
    currentOrgId: "org-1",
  }),
  deviceAuth: () => ({ status: "idle" as const }),
  startLogin: () => {},
  goToLogin: () => {},
  vscodeLanguage: () => "en",
  languageOverride: () => undefined,
  workspaceDirectory: () => "/project",
  gitInstalled: () => true,
}

// ---------------------------------------------------------------------------
// SidebarTopBar — in-webview replacement for the native view/title toolbar
// ---------------------------------------------------------------------------

export const SidebarTopBarDefault: Story = {
  name: "SidebarTopBar — default actions",
  render: () => (
    <StoryProviders sessionID={SESSION_ID} status="idle" noPadding>
      <div style={{ width: "340px" }}>
        <SidebarTopBar onNewTask={() => undefined} onHistory={() => undefined} surface="sidebar_title" />
      </div>
    </StoryProviders>
  ),
}

export const WelcomeWithSwitcherAndNotification: Story = {
  name: "Welcome — account switcher + notification",
  render: () => (
    <StoryProviders sessionID={SESSION_ID} status="idle" noPadding notifications={[MOCK_NOTIFICATION]}>
      <ServerContext.Provider value={mockServer as any}>
        <div style={{ width: "100%", height: "600px", display: "flex", "flex-direction": "column" }}>
          <ChatView />
        </div>
      </ServerContext.Provider>
    </StoryProviders>
  ),
}

const swarm: SessionBoard = {
  ownerSessionID: SESSION_ID,
  revision: 3,
  messages: [
    {
      id: "board_first",
      timestamp: 1788431800000,
      from: "main",
      to: "ses_parser",
      toLabel: "Inspect parser edge cases and Unicode compatibility",
      type: "INFO",
      body: "Check empty input and Unicode identifiers.",
    },
    {
      id: "board_second",
      timestamp: 1788431900000,
      from: "ses_parser",
      fromLabel: "Inspect parser edge cases and Unicode compatibility",
      to: "ALL",
      type: "RESULT",
      body: "The parser accepts both cases. The focused checks pass.",
    },
    {
      id: "board_third",
      timestamp: 1788432000000,
      from: "ses_serializer",
      fromLabel: "Check serializer compatibility",
      to: "main",
      type: "ASK",
      body: "Should serialization preserve whitespace?",
    },
  ],
  hasMore: false,
}

function SwarmScene(props: { board?: SessionBoard; open?: boolean }) {
  const api = getVSCodeAPI()
  const [scene, setScene] = createSignal({
    sessionID: SESSION_ID,
    projectId: "project-a",
    parentID: null as string | null,
    readonly: false,
    active: true,
  })
  createEffect(() => window.postMessage({ type: "webviewActiveChanged", active: scene().active }, "*"))
  const change = (event: Event) =>
    setScene((previous) => ({ ...previous, ...(event as CustomEvent<Partial<ReturnType<typeof scene>>>).detail }))
  window.addEventListener("swarmStoryChange", change)
  onCleanup(() => window.removeEventListener("swarmStoryChange", change))
  if (props.board && !new URL(location.href).searchParams.has("manual")) {
    const post = api.postMessage
    api.postMessage = (message) => {
      if (message.type !== "requestSessionBoard" && message.type !== "resetSessionBoard") return post(message)
      const board = message.type === "resetSessionBoard" ? { ...props.board!, messages: [] } : props.board
      queueMicrotask(() =>
        window.postMessage(
          {
            type: "sessionBoardLoaded",
            sessionID: message.sessionID,
            requestID: message.requestID,
            projectId: message.projectId,
            board,
          },
          "*",
        ),
      )
    }
    onCleanup(() => {
      api.postMessage = post
    })
  }
  // Opens the agent map from the dock button, then its Board tab.
  onMount(() => {
    if (!props.open) return
    const observer = new MutationObserver(() => {
      const tab = [...document.querySelectorAll<HTMLButtonElement>('.agent-map [role="tab"]')].find(
        (item) => item.textContent?.trim() === "Board",
      )
      if (tab) {
        observer.disconnect()
        tab.click()
        return
      }
      if (document.querySelector(".agent-map")) return
      document
        .querySelector<HTMLButtonElement>('.session-dock-state[data-active] [data-component="agent-stack"]')
        ?.click()
    })
    observer.observe(document.body, { childList: true, subtree: true })
    onCleanup(() => observer.disconnect())
  })
  const session = {
    ...mockSessionValue({ id: SESSION_ID }),
    messages: () => [
      { id: "msg_board_story", sessionID: scene().sessionID, role: "user", time: { created: 1788431800000 } },
    ],
    currentSessionID: () => scene().sessionID,
    currentSession: () => ({
      id: scene().sessionID,
      parentID: scene().parentID,
      title: "Coordinate parser and serializer checks",
      createdAt: new Date(1788431800000).toISOString(),
      updatedAt: new Date(1788432000000).toISOString(),
    }),
  }
  return (
    <SessionContext.Provider value={session as unknown as SessionContextValue}>
      <WorktreeModeProvider>
        <div class="chat-input" style={{ width: "420px", "padding-top": "360px" }}>
          <SessionDock
            readonly={scene().readonly}
            projectId={scene().projectId}
            hasActions={() => true}
            actions={(_, agents) => (
              <div class="new-task-button-wrapper">
                <div class="session-actions-row">
                  {agents}
                  <Button variant="secondary" size="small" class="session-new-button">
                    New Session
                  </Button>
                </div>
              </div>
            )}
          />
        </div>
      </WorktreeModeProvider>
    </SessionContext.Provider>
  )
}

export const BoardClosed: Story = {
  name: "Board, agent map button",
  render: () => (
    <StoryProviders sessionID={SESSION_ID} config={{ shared_agent_board: true }} noPadding>
      <SwarmScene board={swarm} />
    </StoryProviders>
  ),
}

export const BoardEmpty: Story = {
  name: "Board, hidden when empty",
  render: () => (
    <StoryProviders sessionID={SESSION_ID} config={{ shared_agent_board: true }} noPadding>
      <SwarmScene board={{ ...swarm, messages: [] }} />
    </StoryProviders>
  ),
}

export const BoardOpen: Story = {
  name: "Board, in the agent map",
  render: () => (
    <StoryProviders sessionID={SESSION_ID} config={{ shared_agent_board: true }} noPadding>
      <SwarmScene board={swarm} open />
    </StoryProviders>
  ),
}
