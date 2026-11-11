import { Schema } from "effect"

/**
 * Which Kilo Swarm milestones this server has (docs/swarm-teams.md,
 * Backward compatibility), so clients feature-detect each one instead of
 * pinning a CLI version. Each is false while Kilo Swarm is off.
 */
const Shape = Schema.Struct({
  boardEvents: Schema.Boolean,
  team: Schema.Boolean,
  checkpoints: Schema.Boolean,
  steer: Schema.Boolean,
  crossDirectory: Schema.Boolean,
  workItems: Schema.Boolean,
  backgroundWorkers: Schema.Boolean,
}).annotate({ identifier: "KiloSwarmCapabilities" })

export const KiloSwarmCapabilities = Object.assign(Shape, {
  of(enabled: boolean): typeof Shape.Type {
    return {
      boardEvents: false,
      team: enabled,
      checkpoints: false,
      steer: false,
      crossDirectory: false,
      workItems: false,
      backgroundWorkers: false,
    }
  },
})
