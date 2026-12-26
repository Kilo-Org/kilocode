import { describe, expect, test } from "bun:test"
import { commandTarget, receivingModel, unsupportedAttachments, type Capabilities, type Modality } from "../../src/kilocode/attachment-support"

const all: Capabilities = { image: true, audio: true, video: true, pdf: true }
const none: Capabilities = { image: false, audio: false, video: false, pdf: false }

describe("unsupportedAttachments", () => {
  test.each<{ name: string; mime: string; caps: Capabilities | undefined; expected: Modality[] }>([
    { name: "image on image-capable model", mime: "image/png", caps: all, expected: [] },
    {
      name: "image on model without image input",
      mime: "image/png",
      caps: { ...all, image: false },
      expected: ["image"],
    },
    { name: "pdf unsupported", mime: "application/pdf", caps: { ...all, pdf: false }, expected: ["pdf"] },
    { name: "audio unsupported", mime: "audio/mpeg", caps: { ...all, audio: false }, expected: ["audio"] },
    { name: "video unsupported", mime: "video/mp4", caps: { ...all, video: false }, expected: ["video"] },
    { name: "text file is not an attachment", mime: "text/plain", caps: none, expected: [] },
    { name: "svg is an image attachment", mime: "image/svg+xml", caps: { ...all, image: false }, expected: ["image"] },
    { name: "unknown mime ignored", mime: "application/zip", caps: none, expected: [] },
    { name: "unknown model allowed", mime: "image/png", caps: undefined, expected: [] },
  ])("$name", ({ mime, caps, expected }) => {
    const result = unsupportedAttachments([{ type: "file", mime, filename: "a" }], caps)
    expect(result.map((item) => item.modality)).toEqual(expected)
  })

  test("text parts are ignored and filename is reported", () => {
    const result = unsupportedAttachments(
      [{ type: "text" }, { type: "file", mime: "image/png", filename: "shot.png" }],
      none,
    )
    expect(result).toEqual([{ filename: "shot.png", modality: "image" }])
  })
})

describe("receivingModel", () => {
  const selected = { providerID: "a", modelID: "primary" }
  const parent = { parentID: undefined, agent: undefined, model: undefined }
  const child = { parentID: "p", agent: "general", model: { providerID: "b", id: "child" } }

  test.each<{ name: string; mode: string; session: Parameters<typeof receivingModel>[0]["session"]; expected: { providerID: string; modelID: string } | undefined }>([
    { name: "normal prompt without session", mode: "normal", session: undefined, expected: selected },
    { name: "normal prompt in a root session", mode: "normal", session: parent, expected: selected },
    { name: "shell mode sends no attachments", mode: "shell", session: parent, expected: undefined },
    { name: "shell mode without session", mode: "shell", session: undefined, expected: undefined },
    { name: "steering uses the child model", mode: "normal", session: child, expected: { providerID: "b", modelID: "child" } },
    { name: "shell mode while steering uses the child model", mode: "shell", session: child, expected: { providerID: "b", modelID: "child" } },
    { name: "child without a model falls back", mode: "normal", session: { ...child, model: undefined }, expected: selected },
  ])("$name", ({ mode, session, expected }) => {
    expect(receivingModel({ mode, session, selected })).toEqual(expected)
  })

  const command = { model: selected, subtask: false }
  test.each<{ name: string; mode: string; session: Parameters<typeof receivingModel>[0]["session"]; routed: typeof command; expected: { providerID: string; modelID: string } | undefined }>([
    { name: "slash command in a root session resolves to the selected model", mode: "normal", session: parent, routed: command, expected: selected },
    { name: "slash command without session resolves to the selected model", mode: "normal", session: undefined, routed: command, expected: selected },
    { name: "slash command in shell mode is not checked", mode: "shell", session: parent, routed: command, expected: undefined },
    { name: "slash command with a command model uses that model", mode: "normal", session: parent, routed: { model: { providerID: "c", modelID: "command" }, subtask: false }, expected: { providerID: "c", modelID: "command" } },
    { name: "subtask command has no receiver", mode: "normal", session: parent, routed: { subtask: true }, expected: undefined },
  ])("$name", ({ mode, session, routed, expected }) => {
    expect(receivingModel({ mode, session, selected, command: routed })).toEqual(expected)
  })
})

describe("commandTarget", () => {
  const selected = { providerID: "a", modelID: "primary" }
  const agents = [
    { name: "build", mode: "primary" },
    { name: "general", mode: "subagent" },
    { name: "planner", mode: "primary", model: { providerID: "c", modelID: "agent" } },
  ]

  test.each<{ name: string; input: Parameters<typeof commandTarget>[0]; expected: { subtask: boolean; model?: { providerID: string; modelID: string } } }>([
    { name: "plain command uses the selected model", input: { command: {}, selected, agents, agent: "build" }, expected: { subtask: false, model: selected } },
    { name: "command model wins", input: { command: { model: "d/family/command" }, selected, agents, agent: "build" }, expected: { subtask: false, model: { providerID: "d", modelID: "family/command" } } },
    { name: "command agent model wins over selected", input: { command: { agent: "planner" }, selected, agents, agent: "build" }, expected: { subtask: false, model: { providerID: "c", modelID: "agent" } } },
    { name: "command agent without a model falls back to selected", input: { command: { agent: "build" }, selected, agents, agent: "build" }, expected: { subtask: false, model: selected } },
    { name: "explicit subtask command has no model", input: { command: { subtask: true }, selected, agents, agent: "build" }, expected: { subtask: true } },
    { name: "subagent command defaults to subtask", input: { command: { agent: "general" }, selected, agents, agent: "build" }, expected: { subtask: true } },
    { name: "subagent command with subtask false is checked", input: { command: { agent: "general", subtask: false }, selected, agents, agent: "build" }, expected: { subtask: false, model: selected } },
  ])("$name", ({ input, expected }) => {
    expect(commandTarget(input)).toEqual(expected)
  })
})

describe("mcp resources", () => {
  test.each<{ name: string; source: { type: string } | undefined; expected: Modality[] }>([
    { name: "resource parts are skipped", source: { type: "resource" }, expected: [] },
    { name: "file source still checked", source: { type: "file" }, expected: ["image"] },
    { name: "no source still checked", source: undefined, expected: ["image"] },
  ])("$name", ({ source, expected }) => {
    const result = unsupportedAttachments([{ type: "file", mime: "image/svg+xml", source }], none)
    expect(result.map((item) => item.modality)).toEqual(expected)
  })
})
