import { callerMessages } from "./worktree-caller.macro" with { type: "macro" }

const caller = callerMessages()

export function resolveLocale(lang: string | undefined): string {
  if (!lang) return "en"
  const lower = lang.toLowerCase()
  if (lower.startsWith("zh")) {
    if (lower === "zht") return "zht"
    const traditional =
      lower.includes("hant") || lower.includes("-tw") || lower.includes("-hk") || lower.includes("-mo")
    return traditional ? "zht" : "zh"
  }
  if (lower.startsWith("nb") || lower.startsWith("nn")) return "no"
  if (lower.startsWith("pt")) return "br"
  for (const key of Object.keys(caller)) {
    if (lower.startsWith(key)) return key
  }
  return "en"
}

export function selectedLocale(vscode: typeof import("vscode")): string {
  const cfg = vscode.workspace.getConfiguration("kilo-code.v2")
  const lang = cfg.get<string>("language")
  return resolveLocale(lang || vscode.env.language)
}

export function translate(locale: string, key: string, vars?: Record<string, string | number>): string {
  const lang = resolveLocale(locale)
  let text = caller[lang]?.[key] ?? caller.en[key] ?? key
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      text = text.replaceAll(`{{${k}}}`, String(v))
    }
  }
  return text
}

export function t(key: string, vars?: Record<string, string | number>): string {
  const locale = selectedLocale(require("vscode") as typeof import("vscode"))
  return translate(locale, key, vars)
}
