import { describe, expect, test } from "bun:test"
import { hasConnectedProvider } from "../../src/util/connected-provider"
import { keylessGateway } from "../kilocode/keyless-gateway" // kilocode_change(gateway)

const opencode = { providerID: "opencode", status: "active" } as const
const ollama = { providerID: "ollama", status: "active" } as const
const providers = [{ id: "opencode" }, { id: "ollama" }]

describe("hasConnectedProvider", () => {
  // kilocode_change start - gateway: an anonymous catalog is available without signing in
  test("the keyless Kilo Gateway alone is not a connection", () => {
    using _host = keylessGateway()
    const catalog = { providers: [...providers, { id: "kilo" }], models: [{ ...opencode, providerID: "kilo" }] }
    const env = { type: "env" as const, name: "KILO_API_KEY" }
    expect(hasConnectedProvider({ ...catalog, integrations: [] })).toBe(false)
    expect(hasConnectedProvider({ ...catalog, integrations: [{ connections: [env] }] })).toBe(true)
    expect(hasConnectedProvider({ ...catalog, integrations: [], models: [...catalog.models, ollama] })).toBe(true)
  })
  // kilocode_change end
  test.each<[string, Parameters<typeof hasConnectedProvider>[0], boolean]>([
    ["nothing listed", { integrations: [], providers: [], models: [] }, false],
    ["only OpenCode's keyless models", { integrations: [{ connections: [] }], providers, models: [opencode] }, false],
    [
      "a stored credential",
      {
        integrations: [
          {
            connections: [
              {
                type: "credential",
                method: "key",
                id: "cred_1",
                label: "Work",
              },
            ],
          },
        ],
        providers: [],
        models: [],
      },
      true,
    ],
    [
      "a detected environment variable",
      {
        integrations: [{ connections: [{ type: "env", name: "OPENAI_API_KEY" }] }],
        providers: [],
        models: [],
      },
      true,
    ],
    ["a provider declared only in config", { integrations: [], providers, models: [opencode, ollama] }, true],
    [
      "only deprecated models",
      {
        integrations: [],
        providers,
        models: [{ ...ollama, status: "deprecated" }],
      },
      false,
    ],
    [
      "models of a provider that is not listed",
      { integrations: [], providers: [{ id: "opencode" }], models: [ollama] },
      false,
    ],
  ])("%s", (_, input, expected) => {
    expect(hasConnectedProvider(input)).toBe(expected)
  })
})
