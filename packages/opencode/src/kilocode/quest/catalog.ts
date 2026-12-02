import { dayIndex, dayKey as dayKeyOf, monthIndex, monthKey as monthKeyOf } from "./kst"
import type { Def, Group, Pred, Reward } from "./types"

const MONTHLY_ROTATE = 6

const PUBLIC_API_REWARD: Reward = { cents: 100, xp: 500 }

function perm(group: Group, def: Omit<Def, "group" | "period">): Def {
  return { ...def, group, period: "ever" }
}

function pred(field: string, op: Pred["op"], value: string | number | boolean): Pred {
  return { field, op, value }
}

const ECOSYSTEM: Def[] = [
  perm("ecosystem", {
    id: "public-api-pioneer",
    title: "Public API Pioneer",
    event: "PROVIDER_REGISTERED",
    preds: [pred("visibility", "==", "public")],
    reward: PUBLIC_API_REWARD,
  }),
  perm("ecosystem", {
    id: "private-byok",
    title: "Private BYOK Setup",
    event: "PROVIDER_REGISTERED",
    preds: [pred("visibility", "==", "private")],
    // Spec: exactly 0.1x of the Public API Pioneer payout.
    reward: {
      cents: Math.round(PUBLIC_API_REWARD.cents * 0.1),
      xp: Math.round(PUBLIC_API_REWARD.xp * 0.1),
    },
  }),
  perm("ecosystem", {
    id: "uptime-master-1",
    title: "Long Uptime Master I",
    event: "CANARY_HEALTHY",
    dailyStreak: true,
    goal: 7,
    reward: { cents: 50, xp: 600, badge: "verified-node" },
  }),
  perm("ecosystem", {
    id: "uptime-master-2",
    title: "Long Uptime Master II",
    event: "PROVIDER_SERVED",
    goal: 1000,
    reward: { cents: 80, xp: 1000 },
  }),
  perm("ecosystem", {
    id: "first-fullstack-launch",
    title: "First Fullstack Launch",
    event: "DEPLOY_SUCCESS",
    reward: { cents: 30, xp: 300 },
  }),
  perm("ecosystem", {
    id: "mcp-creator",
    title: "MCP Creator",
    event: "MCP_SERVER_CREATED",
    reward: { cents: 25, xp: 250 },
  }),
  perm("ecosystem", {
    id: "openapi-wizard",
    title: "OpenAPI Wizard",
    event: "MCP_SERVER_CREATED",
    preds: [pred("source", "==", "openapi")],
    reward: { cents: 20, xp: 200 },
  }),
  perm("ecosystem", {
    id: "template-creator",
    title: "Template Creator",
    event: "TEMPLATE_PUBLISHED",
    reward: { cents: 25, xp: 300 },
  }),
]

const CLI: Def[] = [
  perm("cli", {
    id: "first-blood",
    title: "First Blood",
    event: "BUILD_PASSED",
    after: "PIPE_ERROR",
    reward: { cents: 15, xp: 150 },
  }),
  perm("cli", {
    id: "speedrunner",
    title: "Speedrunner",
    event: "DEPLOY_SUCCESS",
    after: "PROJECT_CREATED",
    withinMs: 180_000,
    reward: { cents: 25, xp: 250 },
  }),
  perm("cli", {
    id: "zero-token-ninja",
    title: "Zero-Token Ninja",
    event: "AST_PATCH_APPLIED",
    preds: [pred("savedPct", ">=", 70)],
    goal: 5,
    reward: { cents: 20, xp: 200 },
  }),
  perm("cli", {
    id: "git-time-traveler",
    title: "Git Time Traveler",
    event: "BUILD_PASSED",
    after: "ROLLBACK",
    reward: { cents: 10, xp: 100 },
  }),
  perm("cli", {
    id: "swarm-commander",
    title: "Swarm Commander",
    event: "UI_SNAPSHOT_MERGED",
    preds: [pred("candidates", ">=", 2)],
    reward: { cents: 20, xp: 200 },
  }),
  perm("cli", {
    id: "test-guardian",
    title: "Test Guardian",
    event: "TEST_RECOVERED",
    goal: 3,
    reward: { cents: 20, xp: 220 },
  }),
  perm("cli", {
    id: "shell-architect",
    title: "Shell Architect",
    event: "CLI_PACKAGED",
    reward: { cents: 25, xp: 250 },
  }),
  perm("cli", {
    id: "pipe-master",
    title: "Pipe Master",
    event: "CLI_PIPE_REVIEW",
    goal: 5,
    reward: { cents: 15, xp: 150 },
  }),
  perm("cli", {
    id: "batch-surgeon",
    title: "Batch Surgeon",
    event: "TYPEFIX_BATCH",
    preds: [pred("files", ">=", 10)],
    reward: { cents: 20, xp: 200 },
  }),
  perm("cli", {
    id: "docker-alchemist",
    title: "Docker Alchemist",
    event: "DOCKER_BUILD_PASSED",
    preds: [pred("multistage", "==", true)],
    reward: { cents: 15, xp: 150 },
  }),
  perm("cli", {
    id: "dependency-medic",
    title: "Dependency Medic",
    event: "BUILD_PASSED",
    after: "DEPS_UPGRADED",
    reward: { cents: 15, xp: 180 },
  }),
  perm("cli", {
    id: "headless-marathon",
    title: "Headless Marathon",
    event: "AUTO_HEADLESS",
    preds: [pred("steps", ">=", 5)],
    reward: { cents: 25, xp: 250 },
  }),
]

