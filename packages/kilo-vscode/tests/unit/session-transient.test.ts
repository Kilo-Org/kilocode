import { describe, expect, it } from "bun:test"
import { createTransientErrors, type TransientNotice } from "../../webview-ui/src/context/session-transient"

const setup = (initial: Record<string, TransientNotice[]> = {}) => {
  const store: Record<string, TransientNotice[]> = initial
  const controller = createTransientErrors({
    notices: () => store,
    set: (sessionID, notices) => {
      store[sessionID] = notices
    },
  })
  return { store, controller }
}

describe("transient in-chat notices", () => {
  it("adds a policy refusal as a transient notice for the session", () => {
    const { store, controller } = setup()
    expect(controller.add("session", "policy", { message: "Update Kilo.", reason: "policy_update_required" })).toBe(
      true,
    )
    expect(store.session).toHaveLength(1)
    expect(store.session?.[0]).toMatchObject({
      sessionID: "session",
      kind: "policy",
      message: "Update Kilo.",
      reason: "policy_update_required",
    })
    expect(store.session?.[0]?.id).toStartWith("transient:policy:")
  })

  it("keeps one notice per kind when a different kind arrives", () => {
    const { store, controller } = setup()
    controller.add("session", "model", { message: "Select model", reason: "model_unavailable" })
    controller.add("session", "policy", { message: "Update Kilo.", reason: "policy_update_required" })
    expect(store.session?.map((notice) => notice.kind)).toEqual(["model", "policy"])
  })

  it("replaces an earlier notice of the same kind", () => {
    const { store, controller } = setup()
    controller.add("session", "model", { message: "Select model", reason: "model_unavailable" })
    controller.add("session", "model", { message: "Unavailable model", reason: "model_unavailable" })
    expect(store.session).toHaveLength(1)
    expect(store.session?.[0]?.message).toBe("Unavailable model")
  })

  it("clears a notice when the policy resolves", () => {
    const { store, controller } = setup()
    controller.add("session", "policy", { message: "Update Kilo.", reason: "policy_update_required" })
    controller.applyPolicy({ status: "active" })
    expect(store.session).toHaveLength(0)
  })

  it("keeps the policy notice while the matching refusal remains", () => {
    const { store, controller } = setup()
    controller.add("session", "policy", { message: "Update Kilo.", reason: "policy_update_required" })
    controller.applyPolicy({ status: "unavailable", reason: "update-required" })
    expect(store.session).toHaveLength(1)
  })

  it("clears a policy notice when the policy reason changes", () => {
    const { store, controller } = setup()
    controller.add("session", "policy", { message: "Retry later.", reason: "policy_unavailable" })
    controller.applyPolicy({ status: "unavailable", reason: "update-required" })
    expect(store.session).toHaveLength(0)
  })

  it("keeps model notices when policy state updates", () => {
    const { store, controller } = setup()
    controller.add("session", "model", { message: "Select model", reason: "model_unavailable" })
    controller.applyPolicy({ status: "active" })
    expect(store.session).toHaveLength(1)
  })

  it("clears only model notices when a model is selected", () => {
    const { store, controller } = setup()
    controller.add("session", "model", { message: "Select model", reason: "model_unavailable" })
    controller.add("session", "policy", { message: "Update Kilo.", reason: "policy_update_required" })
    controller.clear("session", ["model"])
    expect(store.session).toHaveLength(1)
    expect(store.session?.[0]?.kind).toBe("policy")
  })

  it("skips sessions that cannot render transient chat notices", () => {
    const { store, controller } = setup()
    expect(controller.add("composer", "model", { message: "Select model", reason: "model_unavailable" })).toBe(false)
    expect(controller.add("cloud:abc", "model", { message: "Select model", reason: "model_unavailable" })).toBe(false)
    expect(store).toEqual({})
  })
})
