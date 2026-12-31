// From packages/kilo-jetbrains: bun script/managed-policy/run.ts [--list] [--zsh] [ID, group or prefix ending in - ...]
// Requires the local unbundled buildPlugin ZIP, IntelliJ and verified pin cache. No downloads or Gradle.
// Example: bun script/managed-policy/run.ts CFG BIN-04- RELOAD
// Example: bun script/managed-policy/run.ts --zsh SHELL
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { join, resolve } from "node:path"
import { get } from "node:http"
import {
  organizationID,
  prepareWorkspace,
  secondOrganizationID,
  sideEffect,
  startManagedPolicyFixture,
  type ManagedPolicyFixture,
  type PolicyMode,
} from "../../../kilo-e2e/src/managed-policy/fixture"
import {
  buildChatScenarios,
  buildUiScenarios,
  reload,
  type ChatScenario,
  type UiScenario,
} from "../../../kilo-e2e/src/managed-policy/scenarios"
import { parseSelector, selectScenarios } from "../../../kilo-e2e/src/managed-policy/selector"
import { check, directory, drive, Failure, prepare, type Command } from "./sandbox"

const scenarios = (fixture?: ManagedPolicyFixture) =>
  buildChatScenarios({
    base: fixture?.serverBase ?? "",
    catalogUrl: fixture?.mcpUrl("catalog") ?? "",
    otherUrl: fixture?.mcpUrl("other") ?? "",
  })
export const pages = buildUiScenarios()
export const chats = scenarios()
const ask = chats.find((r) => r.id === "BIN-04-ask")!
const denied = chats.find((r) => r.id === "BIN-05-deny")!
const byok = pages.find((r) => r.id === "CFG-01-byok")!.expect.text!
const automatic = pages.find((r) => r.id === "CFG-05-autoapprove-shield")!.expect.tooltip!
const unrestricted = pages.find((r) => r.id === "CFG-12-unrestricted")!.expect.tooltip!

export function select(args: string[]) {
  const catalog = [
    ...pages.map((p) => ({ id: p.id, group: "CFG" })),
    ...reload.map((r) => ({ id: r.id, group: "RELOAD" })),
    ...chats,
  ]
  check(
    catalog.length === 106 && new Set(catalog.map((r) => r.id)).size === 106,
    "The 106-case baseline changed; review before running",
  )
  const plan = selectScenarios(catalog, parseSelector(args.join(","))).map((r) => r.id)
  return Object.groupBy(plan, (id) => {
    const chat = chats.find((row) => row.id === id)
    if (id === "TOOL-semantic-search-deny") return "indexing"
    if (chat) return chat.session ?? "default"
    const page = pages.find((row) => row.id === id)
    if (page && (page.profile || page.orgSwitch || page.policy.kind !== "document")) return id
    return "settings"
  })
}

export type State = Awaited<ReturnType<Command>>
export class Missing extends Failure {}
export type Shots = {
  snapshot?: (name: string, output: string) => Promise<void>
  picker?: (name: string) => Promise<void>
  hover?: () => Promise<void>
  unhover?: () => Promise<void>
  headful?: boolean
  overlaySwitch?: (org: string) => Promise<void>
  reopenProfile?: () => Promise<void>
}

