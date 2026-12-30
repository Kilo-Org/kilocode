# Kilo Code: read the route's own facts from the listing

- Upstream: `Kilo-Org/kilocode`, mapped at `d1c58e8f` (opencode fork:
  packages/core/src/v1/config/provider.ts, packages/opencode/src/provider/provider.ts).
- Deliverables: `client/check.ts` (reference client, bun/node, no dependencies) and
  `server/` (a listing item whose `describedby` carries the provider-layer facts
  document `examples/facts/openrouter.claude-sonnet-5.5.json` inline, contract H4).
- Integration point: Kilo's plugin surface (`.opencode/plugins/`, the opencode plugin
  API it inherits): a plugin reads each `/models` response and checks only the
  `describedby` extension (C1-C3); facts `limit.context`/`limit.output` feed the
  same per-model limits the provider config resolves today, under explicit user
  configuration (C4). Warnings only; the response is never altered (C5).
- Behavior: decode `describedby` data, verify size and sha256 over the exact bytes,
  read limits type-checked; any failure is a warning and behavior is unchanged.
- Verification: `bun client/check.ts server/listing.json` prints
  `{"model":"anthropic/claude-sonnet-5.5","layer":"provider","context":1000000,"output":128000}`
  with digest and size verified. Not wired into a Kilo checkout; the checker is the
  contract logic the plugin load path would call.

- Issue: https://github.com/Kilo-Org/kilocode/issues/16910
- Draft PR: https://github.com/Kilo-Org/kilocode/pull/16909
