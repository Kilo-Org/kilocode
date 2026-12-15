import { Schema } from "effect"
import { IndependentParams, IndependentWire, Params, WireParams } from "./params"

// Validation and advertised schema differ on purpose: the wire schema is one flat object for strict providers,
// while `Params` keeps the per-operation union and its cross-field rules.
function input(params: typeof Params | typeof IndependentParams, wire: typeof WireParams | typeof IndependentWire) {
  return {
    "~standard": {
      ...Schema.toStandardSchemaV1(params)["~standard"],
      jsonSchema: Schema.toStandardJSONSchemaV1(wire)["~standard"].jsonSchema,
    },
  }
}

export const IndependentInput = input(IndependentParams, IndependentWire)
export const Input = input(Params, WireParams)
