import { lazy } from "@/kilocode/cli/lazy-commands"

export const KiloConsoleCommand = lazy({
  command: "console",
  describe: "open or stop the local Kilo Console (deprecated)",
  load: async () => (await import("@/kilocode/cli/cmd/console")).KiloConsoleCommand,
})

export const CloudCommand = lazy({
  command: "cloud",
  describe: "run Cloud Agent tasks",
  load: async () => (await import("@/kilocode/cli/cmd/cloud")).CloudCommand,
})

export const RollCallCommand = lazy({
  command: "roll-call <filter>",
  describe: "batch-test text models matching a filter for connectivity and latency",
  load: async () => (await import("@/kilocode/cli/cmd/roll-call")).RollCallCommand,
})

export const ProfileCommand = lazy({
  command: "profile",
  describe: "show Kilo account profile",
  load: async () => (await import("@/kilocode/cli/cmd/profile")).ProfileCommand,
})

export const QuestCommand = lazy({
  command: "quest",
  describe: "Kilo Quest Center: active quests, progress, and event logging",
  load: async () => (await import("@/kilocode/cli/cmd/quest")).QuestCommand,
})

export const CheckinCommand = lazy({
  command: "checkin",
  describe: "claim the daily Kilo check-in reward and starter credit",
  load: async () => (await import("@/kilocode/cli/cmd/checkin")).CheckinCommand,
})

export const RankCommand = lazy({
  command: "rank",
  describe: "Kilo monthly Top 100 quest ranking",
  load: async () => (await import("@/kilocode/cli/cmd/rank")).RankCommand,
})

export const PromoCommand = lazy({
  command: "promo <code>",
  describe: "redeem a Kilo promo code for event credits",
  load: async () => (await import("@/kilocode/cli/cmd/promo")).PromoCommand,
})

export const ArenaCommand = lazy({
  command: "arena",
  describe: "Kilo Arena: blind model battles, TTFT measurement, voting, and the Elo leaderboard",
  load: async () => (await import("@/kilocode/cli/cmd/arena")).ArenaCommand,
})

export const GatewayCommand = lazy({
  command: "gateway",
  describe: "Kilo Gateway: routing tiers, rate limits, circuit breakers, and downgrade detection",
  load: async () => (await import("@/kilocode/cli/cmd/gateway")).GatewayCommand,
})

export const AutoCommand = lazy({
  command: "auto",
  describe: "custom auto routers: register client models and run client evals",
  load: async () => (await import("@/kilocode/cli/cmd/auto")).AutoCommand,
})

export const RemoteCommand = lazy({
  command: "remote",
  describe: "enable remote connection for real-time session relay",
  load: async () => (await import("@/cli/cmd/remote")).RemoteCommand,
})

export const DaemonCommand = lazy({
  command: "daemon",
  describe: "manage the local kilo daemon",
  load: async () => (await import("@/kilocode/cli/cmd/daemon")).DaemonCommand,
})

export const ConfigCLICommand = lazy({
  command: "config",
  describe: "configuration tools",
  load: async () => (await import("@/cli/cmd/config")).ConfigCommand,
})

export const WorktreeCommand = lazy({
  command: "worktree",
  describe: "manage git worktrees",
  load: async () => (await import("@/kilocode/cli/cmd/worktree")).WorktreeCommand,
})

export const PtySmokeCommand = lazy({
  command: "__pty-smoke",
  describe: false,
  load: async () => (await import("@/kilocode/cli/cmd/pty-smoke")).PtySmokeCommand,
})

export const DevSetupCommand = lazy({
  command: "dev-setup",
  describe: "install a `kilodev` shell alias for this checkout",
  load: async () => (await import("@/kilocode/cli/dev-setup")).DevSetupCommand,
})

export const DevAliasCommand = lazy({
  command: "dev-alias [shell]",
  describe: false,
  load: async () => (await import("@/kilocode/cli/dev-setup")).DevAliasCommand,
})