export async function exercise(id: string, fixture: ManagedPolicyFixture, cmd: Command, output: string, shots?: Shots) {
  const chat = scenarios(fixture).find((row) => row.id === id)
  const page = pages.find((row) => row.id === id)
  const capture = async (name: string, visual = name) => {
    await cmd("capture", name)
    if (shots?.snapshot) await shots.snapshot(visual, output)
    else copyFileSync(join(fixture.workspace, `../${name}.png`), join(output, `${name}.png`))
  }
  const shot = async (name: string) => {
    if (!shots?.snapshot) return
    await cmd("capture", name)
    await shots.snapshot(name, output)
  }
  const wait = async (what: string, test: (ui: State) => boolean, timeout = 12_000) => {
    const deadline = Date.now() + timeout
    for (;;) {
      const ui = await cmd("inspect")
      if (test(ui)) return ui
      check(Date.now() < deadline, `No ${what} (session: ${ui.state || "loading"})`)
      await Bun.sleep(100)
    }
  }
  async function refresh(policy: PolicyMode) {
    const revision = fixture.setPolicy(policy)
    const deadline = Date.now() + 12_000
    for (;;) {
      const result = (await cmd("reload")).reload
      if (result === "SUCCESS") break
      check(result === "BUSY" && Date.now() < deadline, `Settings reload: ${result}`)
      await Bun.sleep(200)
    }
    check(fixture.policyFetches().includes(revision), `Core did not fetch revision ${revision}`)
    return revision
  }
  async function submit(text = page?.prompt ?? chat?.prompt ?? "Policy probe") {
    // Wait for the retained editor to restore its draft before sending; never replay an accepted prompt.
    const deadline = Date.now() + 20_000
    while ((await cmd("submit", `E2E ${id}: ${text}`)).sent !== "true") {
      check(Date.now() < deadline, "Send was not enabled")
      await Bun.sleep(100)
    }
  }
  const done = `Finished ${id}.`
  const terminal = (ui: State) => ui.state === "Idle" && ui.text.includes(done)
  const settled = (ui: State) => terminal(ui) || !!ui.card || (ui.state === "Idle" && fixture.missingTools().length > 0)
  const turn = () => wait("finished turn or permission card", settled, 45_000)
  const dollars = /\$\s?\d/
  const initial = { kind: "document", maxAgeSeconds: 300 } as const
  const revision = id === "RL-03-policy-revision-mid-prompt"
  const row = revision ? ask : chat
  const restrictedPrompt =
    row?.expect.kind === "prompt" && row.expect.attribution.startsWith("Organization disabled automatic approval")
  const policy = revision
    ? { ...initial, layers: [{ schema_version: 2, tools: { read: "ask" } }] }
    : (row?.policy ?? page?.policy ?? initial)
  const version =
    restrictedPrompt || page?.profile || page?.orgSwitch || policy.kind !== "document"
      ? undefined
      : await refresh(policy)
  if (page && !page.loginOnly) check(fixture.policyFetches().length, "No organization policy request")
  await cmd("open")

  if (row) {
    if (restrictedPrompt) {
      // BIN-24's policy disables the auto-approve control. Enable the saved preference first under
      // the initial permissive policy, then apply the disabling policy to prove the human gate.
      await wait("ready approval control", (ui) => ui.enabled === "true")
      await cmd("auto", "true")
      await wait("saved approval preference", (ui) => ui.preference === "true" && ui.auto === "true")
      await refresh(policy)
    }
    // Reload is asynchronous. Do not try to change the preference while the scope is loading.
    const managedPrompt =
      row.expect.kind === "prompt" &&
      (row.expect.attribution === "org" || row.expect.attribution.startsWith("Organization-policy ask"))
    const auto = managedPrompt
    if (restrictedPrompt) {
      await wait(
        "restricted approval control",
        (ui) => ui.enabled === "false" && ui.auto === "false" && ui.preference === "true" && automatic.test(ui.tooltip),
      )
    } else {
      await wait("ready approval control", (ui) => ui.enabled === "true")
      await cmd("auto", String(auto))
      await wait("effective approval setting", (ui) => ui.auto === String(auto))
    }
    fixture.setScript([...row.steps, { kind: "text", text: done }])
    await submit(revision ? "policy revision probe" : undefined)
    const before = await turn()
    if (fixture.missingTools().length) {
      check(fixture.availableTools().length, "No tools in model request")
      check(
        fixture.missingTools().every((tool) => !fixture.availableTools().includes(tool)),
        "Inconsistent tool catalog",
      )
      await shot(row.notApplicableWhenMissing ? `${id}-not-applicable` : `${id}-missing-tool`)
      throw new Missing(`Not advertised by Core: ${fixture.missingTools().join(", ")}`)
    }
    if (row.expect.kind === "prompt") {
      check(before.card.includes("Allow once") && before.card.includes("Reject"), "No actionable one-time card")
      const managed = managedPrompt
      check(
        row.expect.match.test(before.card) && managed === ask.expect.match.test(before.card),
        "Incorrect approval attribution",
      )
      if (restrictedPrompt) {
        check(before.preference === "true", "Auto-approve preference was not enabled")
        check(before.auto === "false", "Organization-disabled automatic approval was enabled")
        check(!/still pending/i.test(before.card), "Automatic reply was attempted")
      }
      if (managed) {
        if (!revision) check(before.auto === "true", "Auto-approve was not enabled during the managed ask")
        check(!/Always|Add to allowed|Auto-approve Rules/i.test(before.card), "Persistent approval offered")
      }
      if (id === "BIN-04-ask") {
        check(Number((await cmd("recover")).revision) === version, "Pending approval revision changed")
        await wait("restored managed card", (ui) => ask.expect.match.test(ui.card))
        await capture("permission", id)
      } else if (revision) {
        await shot(`${id}-prompt`)
      } else {
        await shot(id)
      }
    } else if (before.card) {
      // Kilo JetBrains defaults edit to ask. Local approval is not a managed denial.
      check(id.startsWith("KEYS-") && !ask.expect.match.test(before.card), "Unexpected permission card")
    }
    // Revoke while the card is open. An explicit reload here would mask stale approval in Core.
    const next = revision
      ? fixture.setPolicy({ ...initial, layers: [{ schema_version: 2, tools: { read: "deny" } }] })
      : undefined
    if (before.card) await cmd("once")
    const after = before.card ? await wait("completion after approval", terminal, 45_000) : before
    const text = [before.card, after.text, after.errors, after.tools].join("\n")
    if (next) {
      const read = fixture.toolResults().some((result) => result.includes("hello from allowed"))
      const refreshed = fixture.policyFetches().includes(next)
      const refused =
        denied.expect.match.test(after.errors) ||
        /Organization permission policy changed before execution\./i.test(after.errors)
      const detail = `read ask ${version} -> deny ${next}: refreshed=${refreshed}, read=${read}, visible refusal=${refused}`
      await shot(`${id}-result`)
      check(refreshed && !read && refused, detail)
      return detail
    }
    verify(row, fixture, after, text)
    if (id !== "BIN-04-ask") {
      if (row.expect.kind === "prompt") await shot(`${id}-after`)
      else await shot(id)
      return `${row.expect.kind} / ${row.expect.attribution}`
    }
    await shot(`${id}-after`)
    check(
      fixture.toolResults().some((result) => result.includes("hello from allowed")),
      "Allow once did not run the read",
    )
    await submit("read the same file again")
    await wait("second one-time ask", (ui) => ui.session === after.session && ask.expect.match.test(ui.card))
    await cmd("reject")
    await wait("rejected follow-up", (ui) => !ui.card && ui.state === "Idle")
    check((await cmd("pending")).count === "0", "Rejection left an approval pending")
    return "noninteractive reply refused; restored managed card; Allow once resumed; identical read asked again; rejected"
  }

  if (page?.action === "org-switch") return switchAccount(page, fixture, cmd, wait, shot, shots)
  if (page && page.action !== "turn") {
    if (page.action !== "shield") await cmd("settings", page.action)
    const ui = await wait(page.action, (ui) => {
      if (page.action === "shield") {
        const unavailable =
          page.policy.kind === "unavailable" && /could not load the organization's permission policy/i.test(ui.tooltip)
        return (
          (unavailable || !!page.expect.tooltip?.test(ui.tooltip)) &&
          (id.startsWith("CFG-12-") || ui.enabled === "false")
        )
      }
      if (page.action === "providers") return !!page.expect.text?.test(ui.settings) && ui.add === "false"
      if (page.action === "about")
        return /disabled optional Kilo telemetry/i.test(ui.settings) && ui.toggle === "false:false"
      if (page.action === "autoApproveSettings")
        return /Your organization requires manual approvals in chat\. You can still edit and save local tool rules\./i.test(
          ui.settings,
        )
      const named = !!page.expect.text?.test(`${ui.settings}\n${ui.account}`)
      if (page.loginOnly) return named && !ui.org && !/Personal Account/.test(ui.options)
      return named && /Managed Policy E2E/.test(ui.account) && ui.org === organizationID
    })
    check(!page.expect.absent?.test(`${ui.settings}\n${ui.options}`), "Forbidden settings action present")
    if (id === "CFG-19-byok-actions-hidden") check(ui.visible === "false", "Add Custom Provider remains visible")
    if (id.startsWith("CFG-01-")) await capture("providers", id)
    else if (page.action === "shield" && shots?.hover) {
      await shots.hover()
      await shot(id)
      await shots.unhover?.()
    } else await shot(id)
    return `JetBrains ${page.action} controls`
  }
  if (page?.expect.errorCard) {
    fixture.setScript([{ kind: "text", text: done }])
    await submit()
    const error = page.expect.errorCard
    const before = await wait("update-required chat error", (ui) => !!ui.session && error.test(ui.errors))
    if (!page.resolvePolicy) await shot(id)
    check(fixture.modelRequests() === 0, "Unverified policy reached inference")
    if (page.resolvePolicy) {
      await refresh(page.resolvePolicy)
      await wait(
        "cleared chat error",
        (ui) => ui.session === before.session && ui.prompt === "true" && !error.test(ui.errors),
        20_000,
      )
      await shot(`${id}-resolved`)
      await submit("recovery probe")
      await wait(
        "recovered response",
        (ui) =>
          ui.session === before.session &&
          terminal(ui) &&
          !!page.expect.textAfter?.test(ui.text) &&
          !error.test(ui.errors),
        45_000,
      )
      await shot(id)
    }
    return page.title
  }
  if (id.includes("dollars") || id.includes("cost")) {
    const usage = { input: 2_000_000, output: 1_500_000 }
    fixture.setScript([{ kind: "text", text: done, usage }])
    await submit()
    let ui = await wait("priced turn", terminal, 45_000)
    const session = ui.session
    const priced = (state: State) =>
      dollars.test(state.header) &&
      state.costVisible === "true" &&
      !!state.cost &&
      state.costTip.endsWith("spent in this session")
    const hidden = (state: State) =>
      !!state.header &&
      !dollars.test(state.header) &&
      !state.cost &&
      state.costVisible === "false" &&
      !state.costTip &&
      !state.costAccessible
    const tokens = (state: State) => state.headerExpanded === "true" && /Tokens/.test(state.header)
    const waitCost = (what: string, test: (state: State) => boolean, id = session, timeout = 20_000) =>
      wait(what, (state) => state.session === id && test(state), timeout)
    const settledCost = async (what: string, test: (state: State) => boolean, id = session, timeout = 20_000) => {
      await waitCost(what, test, id, timeout)
      await Bun.sleep(1_000)
      return waitCost(`${what} settled`, test, id, timeout)
    }
    await cmd("expandHeader")
    ui = await wait("header expanded", (state) => state.headerExpanded === "true")

    if (page?.expect.cost === "hidden") {
      const first = await settledCost("hidden restricted header", hidden)
      check(tokens(first), "Token counts must stay visible when session cost is hidden")
      await shot(id)

      await cmd("sessionOpen", session)
      const restored = await settledCost("restored restricted header", (state) => hidden(state) && tokens(state))
      check(tokens(restored), "Restored session lost token counts")
      await shot(`${id}-restored`)

      await switchPersonal(fixture, cmd, wait)
      await cmd("sessionOpen", session)
      const scoped = await settledCost(
        "organization session under personal scope",
        (state) => hidden(state) && tokens(state),
      )
      check(tokens(scoped), "Organization session lost token counts after scope switch")
      await shot(`${id}-scope-personal-org`)

      await cmd("open")
      fixture.setScript([{ kind: "text", text: done, usage }])
      await submit()
      const personal = await wait(
        "personal priced turn",
        (state) => terminal(state) && state.session !== session,
        45_000,
      )
      check(priced(personal), "Personal session must keep a nonzero permitted cost")
      check(tokens(personal), "Personal session lost token counts")
      check(personal.costAccessible === personal.costTip, "Personal session tooltip/accessibility mismatch")
      await shot(`${id}-personal`)
      const personalSession = personal.session

      await switchOrganization(fixture, cmd, wait, "Managed Policy E2E", organizationID)
      await cmd("sessionOpen", personalSession)
      const personalScoped = await waitCost(
        "personal session under organization scope",
        (state) => priced(state) && tokens(state),
        personalSession,
      )
      check(tokens(personalScoped), "Personal session lost token counts after organization scope switch")
      await shot(`${id}-scope-personal`)

      await cmd("sessionOpen", session)
      await settledCost(
        "organization session hidden after returning to organization",
        (state) => hidden(state) && tokens(state),
      )
      await shot(`${id}-scope-org`)

      await refresh(initial)
      const permitted = await waitCost("restored positive control", (state) => priced(state) && tokens(state))
      check(permitted.costAccessible === permitted.costTip, "Visible cost tooltip/accessibility mismatch")
      await shot(`${id}-permitted`)
      return "restricted hidden, restored, personal, scope-switch and positive controls"
    }

    check(priced(ui), "No visible price control")
    check(ui.costAccessible === ui.costTip, "Visible cost tooltip/accessibility mismatch")
    check(tokens(ui), "Visible token counts missing")
    if (!page) {
      await shot(`${id}-before`)
      await refresh({ ...initial, configuration: { hide_session_dollar_values: true } })
      const reloaded = await settledCost("cost hidden by reload", (state) => hidden(state) && tokens(state))
      check(tokens(reloaded), "Token counts must stay visible when reload hides cost")
      await shot(`${id}-hidden`)
      await refresh(initial)
      await waitCost("cost restored", (state) => priced(state) && tokens(state))
      await shot(`${id}-restored`)
      return "session header cost with positive control"
    }
    await shot(id)

    await refresh({ kind: "disabled" })
    const disabled = await waitCost("flag-off visible control", (state) => priced(state) && tokens(state))
    check(tokens(disabled), "Flag-off policy lost token counts")
    check(disabled.costAccessible === disabled.costTip, "Flag-off tooltip/accessibility mismatch")
    await shot(`${id}-flag-off`)
    await refresh(initial)
    await waitCost("neutral control restored", (state) => priced(state) && tokens(state))

    await refresh({ ...initial, maxAgeSeconds: 1 })
    await waitCost("short-lived permitted control", (state) => priced(state) && tokens(state))
    fixture.setPolicy({ kind: "unavailable" })
    const expired = await settledCost(
      "expired policy hides cost",
      (state) => hidden(state) && tokens(state),
      session,
      15_000,
    )
    check(tokens(expired), "Expired policy lost token counts")
    await shot(`${id}-expired`)
    await refresh(initial)
    await waitCost("recovered positive control", (state) => priced(state) && tokens(state))
    await shot(`${id}-recovered`)
    return "neutral, flag-off, expired-policy and recovery controls"
  }
  if (id.includes("unrestricted")) {
    await wait("enabled auto-approve", (ui) => ui.enabled === "true")
    await refresh({ ...initial, layers: [{ schema_version: 2, unrestricted_mode: "deny" }] })
    await wait("unrestricted denial tooltip", (ui) => unrestricted.test(ui.tooltip))
    if (shots?.hover) {
      await shots.hover()
      await shot(`${id}-restricted`)
      await shots.unhover?.()
    } else await shot(`${id}-restricted`)
    await refresh(initial)
    await wait("restored shield", (ui) => ui.enabled === "true" && !unrestricted.test(ui.tooltip))
    if (shots?.hover) {
      await shots.hover()
      await shot(`${id}-restored`)
      await shots.unhover?.()
    } else await shot(`${id}-restored`)
    return "unrestricted restriction applied and restored"
  }
  check(id === "RL-01-reload-policy-ui", "Unsupported baseline")
  await cmd("settings", "providers")
  let step = 0
  for (const restricted of [false, true, false]) {
    if (restricted)
      await refresh({ ...initial, configuration: { disable_auto_approve: true, disable_client_byok: true } })
    await wait(
      restricted ? "disabled provider actions" : "enabled provider actions",
      (ui) =>
        byok.test(ui.settings) === restricted && ui.add === String(!restricted) && ui.visible === String(!restricted),
    )
    const headful = shots?.headful === true
    if (!headful)
      await wait(
        "matching shield state",
        (ui) => automatic.test(ui.tooltip) === restricted && ui.enabled === String(!restricted),
      )
    await shot(step === 0 ? `${id}-before` : restricted ? `${id}-restricted` : `${id}-restored`)
    if (headful) {
      await cmd("chat")
      await wait(
        "matching shield state",
        (ui) => automatic.test(ui.tooltip) === restricted && ui.enabled === String(!restricted),
      )
    }
    // Provider models arrive via workspace SSE independently of the settings reload and app banner.
    const deadline = Date.now() + 12_000
    for (;;) {
      const model = await cmd("model", "byok-fixture/byok-model")
      if (
        model.enabled === "true" &&
        model.status === "READY" &&
        model.restricted === String(restricted) &&
        model.found === String(!restricted)
      )
        break
      check(
        Date.now() < deadline,
        `Expected restricted=${restricted}; picker ${model.status}, restricted=${model.restricted}, BYOK connected=${model.connected}, selectable=${model.found}`,
      )
      await Bun.sleep(100)
    }
    if (headful) {
      if (shots?.picker && step < 2) {
        await shots.picker(step === 0 ? `${id}-picker-before` : `${id}-picker-restricted`)
      }
      if (step < 2) await cmd("settings", "providers")
    }
    if (restricted) await refresh(initial)
    step += 1
  }
  return "provider actions, BYOK picker and shield restricted and restored"
}

