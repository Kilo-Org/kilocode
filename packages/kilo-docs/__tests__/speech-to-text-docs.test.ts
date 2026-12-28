import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const page = fs.readFileSync(path.join(root, "pages/code-with-ai/features/speech-to-text.md"), "utf8")

function section(markdown: string, heading: string) {
  const start = markdown.indexOf(`## ${heading}`)
  expect(start, heading).toBeGreaterThanOrEqual(0)
  const rest = markdown.slice(start + 3)
  const next = rest.search(/^## /m)
  return next === -1 ? markdown.slice(start) : markdown.slice(start, start + 3 + next)
}

function tabs(markdown: string) {
  return [...markdown.matchAll(/{% tab label="([^"]+)" %}([\s\S]*?){% \/tab %}/g)].map((match) => ({
    label: match[1],
    content: match[2],
  }))
}

function tab(markdown: string, label: string) {
  return tabs(markdown).find((entry) => entry.label === label)?.content
}

function outsideTabs(markdown: string) {
  return markdown.replace(/{% tabs %}[\s\S]*?{% \/tabs %}/g, "")
}

const vscodeOnlyDetails = [
  "AVFoundation",
  "osascript",
  "KILO_FFMPEG_PATH",
  "FFMPEG_PATH",
  "bundled FFmpeg helper",
  "Speech to Text Model",
  "Speech to Text Base URL",
  "speech_to_text_base_url",
  "experimental.speech_to_text_model",
  "Remote-SSH",
  "WSL",
  "dev containers",
  "local VS Code window",
]

describe("speech-to-text documentation", () => {
  it("documents voice input in both the VS Code extension and JetBrains plugin", () => {
    expect(page).toContain("available in both the VS Code extension and the JetBrains plugin")
  })

  it("separates audio capture requirements by client", () => {
    const audio = section(page, "Get ready")
    const vscode = tab(audio, "VS Code")
    const jetbrains = tab(audio, "JetBrains")

    expect(vscode).toBeDefined()
    expect(jetbrains).toBeDefined()
    expect(vscode).toContain("AVFoundation")
    expect(vscode).toContain("osascript")
    expect(vscode).toContain("KILO_FFMPEG_PATH")
    expect(vscode).toContain("FFMPEG_PATH")
    expect(vscode).toContain("bundled FFmpeg helper")
    expect(jetbrains).toContain("Java sound")
    expect(jetbrains).toContain("does not require FFmpeg")
    expect(jetbrains).not.toMatch(/KILO_FFMPEG_PATH|FFMPEG_PATH|AVFoundation|osascript|bundled FFmpeg helper/)
  })

  it("keeps VS Code-only settings, capture details, and limitations inside VS Code tabs", () => {
    const outside = outsideTabs(page)
    for (const detail of vscodeOnlyDetails) {
      expect(outside, `${detail} appears outside a tab`).not.toContain(detail)
    }

    for (const { label, content } of tabs(page)) {
      if (label === "VS Code") continue
      for (const detail of vscodeOnlyDetails) {
        expect(content, `${detail} appears in the ${label} tab`).not.toContain(detail)
      }
    }
  })

  it("scopes the model picker to VS Code and describes automatic JetBrains model selection", () => {
    const model = section(page, "Choose a model")
    const vscode = tab(model, "VS Code")
    const jetbrains = tab(model, "JetBrains")

    expect(vscode).toContain("Settings** > **Models** > **Speech to Text Model")
    expect(vscode).toContain("experimental.speech_to_text_model")
    expect(jetbrains).toContain("selects an available Kilo Gateway transcription model automatically")
    expect(jetbrains).toContain("no speech model setting")
    expect(jetbrains).not.toContain("Speech to Text Model")
    expect(jetbrains).not.toContain("experimental.speech_to_text_model")
  })

  it("scopes custom transcription endpoints to VS Code", () => {
    const custom = section(page, "Use your own transcription service")
    const vscode = tab(custom, "VS Code")
    const jetbrains = tab(custom, "JetBrains")

    expect(vscode).toContain("Speech to Text Base URL")
    expect(vscode).toContain("speech_to_text_base_url")
    expect(vscode).toContain("speech_to_text_api_key")
    expect(vscode).toContain("explicit transcription model ID")
    expect(vscode).toContain("/audio/transcriptions")
    expect(jetbrains).toContain("Custom transcription endpoints are not supported")
    expect(jetbrains).toContain("Kilo Gateway only")
  })

  it("distinguishes shortcut behavior between clients", () => {
    const record = section(page, "Record prompts")
    const vscode = tab(record, "VS Code")
    const jetbrains = tab(record, "JetBrains")

    expect(vscode).toContain("Cmd/Ctrl+K")
    expect(vscode).toContain("Tap it to start or stop recording")
    expect(vscode).toContain("hold it while speaking")
    expect(vscode).toContain("release to transcribe and submit")
    expect(vscode).toContain("Press it during transcription to cancel")
    expect(jetbrains).toContain("Toggle Voice Input")
    expect(jetbrains).toContain("Ctrl+K")
    expect(jetbrains).toContain("Settings** > **Keymap")
  })

  it("separates troubleshooting guidance by client", () => {
    const fix = section(page, "Fix issues")
    const vscode = tab(fix, "VS Code")
    const jetbrains = tab(fix, "JetBrains")

    expect(vscode).toContain("local VS Code window")
    expect(vscode).toContain("Remote-SSH")
    expect(vscode).toContain("WSL")
    expect(vscode).toContain("dev containers")
    expect(vscode).toContain("custom base URL")
    expect(vscode).toContain("ffmpeg")
    expect(jetbrains).toContain("editable prompt")
    expect(jetbrains).toContain("Signing in to the Kilo provider is required for transcription")
    expect(jetbrains).not.toMatch(/ffmpeg|Remote-SSH|WSL|dev containers|local VS Code window|speech_to_text/i)
  })

  it("separates known limits by client", () => {
    const limits = section(page, "Know limits")
    const vscode = tab(limits, "VS Code")
    const jetbrains = tab(limits, "JetBrains")

    expect(vscode).toContain("local VS Code window")
    expect(vscode).toContain("custom base URL")
    expect(vscode).toContain("bundled FFmpeg helper")
    expect(jetbrains).toContain("Kilo Gateway access through your Kilo account")
    expect(jetbrains).toContain("does not require FFmpeg")
    expect(jetbrains).toContain("Custom transcription endpoints and speech model settings are not supported")
    expect(jetbrains).toContain("automatic")
    expect(jetbrains).not.toMatch(/local VS Code window|Remote-SSH|WSL|dev containers|speech_to_text|KILO_FFMPEG_PATH|bundled FFmpeg helper/i)
  })
})
