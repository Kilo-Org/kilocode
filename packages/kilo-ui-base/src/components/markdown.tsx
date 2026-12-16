import { useMarked } from "../context/marked"
import { deferredHighlight, fnv1a } from "../context/marked" // kilocode_change
import { useI18n } from "../context/i18n"
import { usePreviewHost } from "../context/preview"
import DOMPurify from "dompurify"
import morphdom from "morphdom"
import { checksum } from "@opencode/util/encode"
import {
  ComponentProps,
  createEffect,
  createMemo,
  createResource,
  createSignal,
  createUniqueId,
  onCleanup,
  splitProps,
} from "solid-js"
import { isServer } from "solid-js/web"
import { canReusePendingBlock, project, type Block, type Projection } from "./markdown-stream"
import {
  disposeStreamingCode,
  highlightInProcess,
  highlightStreamingCode,
  MarkdownWorkerDisposedError,
  MarkdownWorkerSupersededError,
  MarkdownWorkerUnavailableError,
} from "./markdown-worker"
import { markdownBlockKey, type MarkdownToken } from "./markdown-worker-protocol"
import { shouldResetCodeTokens, type RenderedCodeState } from "./markdown-code-state"
// kilocode_change start: Mermaid rendering and morphdom guards for highlighted blocks
import {
  cleanupMermaidActions,
  hasMermaid,
  preserveMermaid,
  renderMermaid,
  type MermaidLabels,
} from "../kilocode/mermaid/markdown-mermaid"
import { preserveStreamingHighlight } from "../kilocode/markdown-stream-highlight"
import { patchCodeTokens } from "../kilocode/markdown-code-tokens"
// kilocode_change end

type Entry = {
  raw: string
  hash: string
} & ({ html: string } | { paragraph: string })

type RenderedBlock =
  | (Entry & { key: string; mode: Exclude<Block["mode"], "code"> })
  | {
      key: string
      mode: "code"
      raw: string
      src: string // kilocode_change - Mermaid consumes delimiter-free source while raw preserves stream identity
      hash: string
      language: string
      complete: boolean
      generation: number
      stable: MarkdownToken[]
      unstable: MarkdownToken[]
    }

type RenderResult = {
  text: string
  blocks: RenderedBlock[]
}

const max = 200
const cache = new Map<string, Entry>()
const renderedCodeTokens = new WeakMap<HTMLDivElement, RenderedCodeState>()

if (typeof window !== "undefined" && DOMPurify.isSupported) {
  DOMPurify.addHook("afterSanitizeAttributes", (node: Element) => {
    if (!(node instanceof HTMLAnchorElement)) return
    if (node.target !== "_blank") return

    const rel = node.getAttribute("rel") ?? ""
    const set = new Set(rel.split(/\s+/).filter(Boolean))
    set.add("noopener")
    set.add("noreferrer")
    node.setAttribute("rel", Array.from(set).join(" "))
  })
}

const config = {
  USE_PROFILES: { html: true, mathMl: true },
  SANITIZE_NAMED_PROPS: true,
  FORBID_TAGS: ["style"],
  FORBID_CONTENTS: ["style", "script"],
  ADD_TAGS: ["svg", "path"],
  ADD_ATTR: ["d", "viewBox", "preserveAspectRatio", "xmlns", "target"],
}

const iconPaths = {
  copy: '<path d="M6.2513 6.24935V2.91602H17.0846V13.7493H13.7513M13.7513 6.24935V17.0827H2.91797V6.24935H13.7513Z" stroke="currentColor" stroke-linecap="round"/>',
  check: '<path d="M5 11.9657L8.37838 14.7529L15 5.83398" stroke="currentColor" stroke-linecap="square"/>',
}

function renderProse(html: string, live: boolean) {
  if (!DOMPurify.isSupported) return { html: "" }
  // Marked still decides what's prose on every reveal. An unformatted paragraph can go straight
  // to a text node without parsing a second document. Entities and markup need the full HTML path.
  const plain = live && /^<p>([^<&\r\0]*)<\/p>\n$/.exec(html)
  if (plain) return { paragraph: plain[1]! }
  return { html: DOMPurify.sanitize(html, config) }
}