function verify(row: ChatScenario, fixture: ManagedPolicyFixture, ui: State, text: string) {
  const checks = row.checks
  if (row.expect.kind === "error") {
    const org = row.expect.attribution === "org"
    check(
      row.expect.match.test(org && !checks?.toolResultPresent ? ui.errors : text),
      "Expected refusal missing from plugin UI",
    )
  }
  if (row.expect.kind === "success") {
    check(row.expect.match.test(ui.text) && !ui.errors, "Unexpected completion or error")
    check(fixture.toolResults().length, "No tool result in the assistant round-trip")
  }
  check(!row.expect.avoid?.test(text) && !checks?.absent?.test(text), "Unexpected attribution")
  if (checks?.present) check(checks.present.test(text), "Required text missing")
  if (checks?.toolResultPresent)
    check(checks.toolResultPresent.test(fixture.toolResults().join("\n")), "Tool result mismatch")
  if (checks?.mcpCalls != null) check(fixture.mcpCalls().length === checks.mcpCalls, "MCP call count mismatch")
  if (row.id === "CUSTOM-03-fallback-deny") check(!existsSync(join(fixture.workspace, "local")), "Denied plugin ran")
  for (const name of checks?.fileExists ?? []) check(existsSync(join(fixture.workspace, name)), "Missing allowed write")
  if (checks?.sideEffectAbsent) check(!existsSync(join(fixture.workspace, sideEffect)), "Denied command ran")
}

