import { expect, test } from "bun:test"
import path from "node:path"
import { KiloConfigFiles } from "@opencode/util/kilocode/config/files"
import { createSolidTransformPlugin } from "@opentui/solid/bun-plugin"
import { brandingPlugin } from "../src/branding/plugin"
import { KiloBranding } from "../src/branding/text"
import { KiloBrandingStructural } from "../src/branding/structural"
import { compileDefine } from "./fixtures/compile-define"
import { allow } from "../script/branding-audit-allow"
import { branded, coreText, repo, run, temporary } from "./fixtures/branding-run"

const entry = path.join(import.meta.dir, "fixtures/branding.ts")

test("every structural target is an intercepted file", () => {
  // A structural transform only runs for files the loader intercepts, so each
  // structural key must appear in the interception list or it silently no-ops.
  for (const key of KiloBrandingStructural.keys) expect(KiloBranding.files).toContain(key)
})

for (const file of KiloBranding.files) {
  test(`rebrands ${file} without touching @opencode specifiers`, async () => {
    const filename = path.join(repo, "packages", file)
    const original = await Bun.file(filename).text()
    const branded = KiloBranding.transform(filename, original)
    // Every intercepted file has something to rebrand, so the pipeline must
    // change it, and it must never rewrite an @opencode import specifier.
    expect(branded).not.toBe(original.replaceAll("\r\n", "\n"))
    expect(branded.match(/@opencode\/[\w/.-]+/g)).toEqual(original.match(/@opencode\/[\w/.-]+/g))
  })
}

test("brands the built-in tool namespace to kilo", async () => {
  for (const file of [
    "core/src/tool/plugin/opencode.ts",
    "core/src/tool/plugin/artifact.ts",
    "core/src/tool/plugin/mcp-resource.ts",
  ]) {
    const filename = path.join(repo, "packages", file)
    const branded = KiloBranding.transform(filename, await Bun.file(filename).text())
    expect(branded).not.toContain('namespace: "opencode"')
    expect(branded).toContain('namespace: "kilo"')
  }
})

test("brands the namespace of the tools an automation action may not call", async () => {
  const filename = path.join(repo, "packages/core/src/automation/code.ts")
  const branded = KiloBranding.transform(filename, await Bun.file(filename).text())
  expect(branded).not.toContain('"opencode.')
  expect(branded).toContain('"kilo.session.move"')
})

test("does not rewrite the upstream theme registry", async () => {
  const filename = path.join(repo, "packages/tui/src/theme/index.ts")
  const original = await Bun.file(filename).text()
  expect(KiloBranding.transform(filename, original)).toBe(original)
})

test("no core prompt template names OpenCode", async () => {
  const files = Array.from(new Bun.Glob("core/src/**/*.txt").scanSync(path.join(repo, "packages"))).filter(
    // The models.dev snapshot is provider data, not a prompt.
    (file) => !file.replaceAll("\\", "/").endsWith("models-dev/snapshot.txt"),
  )
  expect(files.length).toBeGreaterThan(0)
  for (const file of files) {
    const filename = path.join(repo, "packages", file)
    const branded = KiloBranding.transform(filename, await Bun.file(filename).text())
    // The ${OPENCODE_TOOL_GUIDANCE} token is replaced by SessionSystemPrompt.render, not prose.
    expect(branded.replaceAll("${OPENCODE_TOOL_GUIDANCE}", ""), file).not.toMatch(/opencode/i)
  }
})

test("brands the lowercase prompt names to Kilo and the tool namespace, not the kilo2 command", async () => {
  // Without their structural transform or override, the command rule turns these lowercase `opencode`
  // tokens into `kilo2`, which the no-OpenCode check above and the audit both accept.
  for (const [file, expected] of [
    ["core/src/plugin/command/automation.txt", "tools.automation.create"],
    ["core/src/plugin/system-prompt/trinity.txt", "You are Kilo, an interactive"],
  ] as const) {
    const filename = path.join(repo, "packages", file)
    const branded = KiloBranding.transform(filename, await Bun.file(filename).text())
    expect(branded, file).toContain(expected)
    expect(branded, file).not.toContain("kilo2")
  }
})

