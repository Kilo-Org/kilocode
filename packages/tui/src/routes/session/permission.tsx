import { createStore } from "solid-js/store"
import { dirname } from "node:path"
import { createEffect, createMemo, For, Match, Show, Switch } from "solid-js" // kilocode_change
import { Portal, useRenderer, useTerminalDimensions, type JSX } from "@opentui/solid"
import type { TextareaRenderable } from "@opentui/core"
import { useTheme, selectedForeground } from "../../context/theme"
import type { PermissionRequest } from "@kilocode/sdk/v2"
import { useSDK } from "../../context/sdk"
import { SplitBorder } from "../../ui/border"
import { useSync } from "../../context/sync"
import { useProject } from "../../context/project"
import { filetype } from "../../util/filetype"
import { Locale } from "../../util/locale"
import { webSearchProviderLabel } from "../../util/tool-display"
import { getScrollAcceleration } from "../../util/scroll"
import { useTuiConfig } from "../../config"
// kilocode_change start
import { ConfigProtection } from "@/kilocode/permission/config-paths"
import { approvalNotice, permissionApproval } from "../../kilocode/policy" // kilocode_change
import { splitDiffHunks } from "@/kilocode/tui/diff"
import { normalizeUrls } from "@/kilocode/util/url"
import { MemoryPermissionRegistry } from "@/kilocode/cli/cmd/tui/routes/session/memory-permission"
import { skillShellPrompt } from "@/kilocode/skills/display"
// kilocode_change end
import { KILO_BASE_MODE, useBindings, useCommandShortcut } from "../../keymap"
import { usePathFormatter } from "../../context/path-format"

type PermissionStage = "permission" | "always" | "reject"

// kilocode_change start - approval choice presets
const onceOptions = { once: "Allow once", reject: "Reject" }
const sensitiveOptions = { once: "Allow", reject: "Reject" }
const localOptions = { once: "Allow once", always: "Allow always", reject: "Reject" }
// kilocode_change end

function EditBody(props: { request: PermissionRequest }) {
  const themeState = useTheme()
  const theme = themeState.theme
  const syntax = themeState.syntax
  const config = useTuiConfig()
  const dimensions = useTerminalDimensions()

  const filepath = createMemo(() => {
    const value = props.request.metadata?.filepath
    return typeof value === "string" ? value : ""
  })
  const diff = createMemo(() => {
    const value = props.request.metadata?.diff
    return typeof value === "string" ? value : ""
  })

  const view = createMemo(() => {
    const diffStyle = config.diff_style
    if (diffStyle === "stacked") return "unified"
    return dimensions().width > 120 ? "split" : "unified"
  })

  const ft = createMemo(() => filetype(filepath()))
  const scrollAcceleration = createMemo(() => getScrollAcceleration(config))
  const hunks = createMemo(() => splitDiffHunks(diff())) // kilocode_change
  // kilocode_change start - a nonempty header-only patch has no hunks; show a fallback instead of a blank viewer
  const changed = createMemo(() => /^@@/m.test(diff()))
  // kilocode_change end

  return (
    <box flexDirection="column" gap={1}>
      <Show when={diff()}>
        <scrollbox
          height="100%"
          scrollAcceleration={scrollAcceleration()}
          verticalScrollbarOptions={{
            trackOptions: {
              backgroundColor: theme.background,
              foregroundColor: theme.borderActive,
            },
          }}
        >
          {/* kilocode_change start */}
          <box flexDirection="column">
            <Show when={changed()} fallback={<text fg={theme.textMuted}>No changes to review</text>}>
              <For each={hunks()}>
                {(hunk, i) => (
                  <>
                    <Show when={i() > 0}>
                      <text fg={theme.textMuted}>...</text>
                    </Show>
                    <diff
                      diff={hunk}
                      view={view()}
                      filetype={ft()}
                      syntaxStyle={syntax()}
                      showLineNumbers={true}
                      width="100%"
                      wrapMode="word"
                      fg={theme.text}
                      addedBg={theme.diffAddedBg}
                      removedBg={theme.diffRemovedBg}
                      contextBg={theme.diffContextBg}
                      addedSignColor={theme.diffHighlightAdded}
                      removedSignColor={theme.diffHighlightRemoved}
                      lineNumberFg={theme.diffLineNumber}
                      lineNumberBg={theme.diffContextBg}
                      addedLineNumberBg={theme.diffAddedLineNumberBg}
                      removedLineNumberBg={theme.diffRemovedLineNumberBg}
                    />
                  </>
                )}
              </For>
            </Show>
          </box>
          {/* kilocode_change end */}
        </scrollbox>
      </Show>
      <Show when={!diff()}>
        <box paddingLeft={1}>
          <text fg={theme.textMuted}>No diff provided</text>
        </box>
      </Show>
    </box>
  )
}

