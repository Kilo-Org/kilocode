import { selectScenarios } from "../selector"
import { GA_COMPATIBILITY_CASES, gaCompatibilityCatalog } from "./compatibility"
import { GA_ENROLLMENT_CASES, gaEnrollmentCatalog } from "./enrollment"
import type { GaCatalog, GaExecutionModeDescriptor } from "./types"

export * from "./types"
export * from "./wire"
export { GA_ENROLLMENT_CASES, GA_MULTI_ORG_CASES, gaEnrollmentCatalog, gaEnrollmentCategories } from "./enrollment"
export {
  GA_COMPATIBILITY_CASES,
  gaCompatibilityCatalog,
  gaCompatibilityCategories,
} from "./compatibility"

export const GA_EXECUTION_MODES: GaExecutionModeDescriptor[] = [
  {
    id: "fixture",
    description: "Loopback profile, issuer, model and MCP servers with local authenticated tokens",
    authenticated: true,
    transitions: true,
    env: [],
  },
  {
    id: "cloud-api",
    description: "Authenticated real Cloud API reads with operator-driven enrollment transitions",
    authenticated: true,
    transitions: true,
    env: [
      "KILO_E2E_MANAGED_POLICY_MODE",
      "KILO_E2E_CLOUD_API_URL",
      "KILO_E2E_CLOUD_API_ORG_ID",
      "KILO_E2E_CLOUD_API_TOKEN",
      "KILO_E2E_CLOUD_API_OS",
      "KILO_E2E_CLOUD_API_APPROVED_SCOPE",
      "KILO_E2E_CLOUD_API_DEPLOYED_REVISION",
    ],
  },
]

export function buildGaCatalog(): GaCatalog {
  return {
    enrollment: gaEnrollmentCatalog(),
    compatibility: gaCompatibilityCatalog(),
    executionModes: structuredClone(GA_EXECUTION_MODES),
  }
}

export function gaCatalogIds(): string[] {
  return [...GA_ENROLLMENT_CASES, ...GA_COMPATIBILITY_CASES].map((entry) => entry.id)
}

export function listManagedPolicyGaCases(selectors?: readonly string[]) {
  const catalog = [...GA_ENROLLMENT_CASES, ...GA_COMPATIBILITY_CASES].map((entry) => ({
    id: entry.id,
    title: entry.title,
    group: entry.group,
  }))
  return selectScenarios(catalog, [...(selectors ?? [])], catalog)
}