const UI: Def[] = [
  perm("ui", {
    id: "pixel-doctor",
    title: "Pixel Doctor",
    event: "VISION_HEALED",
    goal: 3,
    reward: { cents: 20, xp: 200 },
  }),
  perm("ui", {
    id: "design-alchemist",
    title: "Design Alchemist",
    event: "IMAGE_TO_CODE",
    reward: { cents: 15, xp: 150 },
  }),
  perm("ui", {
    id: "media-weaver",
    title: "Media Weaver",
    event: "MEDIA_ASSET_EMBEDDED",
    reward: { cents: 20, xp: 200 },
  }),
  perm("ui", {
    id: "packet-detective",
    title: "Packet Detective",
    event: "PACKET_EDIT",
    reward: { cents: 15, xp: 150 },
  }),
  perm("ui", {
    id: "theme-crafter",
    title: "Theme Crafter",
    event: "AUDIT",
    preds: [pred("kind", "==", "theme"), pred("score", ">=", 85)],
    reward: { cents: 15, xp: 150 },
  }),
  perm("ui", {
    id: "motion-designer",
    title: "Motion Designer",
    event: "MOTION_LANDING",
    reward: { cents: 15, xp: 160 },
  }),
  perm("ui", {
    id: "component-splitter",
    title: "Component Splitter",
    event: "COMPONENT_SPLIT",
    preds: [pred("lines", ">=", 500), pred("components", ">=", 5)],
    reward: { cents: 15, xp: 170 },
  }),
  perm("ui", {
    id: "accessibility-hero",
    title: "Accessibility Hero",
    event: "AUDIT",
    preds: [pred("kind", "==", "a11y"), pred("score", ">=", 95)],
    reward: { cents: 15, xp: 150 },
  }),
]

const BACKEND: Def[] = [
  perm("backend", {
    id: "schema-architect",
    title: "Schema Architect",
    event: "DB_MIGRATED",
    reward: { cents: 15, xp: 150 },
  }),
  perm("backend", {
    id: "time-travel-dba",
    title: "Time-Travel DBA",
    event: "DB_SNAPSHOT_ROLLBACK",
    reward: { cents: 15, xp: 150 },
  }),
  perm("backend", {
    id: "vault-keeper",
    title: "Vault Keeper",
    event: "SECRETS_MIGRATED",
    goal: 3,
    reward: { cents: 15, xp: 150 },
  }),
  perm("backend", {
    id: "webhook-responder",
    title: "Webhook Responder",
    event: "WEBHOOK_HOTFIX_MERGED",
    reward: { cents: 25, xp: 250 },
  }),
  perm("backend", {
    id: "zero-latency-cache",
    title: "Zero-Latency Cache",
    event: "CACHE_SPEEDUP",
    preds: [pred("speedupPct", ">=", 50)],
    reward: { cents: 20, xp: 200 },
  }),
  perm("backend", {
    id: "auth-fortress",
    title: "Auth Fortress",
    event: "AUTH_RBAC_SHIPPED",
    reward: { cents: 20, xp: 200 },
  }),
  perm("backend", {
    id: "sql-optimizer",
    title: "SQL Optimizer",
    event: "N1_FIXED",
    reward: { cents: 15, xp: 170 },
  }),
  perm("backend", {
    id: "mock-simulator",
    title: "Mock Simulator",
    event: "MOCK_SEEDED",
    reward: { cents: 10, xp: 120 },
  }),
]

