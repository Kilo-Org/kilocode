export function swarmWorktreesEnabled() {
  return process.env.KILO_AGENT_MANAGER_HOST === "1" && process.env.KILO_SWARM_WORKTREES === "1"
}
