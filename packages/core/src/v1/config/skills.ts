export * as ConfigSkillsV1 from "./skills"

import { Schema } from "effect"
import { PositiveInt } from "../../schema" // kilocode_change

export const Info = Schema.Struct({
  paths: Schema.optional(Schema.Array(Schema.String)).annotate({
    description: "Additional paths to skill folders",
  }),
  urls: Schema.optional(Schema.Array(Schema.String)).annotate({
    description: "URLs to fetch skills from (e.g., https://example.com/.well-known/skills/)",
  }),
  // kilocode_change start
  listing_budget: Schema.optional(PositiveInt).annotate({
    description:
      "Target size in characters for the skill listing in the system prompt (default: 100000). When the full listing is larger, descriptions are shortened, then omitted. Every skill with a description stays listed and loadable by name, so a names-only listing can still exceed the budget.",
  }),
  // kilocode_change end
})
export type Info = Schema.Schema.Type<typeof Info>
