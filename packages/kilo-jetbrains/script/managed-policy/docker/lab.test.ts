import { expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { consentTimeout, extractProperties, licenseSupplied, parse, UsageError } from "./lab"
import { firstRunWindow } from "./matrix"
import { select } from "../run"
import {
  ALLOWED_DECISIONS,
  classifyWindow,
  consentAction,
  consentPaths,
  consentStatePresent,
  consentStatus,
  consentStep,
  createConsentMarker,
  EARLY_ACCESS_REGISTRY,
  firstRunWindow as findFirstRunWindow,
  optionsReady,
  parseAgreementVersion,
  parseUsageConsentVersion,
  projectWindow,
  propagateConsent,
  registryReady,
  renderConsentOptions,
  renderEarlyAccessRegistry,
  renderEulaPrefs,
  renderOptionsOther,
  seedConsent,
  seedDecisions,
  sessionVmOptions,
  validateConsentMarker,
  writeConsentMarker,
  type ConsentMarker,
  type IdeaIdentity,
} from "./consent"

test("the Docker lab parser keeps boolean flags and selector pass-through", () => {
  expect(parse(["matrix", "--zsh", "--", "SHELL", "BIN-04-", "CFG-16-", "RL-01-"])).toEqual({
    command: "matrix",
    options: { zsh: "true" },
    rest: ["SHELL", "BIN-04-", "CFG-16-", "RL-01-"],
  })
  expect(parse(["install", "--kilo-zip", "/input/kilo.zip"])).toEqual({
    command: "install",
    options: { "kilo-zip": "/input/kilo.zip" },
    rest: [],
  })
})

test("the Docker lab validates flags and values per command", () => {
  expect(parse(["matrix", "--list", "CFG-01-"])).toEqual({
    command: "matrix",
    options: { list: "true" },
    rest: ["CFG-01-"],
  })
  expect(parse(["desktop", "--timeout", "30"]).options.timeout).toBe("30")
  expect(() => parse(["matrix", "--unknown"])).toThrow()
  expect(() => parse(["desktop", "--timeout"])).toThrow()
  expect(() => parse(["desktop", "--timeout", "soon"])).toThrow()
  expect(() => parse(["desktop", "--timeout", "0"])).toThrow()
})

test("the Docker lab parses packaged property maps", () => {
  expect(extractProperties("cli.pinned=true\ncli.version=7.10.0\nlinux-arm64=sha256:abc\n")).toEqual({
    "cli.pinned": "true",
    "cli.version": "7.10.0",
    "linux-arm64": "sha256:abc",
  })
})

test("first-run dialog matching catches JetBrains agreements but not the project window", () => {
  expect(firstRunWindow(["workspace – Settings", "IntelliJ IDEA User Agreement"])).toBe("IntelliJ IDEA User Agreement")
  expect(firstRunWindow(["Data Sharing"])).toBe("Data Sharing")
  expect(firstRunWindow(["workspace - Settings", "Search Everywhere"])).toBeUndefined()
})

test("the Docker image pins the tested IDE, Steroid and Bun inputs", () => {
  const dockerfile = readFileSync(join(import.meta.dir, "Dockerfile"), "utf8")
  expect(dockerfile).toContain("FROM oven/bun:1.4.4 AS bun")
  expect(dockerfile).toContain("IDEA_VERSION=2026.1")
  expect(dockerfile).toContain("IDEA_SHA_ARM64=c235f664c35c20422c3ab28c850b86ea4ab7a05d9df9c027581a3a8c98be401b")
  expect(dockerfile).toContain("IDEA_SHA_X64=f57d3dba9970c774cf377583629aea540418e677ec6365570e76dea9cb2f3f9b")
  expect(dockerfile).toContain("STEROID_SHA=e5d5b3330f8473fa015d8c18756e687d8ed7f72c6af42a8ccb1bc6706af63bd5")
  expect(dockerfile).toContain("mcp-steroid-0.102.0-r-c68d8f15d.zip")
})

test("the zsh selector batch matches the documented 11 cases", () => {
  const ids = Object.values(select(["SHELL", "BIN-04-", "CFG-16-", "RL-01-"])).flat()
  expect(ids).toHaveLength(11)
  expect(new Set(ids).size).toBe(11)
})

test("the Docker lab parser supports explicit consent options and matrix pass-through", () => {
  expect(parse(["consent", "--auto", "--timeout", "5", "--license-file", "/input/license.key"])).toEqual({
    command: "consent",
    options: { auto: "true", timeout: "5", "license-file": "/input/license.key" },
    rest: [],
  })
  expect(parse(["consent", "--accept-consent"]).options).toEqual({ "accept-consent": "true" })
  expect(parse(["matrix", "--accept-consent", "--timeout", "10", "--", "CFG-01-"])).toEqual({
    command: "matrix",
    options: { "accept-consent": "true", timeout: "10" },
    rest: ["CFG-01-"],
  })
  expect(() => parse(["consent", "--timeout", "soon"])).toThrow()
  expect(() => parse(["consent", "--license-file"])).toThrow()
})

test("first-run window mapping applies only the consent allowlist", () => {
  const cases: [string, string, boolean][] = [
    ["IntelliJ IDEA User Agreement", "accept-user-agreement", true],
    ["Data Sharing", "decline-data-sharing", true],
    ["Import Settings", "skip-import-settings", true],
    ["Welcome to IntelliJ IDEA", "skip-welcome", true],
    ["Non-Commercial Use", "select-free-mode", true],
    ["License Activation", "unsupported-license", false],
    ["Activate License", "unsupported-license", false],
    ["Start Free Trial", "unsupported-license", false],
    ["Log In to JetBrains Account", "sign-in-required", false],
    ["Privacy Policy", "unknown-first-run", false],
  ]
  for (const [title, action, allowlisted] of cases) {
    const result = classifyWindow(title)
    expect(result?.action).toBe(action)
    expect(result?.allowlisted).toBe(allowlisted)
  }
  expect(classifyWindow("workspace - Settings")).toBeUndefined()
  expect(ALLOWED_DECISIONS).not.toContain("start-trial")
  expect(ALLOWED_DECISIONS).not.toContain("sign-in")
})

test("first-run matching uses word boundaries and covers free/community windows", () => {
  expect(firstRunWindow(["Industrial", "Design Info", "Dialog Info"])).toBeUndefined()
  expect(findFirstRunWindow(["Industrial", "Design Info", "Dialog Info"])).toBeUndefined()
  expect(classifyWindow("Industrial")).toBeUndefined()
  expect(classifyWindow("Design Info")).toBeUndefined()
  expect(classifyWindow("Dialog Info")).toBeUndefined()
  expect(firstRunWindow(["Free Mode"])).toBe("Free Mode")
  expect(firstRunWindow(["Community Edition"])).toBe("Community Edition")
  expect(classifyWindow("Free Mode")).toMatchObject({ action: "select-free-mode", allowlisted: true })
  expect(classifyWindow("Community Edition")).toMatchObject({ action: "select-free-mode", allowlisted: true })
})

test("seed decisions stay within the explicit allowlist", () => {
  const decisions = seedDecisions({ agreementVersion: "2.0", consentVersion: "1.1" })
  expect(decisions.map((decision) => decision.action)).toEqual([
    "accept-user-agreement",
    "decline-data-sharing",
    "skip-import-settings",
    "skip-welcome",
    "select-free-mode",
  ])
  expect(
    decisions.every(
      (decision) => decision.allowlisted && (ALLOWED_DECISIONS as readonly string[]).includes(decision.action),
    ),
  ).toBe(true)
})

test("consent marker validation ties evidence to the pinned IDEA identity", () => {
  const idea: IdeaIdentity = { version: "2026.1", build: "261.22158.277", sha: "a".repeat(64) }
  const marker: ConsentMarker = {
    schema: 1,
    idea,
    decisions: seedDecisions({ agreementVersion: "2.0", consentVersion: "1.1" }),
    acceptedAt: "2026-12-22T19:00:00.000Z",
    screenshots: ["/state/consent/project.png"],
  }
  expect(validateConsentMarker(marker, idea)).toEqual({ valid: true, marker })
  expect(validateConsentMarker(marker, { ...idea, sha: "b".repeat(64) }).valid).toBe(false)
  expect(validateConsentMarker(marker, { ...idea, build: "261.99999.1" }).valid).toBe(false)
  expect(validateConsentMarker(marker, { ...idea, version: "2026.2" }).valid).toBe(false)
  expect(validateConsentMarker({ ...marker, schema: 2 }, idea).valid).toBe(false)
  expect(validateConsentMarker({ ...marker, screenshots: [] }, idea).valid).toBe(false)
  expect(
    validateConsentMarker(
      { ...marker, decisions: marker.decisions.filter((entry) => entry.action !== "decline-data-sharing") },
      idea,
    ).valid,
  ).toBe(false)
  expect(
    validateConsentMarker(
      {
        ...marker,
        decisions: [
          ...marker.decisions,
          { window: "Start Free Trial", action: "start-trial", allowlisted: true, method: "x11" },
        ],
      },
      idea,
    ).valid,
  ).toBe(false)
})

test("consent marker files validate and reject malformed JSON", () => {
  const dir = mkdtempSync(join(tmpdir(), "kilo-consent-marker-"))
  try {
    const path = join(dir, "consent.json")
    const idea: IdeaIdentity = { version: "2026.1", build: "261.22158.277", sha: "c".repeat(64) }
    writeConsentMarker(path, {
      schema: 1,
      idea,
      decisions: seedDecisions({ agreementVersion: "2.0", consentVersion: "1.1" }),
      acceptedAt: "2026-12-22T19:00:00.000Z",
      screenshots: [join(dir, "project.png")],
    })
    expect(consentStatus(path, idea).valid).toBe(true)
    writeFileSync(path, "{not-json")
    expect(consentStatus(path, idea).valid).toBe(false)
    expect(consentStatus(join(dir, "missing.json"), idea).valid).toBe(false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("consent seed rendering preserves bundled versions and other entries", () => {
  expect(parseAgreementVersion("<!-- 2.0 -->\n<html></html>")).toBe("2.0")
  expect(() => parseAgreementVersion("<html></html>")).toThrow()
  expect(parseUsageConsentVersion(JSON.stringify([{ consentId: "rsch.send.usage.stat", version: "1.1" }]))).toBe("1.1")
  expect(() => parseUsageConsentVersion("{}")).toThrow()
  expect(renderConsentOptions(undefined, { version: "1.1", timestamp: 123 })).toBe("rsch.send.usage.stat:1.1:0:123")
  expect(renderConsentOptions("other:1:1:1;rsch.send.usage.stat:1.0:1:5", { version: "1.1", timestamp: 99 })).toBe(
    "other:1:1:1;rsch.send.usage.stat:1.1:0:99",
  )
  const xml = renderEulaPrefs(undefined, "2.0")
  expect(xml).toContain('<entry key="eua_accepted_version" value="2.0"/>')
  expect(renderEulaPrefs(xml, "2.1")).toContain('<entry key="eua_accepted_version" value="2.1"/>')
  const merged = renderEulaPrefs(xml.replace("</map>", '  <entry key="other" value="x"/>\n</map>'), "2.0")
  expect(merged).toContain('<entry key="other" value="x"/>')
  expect(merged.match(/eua_accepted_version/g)).toHaveLength(1)
  const other = renderOptionsOther(undefined, "261.22158.277")
  expect(other).toContain('"experimental.ui.on.first.startup": "true"')
  expect(other).toContain('"experimental.ui.onboarding.proposed.version": "261.22158.277"')
  expect(other).toContain('"experimental.ui.used.version": "261.22158.277"')
  const seededOther = renderOptionsOther(
    other.replace('"keyToString": {', '"keyToString": {\n    "other.key": "keep",'),
    "261.99999.1",
  )
  expect(seededOther).toContain('"other.key": "keep"')
  expect(seededOther).toContain('"experimental.ui.onboarding.proposed.version": "261.99999.1"')
})

test("options rendering merges whitespace-formatted PropertyService components safely", () => {
  const existing = `<application>
  <component name="PropertyService" custom="1">
    <![CDATA[
{
  "keyToString": {
    "other.key": "keep",
    "dollar": "$& $'"
  }
}
]]>
  </component>
  <component name="Other"><![CDATA[$&]]></component>
</application>
`
  const merged = renderOptionsOther(existing, "261.22158.277")
  expect(merged.match(/name="PropertyService"/g)).toHaveLength(1)
  expect(merged).toContain('custom="1"')
  expect(merged).toContain('"other.key": "keep"')
  expect(merged).toContain(`"dollar": ${JSON.stringify("$& $'")}`)
  expect(merged).toContain("<![CDATA[$&]]>")
  expect(merged).toContain('"experimental.ui.onboarding.proposed.version": "261.22158.277"')
  expect(optionsReady(merged, "261.22158.277")).toBe(true)
  expect(optionsReady(existing, "261.22158.277")).toBe(false)
  const appended = renderOptionsOther(
    '<application>\n  <component name="Other"><![CDATA[$&]]></component>\n</application>\n',
    "261.22158.277",
  )
  expect(appended.match(/name="PropertyService"/g)).toHaveLength(1)
  expect(appended).toContain('<component name="Other"><![CDATA[$&]]></component>')
  expect(optionsReady(appended, "261.22158.277")).toBe(true)
})

test("propertyData tolerates malformed JSON and does not cross component boundaries", () => {
  const build = "261.22158.277"
  const malformed = '<application><component name="PropertyService"><![CDATA[{not-json]]></component></application>'
  expect(optionsReady(malformed, build)).toBe(false)
  expect(optionsReady(renderOptionsOther(malformed, build), build)).toBe(true)
  const payload = JSON.stringify({
    keyToString: {
      "experimental.ui.on.first.startup": "true",
      "experimental.ui.onboarding.proposed.version": build,
      "experimental.ui.used.version": build,
      "experimental.ui.switch": "false",
      "show.new.ui.onboarding.on.start": "false",
    },
  })
  const selfClosing = `<application>
  <component name="PropertyService" custom="1" />
  <component name="Other"><![CDATA[${payload}]]></component>
</application>
`
  expect(optionsReady(selfClosing, build)).toBe(false)
  const merged = renderOptionsOther(selfClosing, build)
  expect(merged.match(/name="PropertyService"/g)).toHaveLength(1)
  expect(merged).toContain('<component name="Other"><![CDATA[')
  expect(merged).toContain('custom="1"')
  expect(optionsReady(merged, build)).toBe(true)
})

test("early access registry upserts required flags while preserving existing entries", () => {
  expect(renderEarlyAccessRegistry()).toBe(EARLY_ACCESS_REGISTRY)
  const merged = renderEarlyAccessRegistry("i18n.locale\nen\nide.experimental.ui\nfalse\ncustom.key\nvalue\n")
  expect(merged).toContain("i18n.locale\nen")
  expect(merged).toContain("ide.experimental.ui\ntrue")
  expect(merged).toContain("switched.from.classic.to.islands\ntrue")
  expect(merged).toContain("custom.key\nvalue")
  expect(registryReady(merged)).toBe(true)
  expect(registryReady("ide.experimental.ui\nfalse\n")).toBe(false)
  const trailing = renderEarlyAccessRegistry("a\nb\nc\n\n")
  expect(trailing.startsWith("a\nb\nc\n\nide.experimental.ui\ntrue")).toBe(true)
  expect(registryReady(trailing)).toBe(true)
})

test("consent state propagates into isolated session homes and vmoptions", () => {
  const dir = mkdtempSync(join(tmpdir(), "kilo-consent-propagate-"))
  try {
    const stateHome = join(dir, "state-home")
    const config = join(dir, "config")
    const sessionHome = join(dir, "session-home")
    const data = join(sessionHome, "data")
    seedConsent(stateHome, config, {
      agreementVersion: "2.0",
      consentVersion: "1.1",
      build: "261.22158.277",
      timestamp: 123,
    })
    expect(consentStatePresent(stateHome, config, "261.22158.277")).toBe(true)
    expect(consentStatePresent(stateHome, config, "261.99999.1")).toBe(false)
    expect(readFileSync(join(config, "options/other.xml"), "utf8")).toContain(
      '"experimental.ui.onboarding.proposed.version": "261.22158.277"',
    )
    expect(readFileSync(join(config, "early-access-registry.txt"), "utf8")).toContain("ide.experimental.ui\ntrue")
    writeFileSync(join(config, "early-access-registry.txt"), "i18n.locale\n\n")
    expect(consentStatePresent(stateHome, config, "261.22158.277")).toBe(false)
    seedConsent(stateHome, config, {
      agreementVersion: "2.0",
      consentVersion: "1.1",
      build: "261.22158.277",
      timestamp: 124,
    })
    expect(consentStatePresent(stateHome, config, "261.22158.277")).toBe(true)
    writeFileSync(
      join(config, "options/other.xml"),
      '<application><component name="PropertyService"><![CDATA[{}]]></component></application>',
    )
    expect(consentStatePresent(stateHome, config, "261.22158.277")).toBe(false)
    writeFileSync(
      join(config, "options/other.xml"),
      '<application><component name="PropertyService"><![CDATA[{broken]]></component></application>',
    )
    expect(consentStatePresent(stateHome, config, "261.22158.277")).toBe(false)
    const files = propagateConsent(stateHome, { home: sessionHome, data })
    expect(files).toHaveLength(3)
    const paths = consentPaths(sessionHome)
    expect(readFileSync(paths.options, "utf8")).toBe("rsch.send.usage.stat:1.1:0:124")
    expect(readFileSync(paths.eula, "utf8")).toContain('value="2.0"')
    expect(readFileSync(join(data, "JetBrains/consentOptions/accepted"), "utf8")).toBe("rsch.send.usage.stat:1.1:0:124")
    expect(consentStatePresent(sessionHome)).toBe(true)
    expect(sessionVmOptions(sessionHome, "-Xmx3g\n-Duser.home=/state/home\n-Dfile.encoding=UTF-8\n")).toBe(
      `-Xmx3g\n-Duser.home=${sessionHome}\n-Dfile.encoding=UTF-8\n`,
    )
    expect(sessionVmOptions(sessionHome, "-Xmx3g\n")).toContain(`-Duser.home=${sessionHome}`)
    expect(() => propagateConsent(join(dir, "empty"), { home: join(dir, "other") })).toThrow()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("project window matching ignores unrelated titles", () => {
  expect(projectWindow(["project"], "/state/project")).toBe("project")
  expect(projectWindow(["project – main.java"], "/state/project")).toBe("project – main.java")
  expect(projectWindow(["other", "project2"], "/state/project")).toBeUndefined()
})

test("consent gating actions cover reuse, accept, and fail-closed block branches", () => {
  const idea: IdeaIdentity = { version: "2026.1", build: "261.22158.277", sha: "d".repeat(64) }
  const marker = createConsentMarker({
    idea,
    agreementVersion: "2.0",
    consentVersion: "1.1",
    screenshots: ["/state/consent/project.png"],
    acceptedAt: "2026-12-22T19:00:00.000Z",
  })
  const valid = validateConsentMarker(marker, idea)
  expect(valid.valid).toBe(true)
  const invalid = { valid: false as const, reason: "IDEA sha changed" }
  expect(consentAction({ status: valid, state: true, auto: false })).toEqual({ action: "reuse" })
  expect(consentAction({ status: valid, state: false, auto: false })).toEqual({
    action: "block",
    reason: "Consent state files are missing",
  })
  expect(consentAction({ status: valid, state: false, auto: true })).toEqual({ action: "accept" })
  expect(consentAction({ status: invalid, state: true, auto: true })).toEqual({ action: "accept" })
  expect(consentAction({ status: invalid, state: true, auto: false })).toEqual({
    action: "block",
    reason: "IDEA sha changed",
  })
})

test("consent step gates auto acceptance, project readiness, and blocked screens", () => {
  expect(consentStep({ auto: false, hit: "IntelliJ IDEA User Agreement" })).toEqual({
    step: "block",
    reason:
      'JetBrains first-run dialog detected: "IntelliJ IDEA User Agreement" (accept-user-agreement: Accept the User Agreement.)',
  })
  expect(consentStep({ auto: true, hit: "IntelliJ IDEA User Agreement" })).toMatchObject({ step: "block" })
  const license = consentStep({ auto: true, hit: "License Activation" })
  expect(license.step).toBe("block")
  expect(license.step === "block" ? license.reason : "").toContain("unsupported-license")
  expect(consentStep({ auto: false, project: "project", reason: "IDEA sha changed" })).toEqual({
    step: "block",
    reason: "IDEA sha changed",
  })
  expect(consentStep({ auto: false, project: "project" })).toEqual({
    step: "block",
    reason: "Explicit acceptance is required before reusing consent state",
  })
  expect(consentStep({ auto: true, project: "project" })).toEqual({ step: "ready", project: "project" })
  expect(consentStep({ auto: true })).toEqual({ step: "wait" })
})

test("createConsentMarker builds a valid marker from seed metadata", () => {
  const idea: IdeaIdentity = { version: "2026.1", build: "261.22158.277", sha: "e".repeat(64) }
  const marker = createConsentMarker({
    idea,
    agreementVersion: "2.0",
    consentVersion: "1.1",
    screenshots: ["/state/consent/project.png"],
    acceptedAt: "2026-12-22T19:00:00.000Z",
  })
  expect(marker.acceptedAt).toBe("2026-12-22T19:00:00.000Z")
  expect(marker.decisions.map((decision) => decision.action)).toEqual([
    "accept-user-agreement",
    "decline-data-sharing",
    "skip-import-settings",
    "skip-welcome",
    "select-free-mode",
  ])
  expect(validateConsentMarker(marker, idea)).toEqual({ valid: true, marker })
})

test("consent usage validation reports UsageError for invalid timeout and license inputs", () => {
  const dir = mkdtempSync(join(tmpdir(), "kilo-consent-usage-"))
  try {
    const license = join(dir, "license.key")
    writeFileSync(license, "dummy")
    expect(licenseSupplied({ "license-file": license })).toBe(true)
    expect(() => licenseSupplied({ "license-file": join(dir, "missing.key") })).toThrow(UsageError)
    expect(() => licenseSupplied({ "license-file": dir })).toThrow(UsageError)
    expect(() => consentTimeout({ timeout: "0" })).toThrow(UsageError)
    expect(() => consentTimeout({ timeout: "soon" })).toThrow(UsageError)
    expect(consentTimeout({ timeout: "7" })).toBe(7)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
