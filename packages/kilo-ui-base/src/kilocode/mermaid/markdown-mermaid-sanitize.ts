import DOMPurify from "dompurify"

// DOMPurify >= 3.1.7 dropped foreignObject from the default HTML integration
// points, which caused the inner <div> / <span> / <p> labels Mermaid renders
// inside <foreignObject> to be stripped during sanitization, leaving every
// shape with empty text. Restoring it via HTML_INTEGRATION_POINTS keeps the
// labels while still sanitizing untrusted markup.
const svgConfig = {
  USE_PROFILES: { html: true, svg: true, svgFilters: true },
  ADD_TAGS: ["foreignObject"],
  HTML_INTEGRATION_POINTS: { foreignobject: true },
  FORBID_TAGS: ["script"],
  FORBID_CONTENTS: ["script"],
}

/** Sanitize rendered Mermaid SVG before it is written to an innerHTML sink or stored in a preview request. */
export function sanitizeMermaidSvg(svg: string) {
  if (!DOMPurify.isSupported) return ""
  // Wrap the root SVG so DOMPurify keeps the outer <svg> element in every DOM implementation.
  const clean = DOMPurify.sanitize(`<div>${svg}</div>`, svgConfig)
  const wrapper = document.createElement("div")
  wrapper.innerHTML = clean
  const root = wrapper.firstElementChild
  if (wrapper.children.length === 1 && root?.tagName === "DIV") return root.innerHTML
  return clean
}