test("brands the listed server, core and plugin text, and nothing else in those modules", async () => {
  for (const { file, texts } of branded) {
    const filename = path.join(repo, "packages", file)
    const original = (await Bun.file(filename).text()).replaceAll("\r\n", "\n")
    for (const [, from] of texts) expect(original.split(from), `${file}: ${from}`).toHaveLength(2)
    // The listed replacements are the whole difference: the basic-auth username, wire IDs, provider and SaaS names,
    // the `@opencode/plugin` specifier and every other string stay as upstream wrote them.
    expect(KiloBranding.transform(filename, original), file).toBe(
      texts.reduce((out, [, from, to]) => out.replace(from, to), original),
    )
  }
})

test("names the product, not the kilo2 command, in the branded core text", () => {
  // The command rule turns a lowercase `opencode` into `kilo2` and the product rule leaves "an" before Kilo; both
  // read wrong where the product is meant, so those two texts have an override.
  for (const [file, , to] of coreText) {
    expect(to, file).toContain("Kilo")
    expect(to, file).not.toMatch(/kilo2|\ban Kilo\b/)
  }
})

test("leaves the identities that provider plugins send untouched", async () => {
  // What a provider, an MCP server or the Claude Code harness is sent is not host branding: KiloRequestIdentity
  // recognises the upstream referer and title by value, and the rest needs a check against the real service. Adding
  // a provider module to KiloBranding.files runs the domain, product and command rules over the whole module, so the
  // reviewed set is pinned here and the identity lines are compared for every module.
  const reviewed = coreText.map(([file]) => file).filter((file) => file.startsWith("core/src/plugin/provider/"))
  expect(KiloBranding.files.filter((file) => file.startsWith("core/src/plugin/provider/")).toSorted()).toEqual(
    [...new Set(reviewed)].toSorted(),
  )
  const identity =
    /opencode\.ai|"opencode"|mcp__opencode__|x-opencode-|HTTP-Referer|X-Title|X-Source|X-BILLING-INVOKE-ORIGIN|X-Cerebras-3rd-Party-Integration|referrer|User-Agent/i
  const sent: string[] = []
  for (const file of new Bun.Glob("core/src/plugin/provider/**/*.ts").scanSync(path.join(repo, "packages"))) {
    const filename = path.join(repo, "packages", file)
    const original = (await Bun.file(filename).text()).replaceAll("\r\n", "\n").split("\n")
    const branded = KiloBranding.transform(filename, original.join("\n")).split("\n")
    original.forEach((line, index) => {
      if (!identity.test(line)) return
      sent.push(line.trim())
      expect(branded[index], `${file}:${index + 1}`).toBe(line)
    })
  }
  // The values the check exists for are among the compared lines, including the ones in intercepted modules.
  for (const value of [
    '"HTTP-Referer": "https://opencode.ai/"',
    '"X-Title": "opencode"',
    '"X-Source": "opencode"',
    '"X-Cerebras-3rd-Party-Integration": "opencode"',
    'referrer: "opencode"',
    '"X-BILLING-INVOKE-ORIGIN": "OpenCode"',
    'const agentName = "OpenCode"',
    'new Server({ name: "opencode"',
    'server.name === "opencode"',
    'export const PREFIX = "mcp__opencode__"',
  ])
    expect(
      sent.some((line) => line.includes(value)),
      value,
    ).toBe(true)
})

test("leaves every file with a reviewed identity untouched", async () => {
  // An allowlisted file holds text that stays as upstream wrote it: a provider, SaaS or wire identity, or code the
  // host replaces. The loader rewrites a whole module, so a file is either allowlisted or intercepted.
  for (const file of allow.keys()) {
    const filename = path.join(repo, "packages", file)
    const original = await Bun.file(filename).text()
    expect(KiloBranding.transform(filename, original), file).toBe(original)
  }
})