function TextBody(props: { title: string; description?: string; icon?: string }) {
  const { theme } = useTheme()
  return (
    <>
      <box flexDirection="row" gap={1} paddingLeft={1}>
        <Show when={props.icon}>
          <text fg={theme.textMuted} flexShrink={0}>
            {props.icon}
          </text>
        </Show>
        <text fg={theme.textMuted}>{props.title}</text>
      </box>
      <Show when={props.description}>
        <box paddingLeft={1}>
          <text fg={theme.text}>{props.description}</text>
        </box>
      </Show>
    </>
  )
}

export function PermissionPrompt(props: { request: PermissionRequest; directory?: string }) {
  const sdk = useSDK()
  const project = useProject()
  const sync = useSync()
  const [store, setStore] = createStore({
    stage: "permission" as PermissionStage,
    selected: "once", // kilocode_change
  })
  const pathFormatter = usePathFormatter()
  // kilocode_change start - interrupt rejects directly, returning to the normal prompt's exit confirmation
  const interrupt = () => {
    void sdk.client.permission.reply({
      reply: "reject",
      requestID: props.request.id,
      directory: props.directory,
      workspace: project.workspace.current(),
      interactive: true,
    })
  }
  // kilocode_change end

  const input = createMemo(() => {
    const tool = props.request.tool
    if (!tool) return {}
    const parts = sync.data.part[tool.messageID] ?? []
    for (const part of parts) {
      if (part.type === "tool" && part.callID === tool.callID && part.state.status !== "pending") {
        return part.state.input ?? {}
      }
    }
    return {}
  })

  const { theme } = useTheme()

  // kilocode_change start - approval choices follow Core provenance/capabilities
  const approvalOptions = createMemo<Record<string, string>>(() => {
    if (
      !permissionApproval(props.request).capabilities.always ||
      props.request.metadata?.[ConfigProtection.DISABLE_ALWAYS_KEY]
    )
      return onceOptions
    if (props.request.metadata?.["skillShell"] || props.request.metadata?.["sandboxEscalation"]) return sensitiveOptions
    return localOptions
  })
  createEffect(() => {
    if (store.stage === "always" && !("always" in approvalOptions())) setStore("stage", "permission")
  })
  // kilocode_change end

  return (
    <Switch>
      <Match when={store.stage === "always"}>
        <Prompt
          title="Always allow"
          body={
            <Switch>
              <Match when={props.request.always.length === 1 && props.request.always[0] === "*"}>
                {/* kilocode_change */}
                <TextBody title={"This will allow " + props.request.permission + " permanently."} />
              </Match>
              <Match when={true}>
                <box paddingLeft={1} gap={1}>
                  {/* kilocode_change */}
                  <text fg={theme.textMuted}>This will allow the following patterns permanently</text>
                  <box>
                    <For each={props.request.always}>
                      {(pattern) => (
                        <text fg={theme.text}>
                          {"- "}
                          {pattern}
                        </text>
                      )}
                    </For>
                  </box>
                </box>
              </Match>
            </Switch>
          }
          options={{ confirm: "Confirm", cancel: "Cancel" }}
          escapeKey="cancel"
          onSelect={(option) => {
            setStore("stage", "permission")
            if (option === "cancel") return
            void sdk.client.permission.reply({
              reply: "always",
              requestID: props.request.id,
              directory: props.directory,
              workspace: project.workspace.current(),
              interactive: true, // kilocode_change - human answered this prompt
            })
          }}
        />
      </Match>
      <Match when={store.stage === "reject"}>
        <RejectPrompt
          onInterrupt={interrupt} // kilocode_change
          onConfirm={(message) => {
            void sdk.client.permission.reply({
              reply: "reject",
              requestID: props.request.id,
              directory: props.directory,
              message: message || undefined,
              workspace: project.workspace.current(),
              interactive: true, // kilocode_change - human answered this prompt
            })
          }}
          onCancel={() => {
            setStore("stage", "permission")
          }}
        />
      </Match>
      <Match when={store.stage === "permission"}>
        {(() => {
          const info = () => {
            const permission = props.request.permission
            const data = input()

            if (permission === "edit") {
              const raw = props.request.metadata?.filepath
              const filepath = typeof raw === "string" ? raw : ""
              return {
                icon: "→",
                title: `Edit ${pathFormatter.format(filepath)}`,
                body: <EditBody request={props.request} />,
              }
            }

            if (permission === "read") {
              const raw = data.filePath
              const filePath = typeof raw === "string" ? raw : ""
              return {
                icon: "→",
                title: `Read ${pathFormatter.format(filePath)}`,
                body: (
                  <Show when={filePath}>
                    <box paddingLeft={1}>
                      <text fg={theme.textMuted}>{"Path: " + pathFormatter.format(filePath)}</text>
                    </box>
                  </Show>
                ),
              }
            }

            if (permission === "glob") {
              const pattern = typeof data.pattern === "string" ? data.pattern : ""
              return {
                icon: "✱",
                title: `Glob "${pattern}"`,
                body: (
                  <Show when={pattern}>
                    <box paddingLeft={1}>
                      <text fg={theme.textMuted}>{"Pattern: " + pattern}</text>
                    </box>
                  </Show>
                ),
              }
            }

            if (permission === "grep") {
              const pattern = typeof data.pattern === "string" ? data.pattern : ""
              return {
                icon: "✱",
                title: `Grep "${pattern}"`,
                body: (
                  <Show when={pattern}>
                    <box paddingLeft={1}>
                      <text fg={theme.textMuted}>{"Pattern: " + pattern}</text>
                    </box>
                  </Show>
                ),
              }
            }

            if (permission === "list") {
              const raw = data.path
              const dir = typeof raw === "string" ? raw : ""
              return {
                icon: "→",
                title: `List ${pathFormatter.format(dir)}`,
                body: (
                  <Show when={dir}>
                    <box paddingLeft={1}>
                      <text fg={theme.textMuted}>{"Path: " + pathFormatter.format(dir)}</text>
                    </box>
                  </Show>
                ),
              }
            }

            if (permission === "bash") {
              // kilocode_change start - skill shell batches show the verbatim, escaped commands + skill title
              const skillShell = skillShellPrompt(props.request.metadata)
              if (skillShell) {
                return {
                  icon: "#",
                  title: skillShell.title,
                  body: (
                    <box paddingLeft={1}>
                      <For each={skillShell.commands}>{(cmd) => <text fg={theme.text}>{"$ " + cmd}</text>}</For>
                    </box>
                  ),
                }
              }
              // kilocode_change end
              // kilocode_change start
              const meta = props.request.metadata ?? {}
              const desc =
                typeof data.description === "string" && data.description
                  ? data.description
                  : typeof meta.description === "string" && meta.description
                    ? meta.description
                    : undefined
              const bg = meta.backgroundProcess === true
              const title = bg ? `Start background process${desc ? `: ${desc}` : ""}` : (desc ?? "Shell command")
              const command = normalizeUrls(
                typeof data.command === "string" ? data.command : typeof meta.command === "string" ? meta.command : "",
              )
              // kilocode_change end
              return {
                icon: "#",
                title,
                body: (
                  <Show when={command}>
                    <box paddingLeft={1}>
                      <text fg={theme.text}>{"$ " + command}</text>
                    </box>
                  </Show>
                ),
              }
            }

            // kilocode_change start - show sandbox escalation details and keep approval one-shot
            if (permission === "sandbox_escalation") {
              const meta = props.request.metadata ?? {}
              const command = normalizeUrls(
                typeof data.command === "string" ? data.command : typeof meta.command === "string" ? meta.command : "",
              )
              return {
                icon: "!",
                title: "Run outside the sandbox",
                body: (
                  <box paddingLeft={1} flexDirection="column">
                    <Show when={command}>
                      <text fg={theme.text}>{"$ " + command}</text>
                    </Show>
                    <text fg={theme.textMuted}>
                      This runs the whole command with filesystem and network restrictions removed, for this command
                      only.
                    </text>
                    <text fg={theme.textMuted}>
                      Git must write to .git, which is read-only in the sandbox and outside the worktree in a linked
                      worktree.
                    </text>
                    <text fg={theme.textMuted}>
                      Bash allow rules and auto-approve never approve this prompt automatically.
                    </text>
                  </box>
                ),
              }
            }
            // kilocode_change end

            if (permission === "task") {
              const type = typeof data.subagent_type === "string" ? data.subagent_type : "Unknown"
              const desc = typeof data.description === "string" ? data.description : ""
              return {
                icon: "#",
                title: `${Locale.titlecase(type)} Task`,
                body: (
                  <Show when={desc}>
                    <box paddingLeft={1}>
                      <text fg={theme.text}>{"◉ " + desc}</text>
                    </box>
                  </Show>
                ),
              }
            }

            if (permission === "webfetch") {
              const url = normalizeUrls(typeof data.url === "string" ? data.url : "") // kilocode_change
              return {
                icon: "%",
                title: `WebFetch ${url}`,
                body: (
                  <Show when={url}>
                    <box paddingLeft={1}>
                      <text fg={theme.textMuted}>{"URL: " + url}</text>
                    </box>
                  </Show>
                ),
              }
            }

            if (permission === "websearch") {
              const query = typeof data.query === "string" ? data.query : ""
              return {
                icon: "◈",
                title: `${webSearchProviderLabel(data.provider)} "${query}"`,
                body: (
                  <Show when={query}>
                    <box paddingLeft={1}>
                      <text fg={theme.textMuted}>{"Query: " + query}</text>
                    </box>
                  </Show>
                ),
              }
            }

            if (permission === "external_directory") {
              const meta = props.request.metadata ?? {}
              const parent = typeof meta["parentDir"] === "string" ? meta["parentDir"] : undefined
              const filepath = typeof meta["filepath"] === "string" ? meta["filepath"] : undefined
              const pattern = props.request.patterns?.[0]
              const derived =
                typeof pattern === "string" ? (pattern.includes("*") ? dirname(pattern) : pattern) : undefined

              const raw = parent ?? filepath ?? derived
              const dir = pathFormatter.format(raw)
              const patterns = (props.request.patterns ?? []).filter((p): p is string => typeof p === "string")

              return {
                icon: "←",
                title: `Access external directory ${dir}`,
                body: (
                  <Show when={patterns.length > 0}>
                    <box paddingLeft={1} gap={1}>
                      <text fg={theme.textMuted}>Patterns</text>
                      <box>
                        <For each={patterns}>{(p) => <text fg={theme.text}>{"- " + p}</text>}</For>
                      </box>
                    </box>
                  </Show>
                ),
              }
            }

            if (permission === "doom_loop") {
              return {
                icon: "⟳",
                title: "Continue after repeated failures",
                body: (
                  <box paddingLeft={1}>
                    <text fg={theme.textMuted}>This keeps the session running despite repeated failures.</text>
                  </box>
                ),
              }
            }

            const custom = MemoryPermissionRegistry.render(permission, props.request) // kilocode_change
            if (custom) return custom // kilocode_change

            return {
              icon: "⚙",
              title: `Call tool ${permission}`,
              body: (
                <box paddingLeft={1}>
                  <text fg={theme.textMuted}>{"Tool: " + permission}</text>
                </box>
              ),
            }
          }

          const current = info()

          const header = () => (
            <box flexDirection="column" gap={0}>
              <box flexDirection="row" gap={1} flexShrink={0}>
                <text fg={theme.warning}>{"△"}</text>
                <text fg={theme.text}>Permission required</text>
              </box>
              <box flexDirection="row" gap={1} paddingLeft={2} flexShrink={0}>
                <text fg={theme.textMuted} flexShrink={0}>
                  {current.icon}
                </text>
                <text fg={theme.text}>{current.title}</text>
              </box>
              {/* kilocode_change start - explain protected Kilo configuration access */}
              <Show when={props.request.metadata?.[ConfigProtection.CONFIG_PROTECTED_KEY]}>
                <box paddingLeft={4} flexShrink={0}>
                  <text fg={theme.textMuted}>
                    {props.request.permission === "edit"
                      ? "Config file edits always require approval"
                      : "Kilo configuration access always requires approval"}
                  </text>
                </box>
              </Show>
              {/* kilocode_change end */}
              {/* kilocode_change start - organization approval attribution from Core provenance */}
              <Show when={approvalNotice(props.request)}>
                {(notice) => (
                  <box paddingLeft={4} flexShrink={0}>
                    <text fg={theme.textMuted}>{notice()}</text>
                  </box>
                )}
              </Show>
              {/* kilocode_change end */}
            </box>
          )

          // kilocode_change start - protected and persistent-rule-denied requests are never persisted
          const body = (
            <Prompt
              title="Permission required"
              header={header()}
              body={current.body}
              /* kilocode_change */ options={approvalOptions()}
              /* kilocode_change */ selected={store.selected}
              /* kilocode_change */ onSelectionChange={(option) => setStore("selected", option)}
              escapeKey="reject"
              onInterrupt={interrupt} // kilocode_change
              fullscreen
              onSelect={(option) => {
                if (option === "always") {
                  setStore("stage", "always")
                  return
                }
                if (option === "reject") {
                  // kilocode_change start - every reject collects optional feedback, matching the direct-mode footer
                  setStore("stage", "reject")
                  // kilocode_change end
                  return
                }
                void sdk.client.permission.reply({
                  reply: "once",
                  requestID: props.request.id,
                  directory: props.directory,
                  workspace: project.workspace.current(),
                  interactive: true, // kilocode_change - human answered this prompt
                })
              }}
            />
          )
          // kilocode_change end

          return body
        })()}
      </Match>
    </Switch>
  )
}

