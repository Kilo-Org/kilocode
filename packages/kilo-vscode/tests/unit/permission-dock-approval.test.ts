import { test } from "bun:test"
import { fixture } from "../fixtures/run"

test(
  "permission dock renders provenance hints and capability-gated choices",
  () => fixture("permission-dock-approval"),
  30_000,
)
