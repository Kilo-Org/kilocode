import type { Component, JSX } from "solid-js"

/**
 * Virtua positions rows using cached heights. A taller row can grow the scroller,
 * letting the bottom pin move it out of range before Virtua measures it. Once
 * unmounted, the row comes back into range and the cycle repeats. Clip overflow
 * in chat-layout.css so only measured heights determine the scroll range.
 */
export const VirtualBox: Component<{
  ref?: HTMLDivElement | ((el: HTMLDivElement) => void)
  style?: JSX.CSSProperties
  children?: JSX.Element
}> = (box) => (
  <div ref={box.ref} style={box.style} data-slot="message-list-virtual">
    {box.children}
  </div>
)