const BOTS: Def[] = [
  perm("bots", {
    id: "bot-summoner",
    title: "Bot Summoner",
    event: "BOT_TASK",
    preds: [pred("kind", "==", "docs")],
    reward: { cents: 10, xp: 120 },
  }),
  perm("bots", {
    id: "auto-key-harvester",
    title: "Auto-Key Harvester",
    event: "BOT_KEY_REGISTERED",
    reward: { cents: 20, xp: 200 },
  }),
  perm("bots", {
    id: "playbook-pioneer",
    title: "Playbook Pioneer",
    event: "BOT_PLAYBOOK_FAST",
    preds: [pred("speedupPct", ">=", 70)],
    reward: { cents: 15, xp: 150 },
  }),
  perm("bots", {
    id: "mcp-chain-master",
    title: "MCP Chain Master",
    event: "MCP_CHAIN_EXEC",
    preds: [pred("servers", ">=", 2)],
    reward: { cents: 20, xp: 200 },
  }),
  perm("bots", {
    id: "security-auditor",
    title: "Security Auditor",
    event: "SECURITY_SCAN_BLOCKED",
    reward: { cents: 15, xp: 180 },
  }),
  perm("bots", {
    id: "nightly-watchman",
    title: "Nightly Watchman",
    event: "PATROL_PR_MERGED",
    reward: { cents: 20, xp: 200 },
  }),
]

const MONTHLY: Def[] = [
  {
    id: "mcp-triple",
    title: "Triple MCP Builder",
    group: "monthly",
    period: "month",
    event: "MCP_SERVER_CREATED",
    goal: 3,
    reward: { cents: 50, xp: 500 },
  },
  {
    id: "deploy-streak",
    title: "Uninterrupted Deploy Streak",
    group: "monthly",
    period: "month",
    event: "DEPLOY_SUCCESS",
    goal: 7,
    reward: { cents: 40, xp: 450 },
  },
  {
    id: "arena-votes",
    title: "Arena Voter",
    group: "monthly",
    period: "month",
    event: "ARENA_VOTE",
    goal: 20,
    reward: { cents: 25, xp: 300 },
  },
  {
    id: "tours",
    title: "Tour Guide",
    group: "monthly",
    period: "month",
    event: "TOUR_COMPLETED",
    goal: 5,
    reward: { cents: 20, xp: 250 },
  },
  {
    id: "ast-million",
    title: "Million Token Saver",
    group: "monthly",
    period: "month",
    event: "AST_PATCH_APPLIED",
    sum: "tokensSaved",
    goal: 1_000_000,
    reward: { cents: 35, xp: 400 },
  },
  {
    id: "launches-triple",
    title: "Triple Launcher",
    group: "monthly",
    period: "month",
    event: "DEPLOY_SUCCESS",
    preds: [pred("firstForProject", "==", true)],
    goal: 3,
    reward: { cents: 50, xp: 500 },
  },
  {
    id: "healer-25",
    title: "Persistent Healer",
    group: "monthly",
    period: "month",
    event: "VISION_HEALED",
    goal: 25,
    reward: { cents: 30, xp: 350 },
  },
  {
    id: "template-clones",
    title: "Template Star",
    group: "monthly",
    period: "month",
    event: "TEMPLATE_CLONED",
    goal: 10,
    reward: { cents: 40, xp: 450 },
  },
]