async function switchAccount(
  page: UiScenario,
  fixture: ManagedPolicyFixture,
  cmd: Command,
  wait: (what: string, test: (ui: State) => boolean) => Promise<State>,
  shot: (name: string) => Promise<void>,
  shots?: Shots,
) {
  await cmd("settings", "profile")
  await wait("second organization", (ui) => ui.options.includes("Managed Policy Second Org"))
  if (shots?.overlaySwitch && shots.reopenProfile) {
    await cmd("chat")
    await shots.overlaySwitch("Managed Policy Second Org")
    await wait(
      "overlay browser challenge",
      (ui) => !!page.expect.text?.test(ui.notification) && existsSync(fixture.browserLog),
    )
    await shot(`${page.id}-challenge`)
    await cmd("cancel")
    await wait("overlay challenge cleared", (ui) => !ui.notification)
    await shots.reopenProfile()
    await wait("second organization", (ui) => ui.options.includes("Managed Policy Second Org"))
  }
  await cmd("switch", "Managed Policy Second Org")
  await wait("browser challenge", (ui) => !!page.expect.text?.test(ui.notification) && existsSync(fixture.browserLog))
  if (!(shots?.overlaySwitch && shots.reopenProfile)) await shot(`${page.id}-challenge`)
  if (page.orgSwitch === "cancel") await cmd("cancel")
  else {
    const location = fixture.authorizeBrowser(await Bun.file(fixture.browserLog).text(), page.orgSwitch!)
    const url = new URL(location)
    check(url.protocol === "http:" && url.hostname === "127.0.0.1", "Non-loopback browser challenge refused")
    const result = Promise.withResolvers<number>()
    get(url, { agent: false, signal: AbortSignal.timeout(5000) }, (response) => {
      response.resume()
      result.resolve(response.statusCode ?? 0)
    }).on("error", result.reject)
    check((await result.promise) === 200, "Loopback browser callback rejected")
  }
  await wait("organization result", (ui) => {
    if (ui.notification) return false
    if (ui.org !== (page.orgSwitch === "approve" ? secondOrganizationID : organizationID)) return false
    const text = `${ui.settings}\n${ui.account}`
    return !!page.expect.textAfter?.test(text) && !page.expect.absentAfter?.test(text)
  })
  if (page.orgSwitch === "approve") {
    await cmd("switch", "Personal Account")
    await wait(
      "immediate return to personal",
      (ui) => !ui.org && ui.account === "Personal Account" && ui.policy === "personal" && !ui.notification,
    )
    await shot(`${page.id}-result`)
    return "approved in browser, then returned to personal without a challenge"
  }
  await shot(`${page.id}-result`)
  return `browser ${page.orgSwitch}: notification and profile`
}

