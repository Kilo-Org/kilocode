export * as KiloRecapRpc from "./recap.js"

import { Schema } from "effect"
import { Rpc } from "../rpc.js"
import { AbsolutePath, optional } from "../schema.js"
import { SessionID } from "../session-id.js"

const portable = Schema.toStandardSchemaV1

export const Status = Schema.Literals(["generating", "ready", "dismissed"]).annotate({
  identifier: "KiloRecap.Status",
})
export type Status = typeof Status.Type

export const Source = Schema.Literals(["auto", "manual"]).annotate({
  identifier: "KiloRecap.Source",
})
export type Source = typeof Source.Type

export const State = Schema.Struct({
  sessionID: SessionID,
  status: Status,
  text: optional(Schema.String),
  /** Latest message ID covered by this recap; prevents regenerating twice for the same conversation point. */
  cursorMessageID: optional(Schema.String),
  source: optional(Source),
  updatedAt: Schema.Number,
}).annotate({ identifier: "KiloRecap.State" })
export interface State extends Schema.Schema.Type<typeof State> {}

export const ConfigObject = Schema.Struct({
  enabled: Schema.Boolean.pipe(optional).annotate({
    description: "Enable automatic session recaps when returning to an idle session (default: true)",
  }),
  away_minutes: Schema.Number.pipe(optional).annotate({
    description: "Minutes since the session was last viewed before generating a session recap (default: 30)",
  }),
  min_turns: Schema.Number.pipe(optional).annotate({
    description: "Minimum user/assistant turns required before auto-recapping (default: 3)",
  }),
}).annotate({ identifier: "KiloRecap.ConfigObject" })
export interface ConfigObject extends Schema.Schema.Type<typeof ConfigObject> {}

export const Config = Schema.Union([Schema.Boolean, ConfigObject]).annotate({
  identifier: "KiloRecap.Config",
  description: "Session recap configuration",
})
export type Config = typeof Config.Type

export const Settings = Schema.Struct({
  enabled: Schema.Boolean,
  /** The defining file, or a non-file source. Managed documents without a path and environment overrides are read-only. */
  source: Schema.Union([Schema.Literals(["default", "environment", "managed"]), AbsolutePath]),
}).annotate({ identifier: "KiloRecap.Settings" })
export interface Settings extends Schema.Schema.Type<typeof Settings> {}

export const GetInput = Schema.Struct({
  sessionID: SessionID,
}).annotate({ identifier: "KiloRecap.GetInput" })
export interface GetInput extends Schema.Schema.Type<typeof GetInput> {}

/** The server measures away time from when any client last viewed the session, and marks it viewed again. */
export const CheckInput = Schema.Struct({
  sessionID: SessionID,
}).annotate({ identifier: "KiloRecap.CheckInput" })
export interface CheckInput extends Schema.Schema.Type<typeof CheckInput> {}

/** Reported by clients while a session is on screen and when they leave it. */
export const SeenInput = Schema.Struct({
  sessionID: SessionID,
}).annotate({ identifier: "KiloRecap.SeenInput" })
export interface SeenInput extends Schema.Schema.Type<typeof SeenInput> {}

export const GenerateInput = Schema.Struct({
  sessionID: SessionID,
}).annotate({ identifier: "KiloRecap.GenerateInput" })
export interface GenerateInput extends Schema.Schema.Type<typeof GenerateInput> {}

export const DismissInput = Schema.Struct({
  sessionID: SessionID,
}).annotate({ identifier: "KiloRecap.DismissInput" })
export interface DismissInput extends Schema.Schema.Type<typeof DismissInput> {}

export const NullableState = Schema.NullOr(State)
export type NullableState = typeof NullableState.Type

/**
 * A recap text that an earlier generator budget cut off mid-sentence. Those are hidden and regenerated rather than
 * shown, because the end of a recap carries its next step.
 */
export function isClipped(text: string | undefined) {
  return text !== undefined && /(?:…|\.{3})$/u.test(text.trim())
}

export const Updated = Schema.Struct({
  sessionID: SessionID,
  recap: NullableState,
}).annotate({ identifier: "KiloRecap.Updated" })
export interface Updated extends Schema.Schema.Type<typeof Updated> {}

export const Definition = Rpc.define({
  id: "kilocode.recap",
  methods: {
    settings: {
      input: portable(Schema.Struct({})),
      output: portable(Settings),
      errors: {},
    },
    get: {
      input: portable(GetInput),
      output: portable(NullableState),
      errors: {},
    },
    check: {
      input: portable(CheckInput),
      output: portable(NullableState),
      errors: {},
    },
    seen: {
      input: portable(SeenInput),
      output: portable(Schema.Struct({})),
      errors: {},
    },
    generate: {
      input: portable(GenerateInput),
      output: portable(NullableState),
      errors: {},
    },
    dismiss: {
      input: portable(DismissInput),
      output: portable(Schema.Struct({})),
      errors: {},
    },
  },
  events: {
    updated: { schema: portable(Updated) },
  },
})