const HIDDEN: Def[] = [
  {
    id: "midnight-hacker",
    title: "Midnight Hacker",
    group: "hidden",
    period: "day",
    event: "CHECKIN",
    preds: [pred("hour", "==", 0)],
    reward: { cents: 15, xp: 150 },
    hint: "The mission lives where the date changes.",
  },
  {
    id: "early-bird",
    title: "Early Bird",
    group: "hidden",
    period: "day",
    event: "CHECKIN",
    preds: [pred("hour", ">=", 5), pred("hour", "<=", 6)],
    reward: { cents: 15, xp: 150 },
    hint: "Dawn is worth more than noon.",
  },
  {
    id: "one-shot-miracle",
    title: "One-Shot Miracle",
    group: "hidden",
    period: "day",
    event: "BUILD_PASSED",
    preds: [pred("attempts", "==", 1)],
    reward: { cents: 15, xp: 150 },
    hint: "Some builds are born perfect. First try.",
  },
  {
    id: "minimalist",
    title: "Minimalist",
    group: "hidden",
    period: "day",
    event: "BUILD_PASSED",
    preds: [pred("tokens", "<=", 5000)],
    reward: { cents: 15, xp: 150 },
    hint: "Say more with 5,000 less.",
  },
  {
    id: "palindrome-commit",
    title: "Palindrome Commit",
    group: "hidden",
    period: "day",
    event: "GIT_COMMIT",
    preds: [pred("palindrome", "==", true)],
    reward: { cents: 15, xp: 150 },
    hint: "Read the message twice: once forwards, once back.",
  },
  {
    id: "zero-warning",
    title: "Zero Warning",
    group: "hidden",
    period: "day",
    event: "BUILD_PASSED",
    after: "BUILD_FAILED",
    preds: [pred("warnings", "==", 0)],
    reward: { cents: 15, xp: 150 },
    hint: "Turn red green, and silence everything.",
  },
  {
    id: "weekend-warrior",
    title: "Weekend Warrior",
    group: "hidden",
    period: "day",
    event: "BUILD_PASSED",
    preds: [pred("weekday", ">=", 5)],
    reward: { cents: 15, xp: 150 },
    hint: "Not everyone rests on days 6 and 7.",
  },
  {
    id: "polyglot-coder",
    title: "Polyglot Coder",
    group: "hidden",
    period: "day",
    event: "GIT_COMMIT",
    preds: [pred("langs", ">=", 3)],
    reward: { cents: 15, xp: 150 },
    hint: "Three tongues in a single breath.",
  },
  {
    id: "speed-demon",
    title: "Speed Demon",
    group: "hidden",
    period: "day",
    event: "BUILD_PASSED",
    after: "PROJECT_CREATED",
    withinMs: 60_000,
    reward: { cents: 15, xp: 150 },
    hint: "Sixty seconds from nothing to green.",
  },
  {
    id: "clean-slate",
    title: "Clean Slate",
    group: "hidden",
    period: "day",
    event: "TESTS_PASSED",
    after: "TESTS_FAILED",
    preds: [pred("failures", "==", 0)],
    reward: { cents: 15, xp: 150 },
    hint: "Fail first. Then pass without a scratch.",
  },
]

const PERMANENT = [...ECOSYSTEM, ...CLI, ...UI, ...BACKEND, ...BOTS]

const BY_ID = new Map([...PERMANENT, ...MONTHLY, ...HIDDEN].map((def) => [def.id, def]))

export const Catalog = {
  permanent: PERMANENT,
  monthlyPool: MONTHLY,
  hiddenPool: HIDDEN,
  all: [...PERMANENT, ...MONTHLY, ...HIDDEN],
  byId: BY_ID,

  active(at: number): Def[] {
    const m = monthIndex(at)
    const picks = MONTHLY.map((_, i) => MONTHLY[(m + i) % MONTHLY.length]).slice(0, MONTHLY_ROTATE)
    const hidden = HIDDEN[dayIndex(at) % HIDDEN.length]
    return [...PERMANENT, ...picks, hidden]
  },

  eventTypes(): string[] {
    return [...new Set(this.all.map((def) => def.event))].sort()
  },
}

export function periodOf(def: Def, at: number): string {
  return def.period == "ever" ? "" : def.period == "month" ? monthKeyOf(at) : dayKeyOf(at)
}