// kilocode_change start - separate interruption from cancelling feedback
function RejectPrompt(props: { onConfirm: (message: string) => void; onCancel: () => void; onInterrupt: () => void }) {
  // kilocode_change end
  let input: TextareaRenderable
  const { theme } = useTheme()
  const tuiConfig = useTuiConfig()
  const dimensions = useTerminalDimensions()
  const narrow = createMemo(() => dimensions().width < 80)
  useBindings(() => ({
    mode: KILO_BASE_MODE,
    commands: [
      {
        name: "app.exit",
        // kilocode_change start - interrupt without entering or cancelling the feedback stage
        title: "Reject permission",
        category: "Permission",
        run: props.onInterrupt,
        // kilocode_change end
      },
    ],
    bindings: [
      { key: "escape", desc: "Cancel permission rejection", group: "Permission", cmd: () => props.onCancel() },
      ...tuiConfig.keybinds.get("app.exit"),
      {
        key: "return",
        desc: "Confirm permission rejection",
        group: "Permission",
        cmd: () => props.onConfirm(input.plainText),
      },
    ],
  }))

  return (
    <box
      backgroundColor={theme.backgroundPanel}
      border={["left"]}
      borderColor={theme.error}
      customBorderChars={SplitBorder.customBorderChars}
    >
      <box gap={1} paddingLeft={1} paddingRight={3} paddingTop={1} paddingBottom={1}>
        <box flexDirection="row" gap={1} paddingLeft={1}>
          <text fg={theme.error}>{"△"}</text>
          <text fg={theme.text}>Reject permission</text>
        </box>
        <box paddingLeft={1}>
          <text fg={theme.textMuted}>Tell Kilo what to do differently</text>
        </box>
      </box>
      <box
        flexDirection={narrow() ? "column" : "row"}
        flexShrink={0}
        paddingTop={1}
        paddingLeft={2}
        paddingRight={3}
        paddingBottom={1}
        backgroundColor={theme.backgroundElement}
        justifyContent={narrow() ? "flex-start" : "space-between"}
        alignItems={narrow() ? "flex-start" : "center"}
        gap={1}
      >
        <textarea
          ref={(val: TextareaRenderable) => {
            input = val
            val.traits = { status: "REJECT" }
          }}
          focused
          textColor={theme.text}
          focusedTextColor={theme.text}
          cursorColor={theme.primary}
          cursorStyle={tuiConfig.cursor}
        />
        <box flexDirection="row" gap={2} flexShrink={0}>
          <text fg={theme.text}>
            enter <span style={{ fg: theme.textMuted }}>confirm</span>
          </text>
          <text fg={theme.text}>
            esc <span style={{ fg: theme.textMuted }}>cancel</span>
          </text>
        </box>
      </box>
    </box>
  )
}