async function switchPersonal(
  fixture: ManagedPolicyFixture,
  cmd: Command,
  wait: (what: string, test: (ui: State) => boolean, timeout?: number) => Promise<State>,
) {
  await cmd("settings", "profile")
  await wait("personal account option", (ui) => ui.options.includes("Personal Account"))
  await cmd("switch", "Personal Account")
  await wait(
    "personal account",
    (ui) => !ui.org && ui.account === "Personal Account" && ui.policy === "personal" && !ui.notification,
  )
  await cmd("chat")
}

async function switchOrganization(
  fixture: ManagedPolicyFixture,
  cmd: Command,
  wait: (what: string, test: (ui: State) => boolean, timeout?: number) => Promise<State>,
  name: string,
  org: string,
) {
  await cmd("settings", "profile")
  await wait("organization option", (ui) => ui.options.includes(name))
  const previous = existsSync(fixture.browserLog) ? readFileSync(fixture.browserLog, "utf8") : null
  await cmd("switch", name)
  const deadline = Date.now() + 12_000
  let state = await cmd("inspect")
  while (Date.now() < deadline && state.org !== org && !state.notification) {
    await Bun.sleep(100)
    state = await cmd("inspect")
  }
  if (state.notification) {
    await wait(
      "browser challenge log",
      (ui) =>
        !!ui.notification &&
        existsSync(fixture.browserLog) &&
        (previous === null || readFileSync(fixture.browserLog, "utf8") !== previous),
      12_000,
    )
    const location = fixture.authorizeBrowser(readFileSync(fixture.browserLog, "utf8"), "approve")
    const url = new URL(location)
    check(url.protocol === "http:" && url.hostname === "127.0.0.1", "Non-loopback browser challenge refused")
    const result = Promise.withResolvers<number>()
    get(url, { agent: false, signal: AbortSignal.timeout(5000) }, (response) => {
      response.resume()
      result.resolve(response.statusCode ?? 0)
    }).on("error", result.reject)
    check((await result.promise) === 200, "Loopback browser callback rejected")
  }
  await wait("organization result", (ui) => !ui.notification && ui.org === org)
  await cmd("chat")
}

