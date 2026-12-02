import { describe, expect, mock, test } from "bun:test"
import { Effect } from "effect"
import { AccountError, EventsReauthorizationRequired } from "@/kilocode/account/uts"
import type { PresenceCredential } from "@/kilocode/presence/credential"

const attachedCalls: string[][] = []
const connects: string[] = []

const realSessions = await import("@/kilo-sessions/kilo-sessions")
const realSetAttached = realSessions.KiloSessions.setAttachedSessions
mock.module("@/kilo-sessions/kilo-sessions", () => ({
  ...realSessions,
  KiloSessions: {
    ...realSessions.KiloSessions,
    setAttachedSessions: (ids: readonly string[]) => {
      attachedCalls.push([...ids])
      realSetAttached(ids)
    },
  },
}))

let credential: () => Promise<PresenceCredential | undefined> = async () => ({
  token: "tok",
  owner: "acct-a",
  isCurrent: () => true,
})
mock.module("@/kilocode/account/serve", () => ({
  serveAccount: { presenceCredential: () => credential() },
}))
mock.module("@/kilocode/event-service/client", () => ({
  EventServiceClient: class {
    async connect() {
      connects.push("connect")
    }
    disconnect() {}
    subscribe() {}
    unsubscribe() {}
    onReconnect() {
      return () => {}
    }
  },
}))

const { KiloViewers } = await import("@/kilocode/presence/service")
const { GlobalBus } = await import("@/bus/global")

const uid = "11111111-1111-4111-8111-111111111111"

function run(body: (viewers: {
  update: (s: {
    viewer: { id: string; active: boolean }
    attached: readonly string[]
    visible: readonly string[]
  }) => Effect.Effect<void>
  invalidateAuth: () => Effect.Effect<void>
}) => Effect.Effect<void>) {
  return Effect.gen(function* () {
    const v = yield* KiloViewers.Service
    yield* body(v)
  }).pipe(Effect.provide(KiloViewers.layer), Effect.runPromise)
}

function toasts(fn: () => Promise<void>) {
  const messages: string[] = []
  const listener = (event: { payload?: { type?: string; properties?: { message?: string } } }) => {
    if (event.payload?.type === "tui.toast.show" && event.payload.properties?.message)
      messages.push(event.payload.properties.message)
  }
  GlobalBus.on("event", listener)
  return fn()
    .then(() => messages)
    .finally(() => GlobalBus.off("event", listener))
}

describe("KiloViewers.Service", () => {
  test("pushes the attached union to KiloSessions on change", async () => {
    attachedCalls.length = 0
    await run((v) => v.update({ viewer: { id: uid, active: true }, attached: ["ses_a"], visible: ["ses_a"] }))
    expect(attachedCalls).toEqual([["ses_a"], []])
  })

  test("does not re-push an unchanged attached union", async () => {
    attachedCalls.length = 0
    await run((v) =>
      Effect.gen(function* () {
        yield* v.update({ viewer: { id: uid, active: true }, attached: ["ses_a"], visible: ["ses_a"] })
        yield* v.update({ viewer: { id: uid, active: true }, attached: ["ses_a"], visible: ["ses_a"] })
      }),
    )
    expect(attachedCalls).toEqual([["ses_a"], []])
  })

  test("unions attached sessions across viewers", async () => {
    attachedCalls.length = 0
    await run((v) =>
      Effect.gen(function* () {
        yield* v.update({ viewer: { id: uid, active: true }, attached: ["ses_a"], visible: ["ses_a"] })
        yield* v.update({ viewer: { id: "22222222-2222-4222-8222-222222222222", active: false }, attached: ["ses_b"], visible: [] })
      }),
    )
    expect(attachedCalls).toEqual([["ses_a"], ["ses_a", "ses_b"], []])
  })

  test("invalidateAuth does not throw and clears presence state", async () => {
    attachedCalls.length = 0
    await run((v) =>
      Effect.gen(function* () {
        yield* v.update({ viewer: { id: uid, active: true }, attached: ["ses_a"], visible: ["ses_a"] })
        yield* v.invalidateAuth()
      }),
    )
    expect(attachedCalls.length).toBeGreaterThanOrEqual(1)
  })

  test("a signed-in account connects presence", async () => {
    connects.length = 0
    credential = async () => ({ token: "tok", owner: "acct-a", isCurrent: () => true })
    await run((v) => v.update({ viewer: { id: uid, active: true }, attached: ["ses_a"], visible: ["ses_a"] }))
    expect(connects).toEqual(["connect"])
  })

  test("signed out keeps presence off and prompts to sign in once", async () => {
    connects.length = 0
    credential = async () => undefined
    const messages = await toasts(() =>
      run((v) =>
        Effect.gen(function* () {
          yield* v.update({ viewer: { id: uid, active: true }, attached: ["ses_a"], visible: ["ses_a"] })
          yield* v.update({ viewer: { id: uid, active: true }, attached: ["ses_a"], visible: ["ses_a"] })
        }),
      ),
    )
    expect(connects).toEqual([])
    expect(messages).toEqual(["Sign in to Kilo to share which sessions you are viewing: `kilo account login`."])
  })

  test("a refused credential stops presence and names the next step", async () => {
    connects.length = 0
    credential = async () => Promise.reject(new EventsReauthorizationRequired())
    const messages = await toasts(() =>
      run((v) => v.update({ viewer: { id: uid, active: true }, attached: ["ses_a"], visible: ["ses_a"] })),
    )
    expect(connects).toEqual([])
    expect(messages).toEqual([
      "To share which sessions you are viewing, run `kilo account logout` and then `kilo account login`.",
    ])
  })

  test("a retryable account failure still attempts the socket", async () => {
    connects.length = 0
    credential = async () => Promise.reject(new AccountError("busy", "account_busy"))
    await run((v) => v.update({ viewer: { id: uid, active: true }, attached: ["ses_a"], visible: ["ses_a"] }))
    expect(connects).toEqual(["connect"])
  })

  test("invalidateAuth retries a refusal after a fresh sign-in", async () => {
    connects.length = 0
    credential = async () => Promise.reject(new EventsReauthorizationRequired())
    await run((v) =>
      Effect.gen(function* () {
        yield* v.update({ viewer: { id: uid, active: true }, attached: ["ses_a"], visible: ["ses_a"] })
        expect(connects).toEqual([])
        credential = async () => ({ token: "tok", owner: "acct-b", isCurrent: () => true })
        yield* v.invalidateAuth()
      }),
    )
    expect(connects).toEqual(["connect"])
  })
})