test("does not rename a trace span, in any of its call shapes", () => {
  // The name of a span is an identity telemetry groups by: the first argument of `Effect.fn`, and the name of a
  // `withSpan` on any receiver, data-first and as a template too. Everything else in those calls is text, and so is
  // the argument of a method that merely shares the name `fn`.
  const source = [
    'const load = Effect.fn("OpenCode.load")(function* () {})',
    "const made = Effect.fn(`OpenCode.${id}`)(function* () {})",
    'const traced = work.pipe(Effect.withSpan("opencode work"))',
    'const streamed = stream.pipe(Stream.withSpan("OpenCode stream", { attributes: { label: "OpenCode label" } }))',
    'const first = Effect.withSpan(work, "OpenCode first", { attributes: { hint: "Restart opencode" } })',
    'const note = tracer.withSpan("Restart opencode")',
    "const named = Effect.withSpan(`OpenCode ${id} step`)",
    'const nested = Effect.withSpan(`OpenCode ${failed ? "OpenCode failed" : "ok"}`)',
    'const two = Effect.withSpan("OpenCode name", "OpenCode text")',
    'const label = "OpenCode work"',
    'const hint = ui.fn("OpenCode hint")',
    "const other = ui.fn(`OpenCode ${id}`)",
  ].join("\n")
  expect(KiloBranding.transform("/repo/packages/tui/src/util/error.ts", source)).toBe(
    source
      // A string in the options of a span call.
      .replace('label: "OpenCode label"', 'label: "Kilo label"')
      .replace('hint: "Restart opencode"', 'hint: "Restart kilo"')
      // A string inside an expression of a template name, and a second string after the name.
      .replace('"OpenCode failed"', '"Kilo failed"')
      .replace('"OpenCode text"', '"Kilo text"')
      // Ordinary text, and `fn` on a receiver that is not Effect.
      .replace('"OpenCode work"', '"Kilo work"')
      .replace('"OpenCode hint"', '"Kilo hint"')
      .replace("ui.fn(`OpenCode ${id}`)", "ui.fn(`Kilo ${id}`)"),
  )
})

test("does not rewrite CLI or ACP executable selection", async () => {
  for (const [file, anchor] of [
    ["cli/src/commands/commands.ts", 'typeof OPENCODE_CLI_NAME === "string" ? OPENCODE_CLI_NAME : "opencode"'],
    ["cli/src/acp/service.ts", 'command: "opencode"'],
  ] as const) {
    const filename = path.join(repo, "packages", file)
    const original = await Bun.file(filename).text()
    expect(original).toContain(anchor)
    expect(KiloBranding.transform(filename, original)).toContain(anchor)
  }
  const filename = path.join(repo, "packages/cli/src/acp/agent.ts")
  const original = await Bun.file(filename).text()
  expect(KiloBranding.transform(filename, original)).toBe(original)
})

test("branding is independent of LF or CRLF checkouts", async () => {
  for (const file of KiloBranding.files) {
    const filename = path.join(repo, "packages", file)
    const lf = (await Bun.file(filename).text()).replaceAll("\r\n", "\n")
    const crlf = lf.replaceAll("\n", "\r\n")
    expect(KiloBranding.transform(filename, crlf)).toBe(KiloBranding.transform(filename, lf))
  }
})

test("leaves line endings in unmapped modules untouched", () => {
  const source = 'export const provider = "opencode";\r\n'
  expect(KiloBranding.transform("unmapped.ts", source)).toBe(source)
})

test("still rejects real preflight drift in a CRLF checkout", async () => {
  const filename = path.join(repo, "packages/cli/src/services/update-preflight.tsx")
  const source = (await Bun.file(filename).text())
    .replaceAll("\r\n", "\n")
    .replaceAll("\n", "\r\n")
    .replace("<For each={monogram}>", "<For each={different}>")
  expect(() => KiloBranding.transform(filename, source)).toThrow("Kilo branding no longer matches")
})

test("does not rename provider identities, theme schemas or wire identifiers", async () => {
  for (const file of [
    "tui/src/util/tool-display.ts",
    "tui/src/theme/assets/v2/opencode.json",
    "cli/src/services/standalone.ts",
  ]) {
    const filename = path.join(repo, "packages", file)
    const original = await Bun.file(filename).text()
    expect(KiloBranding.transform(filename, original)).toBe(original)
  }
})