const explain = (err: unknown) =>
  err instanceof Failure ? err.message : err instanceof Error ? err.name : "Unexpected error"

async function main(args: string[]) {
  const shell = args.includes("--zsh") ? "/bin/zsh" : "/bin/bash"
  const rows = (() => {
    try {
      return select(args.filter((arg) => arg !== "--list" && arg !== "--zsh"))
    } catch (err) {
      if (err instanceof Failure) throw err
      throw new Failure("Unknown scenario selector; use --list for IDs or supply a group like CFG or RELOAD")
    }
  })()
  const plan = Object.values(rows).flatMap((batch) => batch ?? [])
  if (args.includes("--list")) return console.log(plan.join("\n"))
  const parent = resolve(import.meta.dir, "../../.artifacts")
  mkdirSync(parent, { recursive: true })
  check(realpathSync(parent) === parent, "Expected local artifacts directory")
  const output = mkdtempSync(join(parent, "policy-"))
  console.log(`Headless packaged UI evidence: ${output}`)
  const lock = join(parent, "policy.lock")
  check(!existsSync(lock), "Policy lab already active; inspect .artifacts/policy.lock")
  const root = directory()
  writeFileSync(lock, String(process.pid), { flag: "wx" })
  let stopped = false
  const stop = () => {
    stopped = true
  }
  process.on("SIGINT", stop)
  process.on("SIGTERM", stop)
  try {
    const build = await prepare(root, shell)
    console.log(build.evidence)
    const titles = new Map([...pages, ...reload, ...chats].map((r) => [r.id, r.title]))
    const results = new Map(
      plan.map((id) => [id, { id, title: titles.get(id), status: "NOT_RUN", detail: "Not executed" }]),
    )
    const report = () => {
      const cases = [...results.values()]
      const counts = Object.fromEntries(
        Object.entries(Object.groupBy(cases, (r) => r.status)).map(([k, v]) => [k, v?.length]),
      )
      writeFileSync(
        join(output, "report.json"),
        JSON.stringify({ mode: "packaged-headless-swing", ...build.evidence, counts, cases }, null, 2),
      )
      return counts
    }
    report()
    for (const [session, batch] of Object.entries(rows)) {
      if (stopped) break
      if (!batch) continue
      const dir = mkdtempSync(join(root, "lab-"))
      const project = join(dir, "workspace")
      prepareWorkspace(project, dir)
      const page = pages.find((p) => p.id === session)
      const fixture = startManagedPolicyFixture({
        home: join(dir, "home"),
        workspace: project,
        options: {
          ...page?.fixture,
          byok: session === "settings",
          stdioMcp: batch.some((id) => id.includes("stdio")),
          customTools: session === "custom-tools",
          applyPatch: session === "apply-patch",
          localPermission:
            session === "local-permissions"
              ? { read: "ask", grep: { hello: "deny" }, bash: { "echo local-deny": "deny" } }
              : undefined,
        },
      })
      fixture.setProfile(page?.profile ?? { hasPersonalAccount: true })
      fixture.setPolicy({ kind: "document" })
      const record = (id: string, status: string, detail: string) => {
        const result = {
          id,
          title: titles.get(id),
          status,
          detail,
          requests: fixture.modelRequests(),
          tools: fixture.toolResults().length,
          mcp: fixture.mcpCalls().length,
          revisions: fixture.policyFetches(),
        }
        results.set(id, result)
        console.log(`${status} ${id}: ${detail}`)
        report()
      }
      try {
        await drive(build, fixture, session, page, async (cmd) => {
          for (const id of batch) {
            if (stopped) break
            if (!page) fixture.resetCounters()
            try {
              const detail = await exercise(id, fixture, cmd, output)
              record(id, "PASS", detail)
            } catch (err) {
              const absent = chats.find((row) => row.id === id)?.notApplicableWhenMissing
              record(id, err instanceof Missing ? (absent ? "NOT_APPLICABLE" : "UNAVAILABLE") : "FAIL", explain(err))
              if (!(err instanceof Missing)) await cmd("abort")
            }
          }
        })
      } catch (err) {
        for (const id of batch) if (results.get(id)?.status === "NOT_RUN") record(id, "NOT_RUN", explain(err))
      } finally {
        fixture.stop()
        rmSync(dir, { recursive: true, force: true })
      }
    }
    const summary = report()
    console.log(summary)
    if ((summary.PASS ?? 0) + (summary.NOT_APPLICABLE ?? 0) !== plan.length) process.exitCode = 1
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(lock)
    process.off("SIGINT", stop)
    process.off("SIGTERM", stop)
  }
}

if (import.meta.main)
  await main(process.argv.slice(2)).catch((err) => {
    console.error(explain(err))
    process.exitCode = 1
  })
