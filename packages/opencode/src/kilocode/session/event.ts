import { BusEvent } from "@/bus/bus-event"
import { MessageID, SessionID } from "@/session/schema"
import { Schema } from "effect"

// "superseded": the turn handed off to a queued follow-up after draining its
// current step. Distinct from "interrupted" so clients do not surface a
// premature-stop warning for a deliberate queue handoff.
const CloseReason = Schema.Literals(["completed", "error", "interrupted", "superseded"])

const hint =
  "A hint for attribution only, omitted independently when absent or invalid; billing, quota or authorization consumers must use server-verified data."

export const KiloSessionEvent = {
  TurnOpen: BusEvent.define(
    "session.turn.open",
    Schema.Struct({
      sessionID: SessionID,
    }),
  ),
  TurnClose: BusEvent.define(
    "session.turn.close",
    Schema.Struct({
      sessionID: SessionID,
      parentID: Schema.optional(SessionID),
      reason: CloseReason,
      turnId: Schema.optional(MessageID.annotate({ description: `Client-reported starting user message ID. ${hint}` })),
      requestedModel: Schema.optional(
        Schema.Struct({
          providerID: Schema.String,
          modelID: Schema.String,
          variant: Schema.optional(Schema.String),
        }).annotate({
          description: `Client-reported model selection of the starting user message, before routing. An invalid variant is omitted on its own. ${hint}`,
        }),
      ),
      isAuto: Schema.optional(
        Schema.Boolean.annotate({ description: `Client-reported flag for a Kilo Auto selection. ${hint}` }),
      ),
      continuationIds: Schema.optional(
        Schema.Array(MessageID).annotate({
          description: `Client-reported later user message IDs within this loop. Omitted when any ID is invalid or more than 64 are observed. ${hint}`,
        }),
      ),
    }),
  ),
  // FIFO snapshot of queued (waiting, not-yet-running)
  // user message IDs per session, for remote clients (mobile) to show
  // "Queued" badges. The currently-running turn's own message is not included.
  QueueChanged: BusEvent.define(
    "session.queue.changed",
    Schema.Struct({
      sessionID: SessionID,
      queued: Schema.Array(MessageID),
    }),
  ),
}

export type KiloSessionCloseReason = Schema.Schema.Type<typeof CloseReason>