test("config hints name a file that the Kilo host reads and writes", async () => {
  expect(KiloConfigFiles.names).toContain(KiloConfigFiles.newFile)
  for (const file of ["cli/src/commands/handlers/mcp/auth.ts", "tui/src/util/error.ts"]) {
    const filename = path.join(repo, "packages", file)
    const branded = KiloBranding.transform(filename, await Bun.file(filename).text())
    expect(branded).toContain(KiloConfigFiles.newFile)
    expect(branded).not.toContain("kilo2.json")
    expect(branded).not.toContain("opencode.json")
  }
})

test("fails loudly when a structural anchor drifts", () => {
  expect(() => KiloBranding.transform("/repo/packages/tui/src/util/presentation.ts", "changed")).toThrow(
    "Kilo branding no longer matches",
  )
})

test("fails loudly when upstream adds an occurrence a structural anchor would over-match", async () => {
  // The guard is a count, not just presence: a newly introduced occurrence of a
  // repeated anchor (here the 3x `theme.text.base, true` in logo.tsx) must throw
  // rather than be rewritten silently by replaceAll.
  const filename = path.join(repo, "packages/tui/src/component/logo.tsx")
  const source = (await Bun.file(filename).text()).replace(
    "theme.text.base, true",
    "theme.text.base, true\n      renderLine(line, theme.text.base, true)",
  )
  expect(() => KiloBranding.transform(filename, source)).toThrow("Kilo branding no longer matches")
})

test("fails loudly when a semantic override anchor drifts", () => {
  // acp/service.ts is an override file but not a structural one, so this hits the
  // override presence guard, not structural.apply.
  expect(() => KiloBranding.transform("/repo/packages/cli/src/acp/service.ts", "changed")).toThrow(
    "Kilo branding no longer matches",
  )
})

test("brands user-visible text dynamically instead of failing on an unknown anchor", () => {
  // A text-only module whose wording no longer matches any specific anchor is
  // not an error: the rule engine brands what it recognizes and leaves the rest
  // for the branding audit, rather than throwing like the old exact list.
  expect(KiloBranding.transform("/repo/packages/tui/src/util/error.ts", 'const help = "Restart opencode now"')).toBe(
    'const help = "Restart kilo now"',
  )
  expect(KiloBranding.transform("/repo/packages/tui/src/util/error.ts", 'const ok = "nothing to rebrand"')).toBe(
    'const ok = "nothing to rebrand"',
  )
})

for (const hosted of [false, true]) {
  test(`source OAuth pages ${hosted ? "use Kilo" : "keep upstream branding"}`, async () => {
    await using root = await temporary()
    checkPages(await run([process.execPath, entry], root.path, hosted), hosted)
  })

  test(`compiled OAuth pages ${hosted ? "use Kilo" : "keep upstream branding"}`, async () => {
    await using root = await temporary()
    const outfile = path.join(root.path, process.platform === "win32" ? "pages.exe" : "pages")
    const result = await Bun.build({
      entrypoints: [entry],
      plugins: hosted ? [brandingPlugin] : [],
      compile: { outfile, autoloadBunfig: false, autoloadDotenv: false },
      define: compileDefine,
    })
    expect(result.success, result.logs.map(String).join("\n")).toBe(true)
    checkPages(await run([outfile], root.path, !hosted), hosted)
  }, 60_000)
}

for (const hosted of [false, true]) {
  test(`source TSX renders ${hosted ? "Kilo" : "upstream"} branding`, async () => {
    await using root = await temporary()
    const fixture = path.join(import.meta.dir, "fixtures/branding-tsx.ts")
    checkOnboarding(await run([process.execPath, fixture], root.path, hosted), hosted)
  }, 60_000)

  test(`compiled TSX renders ${hosted ? "Kilo" : "upstream"} branding`, async () => {
    await using root = await temporary()
    const outfile = path.join(root.path, process.platform === "win32" ? "sidebar.exe" : "sidebar")
    const result = await Bun.build({
      entrypoints: [path.join(import.meta.dir, "fixtures/branding-tsx.ts")],
      plugins: [...(hosted ? [brandingPlugin] : []), createSolidTransformPlugin()],
      compile: { outfile, autoloadBunfig: false, autoloadDotenv: false },
      define: compileDefine,
    })
    expect(result.success, result.logs.map(String).join("\n")).toBe(true)
    checkOnboarding(await run([outfile], root.path, !hosted), hosted)
  }, 60_000)
}

