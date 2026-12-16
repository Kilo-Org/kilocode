export * as KiloSessionOwnership from "./session-ownership.js"

import { Schema } from "effect"
import { SessionID } from "../session-id.js"

/** Producer-emitted ownership lineage for a Session created by a trusted source, such as a Flow run. */
export const Ownership = Schema.Struct({
  type: Schema.tag("flow-run"),
  sourceSessionID: SessionID,
}).annotate({ identifier: "Session.Ownership" })
export type Ownership = typeof Ownership.Type
