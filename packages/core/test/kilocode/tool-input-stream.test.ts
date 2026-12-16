import { expect, test } from "bun:test"
import { Effect } from "effect"
import { TestClock } from "effect/testing"
import { StreamEvent } from "@opencode/ai/effect"
import { Agent } from "@opencode/core/agent"
import { Bus } from "@opencode/core/bus"
import { Model } from "@opencode/core/model"
import { Provider } from "@opencode/core/provider"
import { Session } from "@opencode/core/session"
import { SessionMessage } from "@opencode/core/session/message"
import { createStreamEventPublisher } from "@opencode/core/session/runner/publish-stream-event"
import { SessionStep } from "@opencode/core/session/runner/step"
import { Event } from "@opencode/schema/event"
import { it } from "../lib/effect"

const sessionID = Session.ID.make("ses_kilo_tool_stream")

const capture = (streamToolInput?: boolean) => {
  const published: Array<{ readonly type: string; readonly data: unknown }> = []
  const bus: Pick<Bus.Interface, "publish"> = {
    publish: (definition, data) =>
      Effect.sync(() => {
        const event = { id: Event.ID.create(), type: definition.type, data } as Event.Payload<typeof definition>
        published.push({
          type: definition.durable ? Bus.versionedType(definition.type, definition.durable.version) : definition.type,
          data,
        })
        return event
      }),
  }
  return {
    published,
    publisher: createStreamEventPublisher(bus, {
      sessionID,
      agent: Agent.ID.make("build"),
      model: {
        id: Model.ID.make("model"),
        providerID: Provider.ID.opencode,
      },
      providerMetadataKey: "anthropic",
      started: 0,
      assistantMessageID: SessionMessage.ID.create(),
      streamToolInput,
    }),
  }
}

it.effect("batches and publishes tool input deltas when streamToolInput is enabled", () =>
  Effect.gen(function* () {
    const { published, publisher } = capture(true)
    yield* Effect.forEach(
      [
        StreamEvent.toolInputStart({ id: "call-write", name: "write" }),
        StreamEvent.toolInputDelta({ id: "call-write", name: "write", text: '{"path":"a.ts",' }),
        StreamEvent.toolInputDelta({ id: "call-write", name: "write", text: '"content":"one\\n' }),
      ],
      publisher.publish,
      { discard: true },
    )

    expect(published.filter((event) => event.type === "session.tool.input.delta")).toHaveLength(0)

    yield* TestClock.adjust("100 millis")
    expect(published.filter((event) => event.type === "session.tool.input.delta").map((event) => event.data)).toMatchObject([
      { id: "call-write", delta: '{"path":"a.ts","content":"one\\n' },
    ])

    yield* publisher.publish(StreamEvent.toolInputDelta({ id: "call-write", name: "write", text: 'two"}' }))
    yield* publisher.publish(StreamEvent.toolInputEnd({ id: "call-write", name: "write" }))

    expect(published.slice(-2).map((event) => event.type)).toEqual([
      "session.tool.input.delta",
      "session.tool.input.ended.1",
    ])
    expect(published.at(-2)?.data).toMatchObject({ id: "call-write", delta: 'two"}' })
    expect(published.at(-1)?.data).toMatchObject({
      id: "call-write",
      text: '{"path":"a.ts","content":"one\\ntwo"}',
    })
  }),
)

test("SessionStep.StreamToolInput defaults to false", async () => {
  expect(await Effect.runPromise(Effect.gen(function* () {
    return yield* SessionStep.StreamToolInput
  }))).toBe(false)
})