function escape(text: string) {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

function fallback(markdown: string) {
  return escape(markdown).replace(/\r\n?/g, "\n").replace(/\n/g, "<br>")
}

let shikiLanguages: Promise<Record<string, unknown>> | undefined
function getBundledLanguages() {
  return (shikiLanguages ??= import("shiki")
    .then((mod) => mod.bundledLanguages)
    .catch((err) => {
      shikiLanguages = undefined
      throw err
    }))
}

async function code(text: string, language: string | undefined, key: string, complete = false) {
  let name = "text"
  try {
    name = language && language in (await getBundledLanguages()) ? language : "text"
    const result = await highlightStreamingCode(key, text, name, complete)
    return { language: name, generation: result.generation, stable: result.stable, unstable: result.unstable }
  } catch (error) {
    const plain = { language: name, generation: 0, stable: [], unstable: [[text, ""] as MarkdownToken] }
    // kilocode_change start: a superseded or disposed request is stale, and the newest one renders the block. Any
    // other failure means this host has no worker, so a finished block is tokenized here in the same shape.
    if (error instanceof MarkdownWorkerDisposedError || error instanceof MarkdownWorkerSupersededError) return plain
    if (!(error instanceof MarkdownWorkerUnavailableError)) console.error("Markdown highlighting worker failed", error)
    if (!complete) return plain
    return highlightInProcess(text, name).catch((cause) => {
      console.warn("Code highlight failed", name, cause)
      return plain
    })
    // kilocode_change end
  }
}

type CopyLabels = {
  copy: string
  copied: string
}

const urlPattern = /^https?:\/\/[^\s<>()`"']+$/

function codeUrl(text: string) {
  const href = text.trim().replace(/[),.;!?]+$/, "")
  if (!urlPattern.test(href)) return
  try {
    const url = new URL(href)
    return url.toString()
  } catch {
    return
  }
}

function createIcon(path: string, slot: string) {
  const icon = document.createElement("div")
  icon.setAttribute("data-component", "icon")
  icon.setAttribute("data-size", "small")
  icon.setAttribute("data-slot", slot)
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg")
  svg.setAttribute("data-slot", "icon-svg")
  svg.setAttribute("fill", "none")
  svg.setAttribute("viewBox", "0 0 20 20")
  svg.setAttribute("aria-hidden", "true")
  svg.innerHTML = path
  icon.appendChild(svg)
  return icon
}

function createCopyButton(labels: CopyLabels) {
  const button = document.createElement("button")
  button.type = "button"
  button.setAttribute("data-component", "icon-button")
  button.setAttribute("data-variant", "secondary")
  button.setAttribute("data-size", "small")
  button.setAttribute("data-slot", "markdown-copy-button")
  button.setAttribute("aria-label", labels.copy)
  button.setAttribute("data-tooltip", labels.copy)
  button.appendChild(createIcon(iconPaths.copy, "copy-icon"))
  button.appendChild(createIcon(iconPaths.check, "check-icon"))
  return button
}

function setCopyState(button: HTMLButtonElement, labels: CopyLabels, copied: boolean) {
  if (copied) {
    button.setAttribute("data-copied", "true")
    button.setAttribute("aria-label", labels.copied)
    button.setAttribute("data-tooltip", labels.copied)
    return
  }
  button.removeAttribute("data-copied")
  button.setAttribute("aria-label", labels.copy)
  button.setAttribute("data-tooltip", labels.copy)
}

function ensureCodeWrapper(block: HTMLPreElement, labels: CopyLabels) {
  const parent = block.parentElement
  if (!parent) return
  const wrapped = parent.getAttribute("data-component") === "markdown-code"
  if (!wrapped) {
    const wrapper = document.createElement("div")
    wrapper.setAttribute("data-component", "markdown-code")
    parent.replaceChild(wrapper, block)
    wrapper.appendChild(block)
    wrapper.appendChild(createCopyButton(labels))
    return
  }

  const buttons = Array.from(parent.querySelectorAll('[data-slot="markdown-copy-button"]')).filter(
    (el): el is HTMLButtonElement => el instanceof HTMLButtonElement,
  )

  if (buttons.length === 0) {
    parent.appendChild(createCopyButton(labels))
    return
  }

  for (const button of buttons.slice(1)) {
    button.remove()
  }
}

function markCodeLinks(root: HTMLDivElement) {
  const codeNodes = Array.from(root.querySelectorAll(":not(pre) > code"))
  for (const code of codeNodes) {
    const href = codeUrl(code.textContent ?? "")
    const parentLink =
      code.parentElement instanceof HTMLAnchorElement && code.parentElement.classList.contains("external-link")
        ? code.parentElement
        : null

    if (!href) {
      if (parentLink) parentLink.replaceWith(code)
      continue
    }

    if (parentLink) {
      parentLink.href = href
      continue
    }

    const link = document.createElement("a")
    link.href = href
    link.className = "external-link"
    link.target = "_blank"
    link.rel = "noopener noreferrer"
    code.parentNode?.replaceChild(link, code)
    link.appendChild(code)
  }
}

function decorate(root: HTMLDivElement, labels: CopyLabels) {
  const blocks = Array.from(root.querySelectorAll("pre"))
  for (const block of blocks) {
    ensureCodeWrapper(block, labels)
  }
  markCodeLinks(root)
}

function setupCodeCopy(root: HTMLDivElement, getLabels: () => CopyLabels) {
  const timeouts = new Map<HTMLButtonElement, ReturnType<typeof setTimeout>>()

  const updateLabel = (button: HTMLButtonElement) => {
    const labels = getLabels()
    const copied = button.getAttribute("data-copied") === "true"
    setCopyState(button, labels, copied)
  }

  const handleClick = async (event: MouseEvent) => {
    const target = event.target
    if (!(target instanceof Element)) return

    const button = target.closest('[data-slot="markdown-copy-button"]')
    if (!(button instanceof HTMLButtonElement)) return
    const code = button.closest('[data-component="markdown-code"]')?.querySelector("code")
    const content = code?.textContent ?? ""
    if (!content) return
    const clipboard = navigator?.clipboard
    if (!clipboard) return
    await clipboard.writeText(content)
    const labels = getLabels()
    setCopyState(button, labels, true)
    const existing = timeouts.get(button)
    if (existing) clearTimeout(existing)
    const timeout = setTimeout(() => setCopyState(button, labels, false), 2000)
    timeouts.set(button, timeout)
  }

  const buttons = Array.from(root.querySelectorAll('[data-slot="markdown-copy-button"]'))
  for (const button of buttons) {
    if (button instanceof HTMLButtonElement) updateLabel(button)
  }

  root.addEventListener("click", handleClick)

  return () => {
    root.removeEventListener("click", handleClick)
    for (const timeout of timeouts.values()) {
      clearTimeout(timeout)
    }
  }
}

function touch(key: string, value: Entry) {
  cache.delete(key)
  cache.set(key, value)

  if (cache.size <= max) return

  const first = cache.keys().next().value
  if (!first) return
  cache.delete(first)
}

function initialResult(text: string, key: string | undefined, projection: Projection, owner: string): RenderResult {
  if (!text) return { text, blocks: [] }
  const base = key ?? checksum(text)
  if (base) {
    const blocks = projection.blocks.flatMap((block, index) => {
      if (block.mode === "code") return []
      const cacheKey = `${base}:${index}:${block.mode}`
      const cached = cache.get(cacheKey)
      if (cached?.raw !== block.raw) return []
      return [{ key: `${owner}:${cacheKey}`, mode: block.mode, ...cached }]
    })
    if (blocks.length === projection.blocks.length) return { text, blocks }
  }
  return {
    text,
    blocks: [
      {
        key: "initial",
        mode: "full",
        raw: text,
        hash: checksum(text) ?? "",
        html: fallback(text),
      },
    ],
  }
}

export function Markdown(
  props: ComponentProps<"div"> & {
    text: string
    cacheKey?: string
    streaming?: boolean
    class?: string
    classList?: Record<string, boolean>
  },
) {
  const [local, others] = splitProps(props, ["text", "cacheKey", "streaming", "class", "classList"])
  const marked = useMarked()
  const i18n = useI18n()
  const preview = usePreviewHost()
  const [root, setRoot] = createSignal<HTMLDivElement>()
  const owner = createUniqueId()
  const activeCodeKeys = new Set<string>()
  const completedCode = new Map<string, Extract<RenderedBlock, { mode: "code" }>>()
  // kilocode_change start
  const renderedBlocks = new Map<string, RenderedBlock>()
  const painted: RenderedBlock[] = []
  const passes = { streaming: false, copy: "" }
  // kilocode_change end
  const projection = createMemo((previous: Projection | undefined) =>
    project(previous, local.text, local.streaming ?? false),
  )
  const [html] = createResource(
    () => {
      return {
        text: local.text,
        key: local.cacheKey,
        projection: projection(),
        streaming: local.streaming ?? false, // kilocode_change - recover failed worker highlights when unchanged text settles
      }
    },
    async (src) => {
      if (isServer)
        return {
          text: src.text,
          blocks: [
            {
              key: "server",
              mode: "full" as const,
              raw: src.text,
              hash: checksum(src.text) ?? "",
              html: fallback(src.text),
            },
          ],
        } satisfies RenderResult
      if (!src.text) return { text: src.text, blocks: [] } satisfies RenderResult

      const base = src.key ?? checksum(src.text)
      return Promise.all(
        src.projection.blocks.map((block, index) => {
          // kilocode_change start: a settled block of this instance is returned as the same object without a parse
          // or an async step, so a streamed update only costs its changed tail and the DOM pass can skip the rest.
          const own = renderedBlocks.get(markdownBlockKey(owner, src.key, index, block.mode))
          if (own?.raw === block.raw) return own
          return render(block, index)
          // kilocode_change end
        }),
      )
        .then((blocks) => ({ text: src.text, blocks }) satisfies RenderResult)
        .catch(
          () =>
            ({
              text: src.text,
              blocks: [
                {
                  key: base ?? "fallback",
                  mode: "full" as const,
                  raw: src.text,
                  hash: checksum(src.text) ?? "",
                  html: fallback(src.text),
                },
              ],
            }) satisfies RenderResult,
        )

      async function render(block: Block, index: number): Promise<RenderedBlock> {
          const key = base ? `${base}:${index}:${block.mode}` : undefined
          const blockKey = markdownBlockKey(owner, src.key, index, block.mode)

          if (block.mode === "code") {
            // kilocode_change start: mermaid blocks are rendered as diagrams by
            // kickMermaid, not Shiki-highlighted by the worker. Return plain
            // text tokens so updateCodeBlock can emit a <pre data-lang="mermaid">
            // source block for renderMermaid to transform.
            if (block.language === "mermaid") {
              return {
                key: blockKey,
                mode: block.mode,
                raw: block.raw,
                src: block.src, // kilocode_change
                hash: String(block.raw.length),
                complete: !!block.complete,
                language: "mermaid",
                generation: 0,
                stable: [],
                unstable: [[block.src, ""] as MarkdownToken],
              }
            }
            // kilocode_change end
            const cached = completedCode.get(blockKey)
            if (block.complete && cached?.raw === block.raw && (src.streaming || cached.generation > 0)) return cached // kilocode_change - retry failed highlights only when the message settles
            const result = await code(block.src, block.language, blockKey, block.complete)
            const rendered = {
              key: blockKey,
              mode: block.mode,
              raw: block.raw,
              src: block.src, // kilocode_change
              hash: String(block.raw.length),
              complete: !!block.complete,
              ...result,
            }
            if (block.complete) completedCode.set(blockKey, rendered)
            return rendered
          }

          // kilocode_change start: settled blocks of this instance never re-parse. The shared cache holds 200
          // blocks, so a long streamed message evicted its own blocks in order and parsed every one of them again
          // on each update.
          if (key) {
            const cached = cache.get(key)
            if (cached?.raw === block.raw) {
              touch(key, cached)
              const rendered = { key: blockKey, mode: block.mode, ...cached }
              if (block.mode === "full") renderedBlocks.set(blockKey, rendered)
              return rendered
            }
          }

          const hash = checksum(block.raw)
          const content = renderProse(await marked.parse(block.src), block.mode === "live")
          if (key && hash) touch(key, { raw: block.raw, hash, ...content })
          const rendered = { key: blockKey, mode: block.mode, raw: block.raw, hash: hash ?? "", ...content }
          if (block.mode === "full" && hash) renderedBlocks.set(blockKey, rendered)
          return rendered
          // kilocode_change end
      }
    },
    {
      initialValue: initialResult(local.text, local.cacheKey, projection(), owner),
    },
  )

  let copyCleanup: (() => void) | undefined
  // kilocode_change start: generation counter prevents stale deferredHighlight
  // callbacks from overwriting copyCleanup set by a newer render (issue #6221).
  const highlightState = { gen: 0, signal: { aborted: false } }
  // kilocode_change end

  // kilocode_change start: Mermaid diagram rendering
  const mermaidState = { gen: 0, signal: { aborted: false } }
  const openMermaid = (svg: string) =>
    preview?.openPreview({
      kind: "mermaid",
      title: i18n.t("ui.mermaid.zoom"),
      svg,
    }) ?? false
  // kilocode_change end

  createEffect(() => {
    const container = root()
    const result = html.latest ?? html()
    const projected = projection()
    const content = local.text ? pendingBlocks(result, projected, local.cacheKey, owner) : []
    if (!container) return
    if (isServer) return
    if (content.length === 0) {
      container.innerHTML = ""
      painted.length = 0 // kilocode_change
      // kilocode_change start: Mermaid diagram rendering
      mermaidState.signal.aborted = true
      mermaidState.gen++
      // kilocode_change end
      return
    }

    const labels = {
      copy: i18n.t("ui.message.copy"),
      copied: i18n.t("ui.message.copied"),
    }
    const nextCodeKeys = new Set(content.filter((block) => block.mode === "code").map((block) => block.key))
    activeCodeKeys.forEach((key) => {
      if (!nextCodeKeys.has(key)) disposeCode(key)
    })
    activeCodeKeys.clear()
    nextCodeKeys.forEach((key) => activeCodeKeys.add(key))
    // kilocode_change start: a block object that is already painted at its position needs no DOM work. When only
    // the streamed text tail changed, the passes over the whole container below are skipped too: they only
    // matter for new code blocks, a settled stream or new labels.
    const streaming = local.streaming ?? false
    const touched = content.filter((block, index) => {
      const previous = painted[index]
      if (previous === block && container.children[index]) return false
      painted[index] = block
      if (appendProse(container.children[index], previous, block)) return true
      updateBlock(container, index, block, labels, streaming)
      return true
    })
    painted.length = content.length
    const trimmed = container.children.length > content.length
    while (container.children.length > content.length) container.lastElementChild?.remove()
    const quiet =
      !trimmed &&
      copyCleanup !== undefined &&
      passes.streaming === streaming &&
      passes.copy === labels.copy &&
      touched.every((block) => block.mode === "live")
    passes.streaming = streaming
    passes.copy = labels.copy
    if (quiet) return
    // kilocode_change end
    container
      .querySelectorAll<HTMLButtonElement>('[data-slot="markdown-copy-button"]')
      .forEach((button) => setCopyState(button, labels, button.dataset.copied === "true"))
    if (!copyCleanup)
      copyCleanup = setupCodeCopy(container, () => ({
        copy: i18n.t("ui.message.copy"),
        copied: i18n.t("ui.message.copied"),
      }))

    // kilocode_change start: progressive Shiki highlighting for non-streaming
    // "full" blocks and Mermaid diagram rendering. The parser emits plain
    // <pre><code data-lang="..."> blocks; deferredHighlight upgrades them
    // via setTimeout(0) so initial paint is instant. Mermaid blocks are
    // detected and rendered as SVG diagrams when not streaming.
    const mermaid = {
      rendering: i18n.t("ui.mermaid.rendering"),
      renderError: (message: string) => i18n.t("ui.mermaid.renderError", { message }),
      errorDefault: i18n.t("ui.mermaid.errorDefault"),
      errorEmpty: i18n.t("ui.mermaid.errorEmpty"),
      copied: i18n.t("ui.message.copied"),
      copy: i18n.t("ui.message.copy"),
      download: i18n.t("ui.mermaid.download"),
      copySource: i18n.t("ui.mermaid.copySource"),
      copySvg: i18n.t("ui.mermaid.copySvg"),
      copyPng: i18n.t("ui.mermaid.copyPng"),
      downloadSvg: i18n.t("ui.mermaid.downloadSvg"),
      downloadPng: i18n.t("ui.mermaid.downloadPng"),
      zoom: i18n.t("ui.mermaid.zoom"),
      zoomIn: i18n.t("ui.mermaid.zoomIn"),
      zoomOut: i18n.t("ui.mermaid.zoomOut"),
      zoomReset: i18n.t("ui.mermaid.zoomReset"),
      close: i18n.t("ui.common.close"),
    }
    kickHighlight(container, labels)
    kickMermaid(container, local.streaming ?? false, mermaid)
    // kilocode_change end
  })

  // kilocode_change start: progressive Shiki highlighting (issue #6221, PR #7102).
  // Parser emits plain <pre><code data-lang="..."> blocks; we upgrade them to
  // Shiki-highlighted <pre class="shiki"> here via setTimeout(0) so initial
  // paint is instant and session switches with many code blocks don't freeze.
  // The generation counter + abort signal cancel a previous in-flight pass
  // when streaming tokens (or session switches) spawn a new render.
  function kickHighlight(container: HTMLDivElement, labels: { copy: string; copied: string }) {
    highlightState.signal.aborted = true
    const gen = ++highlightState.gen
    const signal = { aborted: false }
    highlightState.signal = signal
    void deferredHighlight(
      container,
      () => {
        if (gen !== highlightState.gen) return
        if (copyCleanup) copyCleanup()
        copyCleanup = setupCodeCopy(container, () => labels)
      },
      signal,
    )
  }
  // kilocode_change end

  // kilocode_change start: Mermaid diagram rendering
  function kickMermaid(container: HTMLDivElement, streaming: boolean, labels: MermaidLabels) {
    mermaidState.signal.aborted = true
    mermaidState.gen++
    if (!hasMermaid(container)) return
    if (streaming) return

    const gen = mermaidState.gen
    const signal = { aborted: false }
    mermaidState.signal = signal
    void renderMermaid(container, signal, labels, openMermaid).catch((err) => {
      if (gen !== mermaidState.gen || signal.aborted) return
      console.warn("Mermaid render failed", err)
    })
  }
  // kilocode_change end

  onCleanup(() => {
    // kilocode_change: cancel any in-flight deferredHighlight pass so its
    // completion callback doesn't touch the unmounted DOM.
    highlightState.signal.aborted = true
    highlightState.gen++
    // kilocode_change start: Mermaid diagram rendering
    mermaidState.signal.aborted = true
    mermaidState.gen++
    // kilocode_change end
    if (copyCleanup) copyCleanup()
    activeCodeKeys.forEach(disposeCode)
    completedCode.clear()
    renderedBlocks.clear() // kilocode_change
  })

  return (
    <div
      data-component="markdown"
      dir={"auto" /* kilocode_change */}
      classList={{
        ...local.classList,
        [local.class ?? ""]: !!local.class,
      }}
      ref={setRoot}
      {...others}
    />
  )
}

function pendingBlocks(
  result: RenderResult | undefined,
  projection: Projection | undefined,
  cacheKey: string | undefined,
  owner: string,
) {
  if (!result) return []
  if (!projection || result.text === projection.text) return result.blocks
  const initial = result.blocks.length === 1 && result.blocks[0]?.key === "initial"
  return projection.blocks.map((block, index) => {
    const current = initial ? undefined : result.blocks[index]
    if (current && canReusePendingBlock(current, block)) return current
    const key = markdownBlockKey(owner, cacheKey, index, block.mode)
    if (block.mode !== "code")
      return { key, mode: block.mode, raw: block.raw, hash: String(block.raw.length), html: fallback(block.src) }
    return {
      key,
      mode: block.mode,
      raw: block.raw,
      src: block.src, // kilocode_change
      hash: String(block.raw.length),
      language: block.language ?? "text",
      complete: !!block.complete,
      stable: [],
      generation: 0,
      unstable: [[block.src, ""] as MarkdownToken],
    }
  })
}

function disposeCode(key: string) {
  disposeStreamingCode(key)
}

// Keep the text node and any selection inside it as the streaming paragraph grows.
function appendProse(current: Element | undefined, previous: RenderedBlock | undefined, block: RenderedBlock) {
  if (!previous || !("paragraph" in previous) || !("paragraph" in block)) return false
  if (!(current instanceof HTMLDivElement) || current.dataset.markdownKey !== block.key) return false
  const text = current.firstChild?.firstChild
  if (!(text instanceof Text) || text.data !== previous.paragraph || !block.paragraph.startsWith(text.data)) return false
  text.appendData(block.paragraph.slice(text.length))
  current.dataset.markdownHash = block.hash
  return true
}

function updateBlock(
  container: HTMLDivElement,
  index: number,
  block: RenderedBlock,
  labels: CopyLabels,
  streaming: boolean, // kilocode_change
) {
  const current = container.children[index]
  if (block.mode === "code") {
    updateCodeBlock(container, current, block, labels)
    return
  }
  if (
    current instanceof HTMLDivElement &&
    current.dataset.markdownKey === block.key &&
    current.dataset.markdownHash === block.hash
  )
    return

  const next = document.createElement("div")
  next.dataset.markdownBlock = ""
  next.dataset.markdownKey = block.key
  next.dataset.markdownHash = block.hash
  next.style.display = "contents"
  if ("paragraph" in block) {
    const p = document.createElement("p")
    p.textContent = block.paragraph
    next.append(p, "\n")
  } else {
    next.innerHTML = block.html
    decorate(next, labels)
  }

  if (!(current instanceof HTMLDivElement)) {
    container.appendChild(next)
    return
  }

  morphdom(current, next, {
    onBeforeElUpdated: (fromEl, toEl) => {
      if (
        fromEl instanceof HTMLButtonElement &&
        toEl instanceof HTMLButtonElement &&
        fromEl.getAttribute("data-slot") === "markdown-copy-button" &&
        toEl.getAttribute("data-slot") === "markdown-copy-button"
      ) {
        // kilocode_change start: preserve "copied" visual state across re-renders
        if (fromEl.getAttribute("data-copied") === "true") setCopyState(toEl, labels, true)
        // kilocode_change end
        return false
      }
      if (fromEl.isEqualNode(toEl)) return false
      // kilocode_change start: preserve rendered Mermaid diagrams across
      // morphdom refreshes so they do not flicker back to source code.
      if (preserveMermaid(fromEl, toEl)) return false
      // kilocode_change end
      // kilocode_change start: preserve Shiki-highlighted blocks — don't let
      // morphdom revert them to plain <pre><code> during streaming re-renders.
      // Compare data-source-hash (stored by deferredHighlight on the highlighted
      // <pre>) against a hash of the incoming code text to detect mid-stream
      // content changes: if the code changed, let morphdom update so the block
      // can be re-queued for highlighting.
      if (
        fromEl instanceof HTMLElement &&
        fromEl.tagName === "PRE" &&
        fromEl.classList.contains("shiki") &&
        toEl instanceof HTMLElement &&
        toEl.tagName === "PRE" &&
        !toEl.classList.contains("shiki")
      ) {
        const fromHash = fromEl.getAttribute("data-source-hash")
        const toCode = toEl.querySelector("code")?.textContent ?? ""
        if (fromHash === fnv1a(toCode)) return false
        if (preserveStreamingHighlight(fromEl, toEl, streaming)) return false
      }
      // kilocode_change end
      return true
    },
  })
}

function updateCodeBlock(
  container: HTMLDivElement,
  current: Element | undefined,
  block: Extract<RenderedBlock, { mode: "code" }>,
  labels: CopyLabels,
) {
  const existing = current instanceof HTMLDivElement && current.dataset.markdownKey === block.key ? current : undefined
  const next = existing ?? document.createElement("div")
  next.dataset.markdownBlock = ""
  next.dataset.markdownKey = block.key
  next.dataset.markdownHash = block.hash
  next.dataset.markdownComplete = block.complete ? "true" : "false"
  next.style.display = "contents"

  // kilocode_change start: mermaid blocks render as a source <pre> for
  // kickMermaid to transform into SVG diagrams, not as Shiki-highlighted code.
  if (block.language === "mermaid") {
    cleanupMermaidActions(next) // kilocode_change - dispose an open viewer before rebuilding the block
    next.replaceChildren()
    const wrapper = document.createElement("div")
    wrapper.setAttribute("data-component", "markdown-code")
    const pre = document.createElement("pre")
    pre.setAttribute("dir", "auto")
    const codeElement = document.createElement("code")
    codeElement.setAttribute("data-lang", "mermaid")
    codeElement.textContent = block.src // kilocode_change - Mermaid rejects fenced Markdown as diagram source
    pre.appendChild(codeElement)
    wrapper.appendChild(pre)
    wrapper.appendChild(createCopyButton(labels))
    next.appendChild(wrapper)
    if (current && current !== next) current.replaceWith(next)
    else if (!current) container.appendChild(next)
    return
  }
  // kilocode_change end

  const code = existing?.querySelector("code")
  if (code instanceof HTMLElement) {
    code.className = `language-${block.language}`
    const previous = renderedCodeTokens.get(next)
    const reset = shouldResetCodeTokens(previous, {
      code,
      language: block.language,
      generation: block.generation,
      stableCount: block.stable.length,
      raw: block.raw,
    })
    const stableCount = reset ? 0 : previous!.stableCount
    const tail = [...block.stable.slice(stableCount), ...block.unstable]
    const prior = reset ? [] : previous!.unstable
    const prefix = prior.findIndex((token, index) => !sameToken(token, tail[index]))
    const keep = stableCount + (prefix < 0 ? Math.min(prior.length, tail.length) : prefix)
    // kilocode_change start: a reset re-tokenizes the whole block; patch the
    // spans in place instead of recreating them so a selection survives.
    if (reset && previous) patchCodeTokens(code, tail, createTokenSpan)
    else {
      while (code.children.length > keep) code.lastElementChild?.remove()
      tail
        .slice(keep - stableCount)
        .map(createTokenSpan)
        .forEach((span) => code.appendChild(span))
    }
    // kilocode_change end
    renderedCodeTokens.set(next, {
      code,
      language: block.language,
      generation: block.generation,
      stableCount: block.stable.length,
      unstable: block.unstable,
      raw: block.raw,
    })
    return
  }

  const wrapper = document.createElement("div")
  wrapper.setAttribute("data-component", "markdown-code")
  const pre = document.createElement("pre")
  pre.className = "shiki Kilo"
  pre.setAttribute("dir", "auto") // kilocode_change
  const codeElement = document.createElement("code")
  codeElement.className = `language-${block.language}`
  ;[...block.stable, ...block.unstable].map(createTokenSpan).forEach((span) => codeElement.appendChild(span))
  pre.appendChild(codeElement)
  wrapper.appendChild(pre)
  wrapper.appendChild(createCopyButton(labels))
  next.appendChild(wrapper)
  renderedCodeTokens.set(next, {
    code: codeElement,
    language: block.language,
    generation: block.generation,
    stableCount: block.stable.length,
    unstable: block.unstable,
    raw: block.raw,
  })
  if (current) current.replaceWith(next)
  else container.appendChild(next)
}

function sameToken(left: MarkdownToken, right: MarkdownToken | undefined) {
  return !!right && left[0] === right[0] && left[1] === right[1]
}

function createTokenSpan(token: MarkdownToken) {
  const span = document.createElement("span")
  span.setAttribute("style", token[1])
  span.textContent = token[0]
  return span
}