function checkOnboarding(output: string, hosted: boolean) {
  const frame = JSON.parse(output) as string
  expect(frame).toContain("Getting started")
  expect(frame).toContain(`${hosted ? "Kilo" : "OpenCode"} includes free models`)
  expect(frame).not.toContain(`${hosted ? "OpenCode" : "Kilo"} includes free models`)
  expect(frame).toContain("Connect provider")
}

for (const args of [["--help"], ["auth", "logout", "--help"]]) {
  test(`Kilo CLI help: ${args.join(" ")}`, async () => {
    await using root = await temporary()
    const output = await run([process.execPath, "run", "dev", ...args], root.path, true)
    expect(output).toMatch(/\bkilo\b/)
    expect(output).not.toContain("kilo2")
    expect(output).not.toContain("OpenCode")
    expect(output).not.toContain("opencode ")
  }, 60_000)
}

for (const args of [["upgrade"], ["upgrade", "99.0.0", "--method", "npm"], ["update", "99.0.0", "--method", "curl"]]) {
  test(`Kilo does not update source builds: ${args.join(" ")}`, async () => {
    await using root = await temporary()
    const output = await run([process.execPath, "run", "dev", ...args], root.path, true, 1)
    expect(output).toContain("This is a source build. Update the checkout")
    expect(output).not.toContain("opencode.ai")
  }, 60_000)
}

function checkPages(output: string, hosted: boolean) {
  const pages = JSON.parse(output) as {
    relative: string
    success: string
    error: string
    bootstrap: string
    modelError: string
    update: string
    updateSession: string
    prompt: string
    agents: string
    claude: string
    catchUp: string
  }
  // Proves the .txt loader branch runs in the source and compiled paths, not only KiloBranding.transform.
  expect(pages.prompt).toContain(`running in ${hosted ? "Kilo" : "OpenCode"}, a coding agent harness`)
  expect(pages.prompt).not.toContain(`running in ${hosted ? "OpenCode" : "Kilo"}`)
  expect(pages.agents).toContain(`tools.${hosted ? "kilo" : "opencode"}.models`)
  // Core modules reached through the `@opencode/core/...` workspace specifier, as the server imports them.
  const product = hosted ? "Kilo" : "OpenCode"
  expect(pages.claude).toBe(
    `<runtime_info>You are running in ${product} through the Claude Code harness. Mention this only when asked.</runtime_info>\n\n# Agent role (from ${product})\nrole`,
  )
  expect(pages.catchUp).toContain(`conversation history from ${product} that you have not seen`)
  for (const output of [pages.update, pages.updateSession]) {
    const text = Bun.stripANSI(output)
    expect(text).toContain(`Run ${hosted ? "kilo" : "opencode"} to use 2.1.4`)
    expect(text).not.toContain(hosted ? "opencode" : "Run kilo")
  }
  expect(Bun.stripANSI(pages.updateSession)).toContain(`${hosted ? "kilo" : "opencode"} -s test-session`)
  expect(pages.relative).toBe(pages.success)
  for (const html of [pages.success, pages.error, pages.bootstrap]) {
    expect(html).toContain(hosted ? "· Kilo</title>" : "· OpenCode</title>")
    expect(html).toContain(hosted ? 'aria-label="Kilo Code"' : 'aria-label="OpenCode"')
  }
  expect(pages.success).toContain("OpenCode &lt;script&gt;unsafe&lt;/script&gt;")
  expect(pages.error).toContain("&lt;img src=x onerror=alert(1)&gt;")
  expect(pages.bootstrap).toContain('var PROVIDER="\\u003c/script>\\u003cscript>unsafe\\u003c/script>"')
  expect(pages.bootstrap).toContain('var TOKEN_URL=new URL("/callback",window.location.origin).href')
  expect(pages.success).not.toContain("setTimeout(function(){try{window.close()}")
  expect(pages.modelError).toContain(`config (${hosted ? KiloConfigFiles.newFile : "opencode.json"})`)
  expect(pages.modelError).not.toContain("kilo2.json")
}
