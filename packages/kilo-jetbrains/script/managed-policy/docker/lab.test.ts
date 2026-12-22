import { expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { extractProperties, parse } from "./lab"
import { firstRunWindow } from "./matrix"
import { select } from "../run"
import {
  ALLOWED_DECISIONS,
  classifyWindow,
  consentPaths,
  consentStatePresent,
  consentStatus,
  parseAgreementVersion,
  parseUsageConsentVersion,
  projectWindow,
  propagateConsent,
  renderConsentOptions,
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
    expect(consentStatePresent(stateHome, config)).toBe(true)
    expect(readFileSync(join(config, "options/other.xml"), "utf8")).toContain(
      '"experimental.ui.onboarding.proposed.version": "261.22158.277"',
    )
    expect(readFileSync(join(config, "early-access-registry.txt"), "utf8")).toContain("ide.experimental.ui\ntrue")
    const files = propagateConsent(stateHome, { home: sessionHome, data })
    expect(files).toHaveLength(3)
    const paths = consentPaths(sessionHome)
    expect(readFileSync(paths.options, "utf8")).toBe("rsch.send.usage.stat:1.1:0:123")
    expect(readFileSync(paths.eula, "utf8")).toContain('value="2.0"')
    expect(readFileSync(join(data, "JetBrains/consentOptions/accepted"), "utf8")).toBe("rsch.send.usage.stat:1.1:0:123")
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