function Prompt<const T extends Record<string, string>>(props: {
  title: string
  header?: JSX.Element
  body: JSX.Element
  options: T
  escapeKey?: keyof T
  onInterrupt?: () => void // kilocode_change
  fullscreen?: boolean
  selected?: keyof T // kilocode_change
  onSelectionChange?: (option: keyof T) => void // kilocode_change
  onSelect: (option: keyof T) => void
}) {
  const { theme } = useTheme()
  const tuiConfig = useTuiConfig()
  const dimensions = useTerminalDimensions()
  const keys = createMemo(() => Object.keys(props.options) as (keyof T)[]) // kilocode_change
  const [store, setStore] = createStore({
    selected: keys()[0],
    expanded: false,
  })
  // kilocode_change start - preserve the selected option while it remains available after an approval update
  const selected = () => {
    const list = keys()
    const value = props.selected ?? store.selected
    return list.includes(value) ? value : list[0]
  }
  const choose = (option: keyof T) => {
    if (props.onSelectionChange) props.onSelectionChange(option)
    else setStore("selected", option)
  }
  createEffect(() => {
    const list = keys()
    const value = props.selected ?? store.selected
    if (!list.includes(value)) choose(list[0])
  })
  // kilocode_change end
  const narrow = createMemo(() => dimensions().width < 80)
  const fullscreenHint = useCommandShortcut("permission.prompt.fullscreen")

  useBindings(() => ({
    mode: KILO_BASE_MODE,
    commands: [
      {
        name: "app.exit",
        // kilocode_change start - preserve direct rejection rather than exiting the app
        title: "Reject permission",
        category: "Permission",
        run() {
          if (props.onInterrupt) return props.onInterrupt()
          if (props.escapeKey) props.onSelect(props.escapeKey)
        },
        // kilocode_change end
      },
      {
        name: "permission.prompt.fullscreen",
        title: "Toggle permission fullscreen",
        category: "Permission",
        run() {
          if (!props.fullscreen) return
          setStore("expanded", (v) => !v)
        },
      },
    ],
    bindings: [
      {
        key: "left",
        desc: "Previous permission option",
        group: "Permission",
        cmd: () => {
          const list = keys()
          const idx = list.indexOf(selected())
          const next = list[(idx - 1 + list.length) % list.length]
          choose(next)
        },
      },
      {
        key: "h",
        desc: "Previous permission option",
        group: "Permission",
        cmd: () => {
          const list = keys()
          const idx = list.indexOf(selected())
          const next = list[(idx - 1 + list.length) % list.length]
          choose(next)
        },
      },
      {
        key: "right",
        desc: "Next permission option",
        group: "Permission",
        cmd: () => {
          const list = keys()
          const idx = list.indexOf(selected())
          const next = list[(idx + 1) % list.length]
          choose(next)
        },
      },
      {
        key: "l",
        desc: "Next permission option",
        group: "Permission",
        cmd: () => {
          const list = keys()
          const idx = list.indexOf(selected())
          const next = list[(idx + 1) % list.length]
          choose(next)
        },
      },
      {
        key: "return",
        desc: "Select permission option",
        group: "Permission",
        cmd: () => props.onSelect(selected()),
      },
      ...(props.escapeKey
        ? [
            {
              key: "escape",
              desc: "Reject permission",
              group: "Permission",
              cmd: () => props.onSelect(props.escapeKey!),
            },
          ]
        : []),
      ...(props.escapeKey ? tuiConfig.keybinds.get("app.exit") : []),
      ...(props.fullscreen ? tuiConfig.keybinds.get("permission.prompt.fullscreen") : []),
    ],
  }))

  const hint = createMemo(() => (store.expanded ? "minimize" : "fullscreen"))
  useRenderer()

  const content = () => (
    <box
      backgroundColor={theme.backgroundPanel}
      border={["left"]}
      borderColor={theme.warning}
      customBorderChars={SplitBorder.customBorderChars}
      {...(store.expanded
        ? { top: dimensions().height * -1 + 1, bottom: 1, left: 2, right: 2, position: "absolute" }
        : {
            top: 0,
            maxHeight: 15,
            bottom: 0,
            left: 0,
            right: 0,
            position: "relative",
          })}
    >
      <box gap={1} paddingLeft={1} paddingRight={3} paddingTop={1} paddingBottom={1} flexGrow={1}>
        <Show
          when={props.header}
          fallback={
            <box flexDirection="row" gap={1} paddingLeft={1} flexShrink={0}>
              <text fg={theme.warning}>{"△"}</text>
              <text fg={theme.text}>{props.title}</text>
            </box>
          }
        >
          <box paddingLeft={1} flexShrink={0}>
            {props.header}
          </box>
        </Show>
        {props.body}
      </box>
      <box
        flexDirection={narrow() ? "column" : "row"}
        flexShrink={0}
        gap={1}
        paddingTop={1}
        paddingLeft={2}
        paddingRight={3}
        paddingBottom={1}
        backgroundColor={theme.backgroundElement}
        justifyContent={narrow() ? "flex-start" : "space-between"}
        alignItems={narrow() ? "flex-start" : "center"}
      >
        <box flexDirection="row" gap={1} flexShrink={0}>
          <For each={keys()}>
            {(option) => (
              <box
                paddingLeft={1}
                paddingRight={1}
                backgroundColor={option === selected() ? theme.warning : theme.backgroundMenu}
                onMouseOver={() => choose(option)}
                onMouseUp={() => {
                  choose(option)
                  props.onSelect(option)
                }}
              >
                <text fg={option === selected() ? selectedForeground(theme, theme.warning) : theme.textMuted}>
                  {props.options[option]}
                </text>
              </box>
            )}
          </For>
        </box>
        <box flexDirection="row" gap={2} flexShrink={0}>
          <Show when={props.fullscreen}>
            <text fg={theme.text}>
              {fullscreenHint()} <span style={{ fg: theme.textMuted }}>{hint()}</span>
            </text>
          </Show>
          <text fg={theme.text}>
            {"⇆"} <span style={{ fg: theme.textMuted }}>select</span>
          </text>
          <text fg={theme.text}>
            enter <span style={{ fg: theme.textMuted }}>confirm</span>
          </text>
        </box>
      </box>
    </box>
  )

  return (
    <Show when={!store.expanded} fallback={<Portal>{content()}</Portal>}>
      {content()}
    </Show>
  )
}
