import { createContext, createMemo, For, useContext, type Accessor, type JSX } from "solid-js"
import { identity, palette, type AvatarIdentity } from "./agent-avatar-identity"

export type AgentAvatarStatus = "running"

// Map a tool part status to the only avatar state that changes its rendering.
// Finished, errored, cancelled, and waiting children all keep the static glyph.
export function taskStatus(status: string | undefined): AgentAvatarStatus | undefined {
  return status === "pending" || status === "running" ? "running" : undefined
}

// Sibling-aware identities. Surfaces that know the child list of one parent
// session provide it here, so the same agent gets the same color and glyph in
// every surface, and siblings never share both until the palette runs out.
const Palette = createContext<Accessor<Map<string, AvatarIdentity>>>()

export function AgentAvatarPalette(props: { ids: string[]; children: JSX.Element }) {
  const parent = useContext(Palette)
  const value = createMemo(() => palette(props.ids))
  // The outermost provider wins so nested transcripts keep the parent's colors.
  return <Palette.Provider value={parent ?? value}>{props.children}</Palette.Provider>
}

export function useAgentAvatarIds() {
  const shared = useContext(Palette)
  return createMemo(() => (shared ? [...shared().keys()] : []))
}

// Corner cells are dropped so the dot grid reads as a circle.
const GRID = Array.from({ length: 25 }, (_, index) => index).filter((index) => ![0, 4, 20, 24].includes(index))
// Interleave the frame dots so the shimmer costs three opacity animations per
// running avatar, regardless of how many dots surround its glyph.
const FRAME = [0, 1, 2].map((phase) => GRID.filter((cell) => cell % 3 === phase))

// Keep copies in the Swarm summary and newly expanded rows in phase.
function sync(event: AnimationEvent & { currentTarget: SVGGElement }) {
  for (const animation of event.currentTarget.getAnimations()) {
    animation.startTime = 0
  }
}

// Same cell geometry as the loading spinner, drawn as round dots on a 1px gap grid.
export function AgentAvatar(props: { id: string; status?: AgentAvatarStatus }) {
  const shared = useContext(Palette)
  const avatar = createMemo(() => shared?.().get(props.id) ?? identity(props.id))
  const lit = createMemo(() => new Set(avatar().cells))
  return (
    <svg
      data-component="agent-avatar"
      data-color={avatar().color}
      data-status={props.status}
      width="18"
      height="18"
      viewBox="0 0 19 19"
      aria-hidden="true"
    >
      <For each={FRAME}>
        {(group) => (
          <g onAnimationStart={sync}>
            <For each={group.filter((cell) => !lit().has(cell))}>
              {(cell) => <circle cx={(cell % 5) * 4 + 1.5} cy={Math.floor(cell / 5) * 4 + 1.5} r="1.5" />}
            </For>
          </g>
        )}
      </For>
      <For each={avatar().cells}>
        {(cell) => (
          <circle
            data-lit="true"
            cx={(cell % 5) * 4 + 1.5}
            cy={Math.floor(cell / 5) * 4 + 1.5}
            r="1.5"
            style={{ "--agent-avatar-order": `${cell}` }}
          />
        )}
      </For>
    </svg>
  )
}
