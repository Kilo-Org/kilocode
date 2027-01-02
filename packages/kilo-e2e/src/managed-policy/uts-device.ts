import { assertNoSecrets } from "../redact"

const MAX_STEPS = 40
const TIMEOUT_MS = 15_000
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"])

export class UtsDeviceError extends Error {
  constructor(
    message: string,
    readonly outcome?: string,
  ) {
    super(message)
    this.name = "UtsDeviceError"
  }
}

type Field = {
  name: string
  type: string
  value: string
  checked: boolean
  options?: Array<{ value: string; selected: boolean }>
}

type Form = {
  action: string
  method: "GET" | "POST"
  fields: Field[]
  id?: string
}

function decode(value: string): string {
  return value
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&#x27;", "'")
}

function attribute(attrs: string, name: string): string | undefined {
  const match = new RegExp(`(?:^|\\s)${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(attrs)
  if (!match) return undefined
  return decode(match[2] ?? match[3] ?? match[4] ?? "")
}

export function parseForms(html: string, page: URL): Form[] {
  const forms: Form[] = []
  for (const match of html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)) {
    const attrs = match[1] ?? ""
    const body = match[2] ?? ""
    const action = new URL(attribute(attrs, "action") ?? "", page).toString()
    const method = (attribute(attrs, "method") ?? "GET").toUpperCase() === "POST" ? "POST" : "GET"
    const fields: Field[] = []
    for (const input of body.matchAll(/<input\b([^>]*?)\/?>/gi)) {
      const tag = input[1] ?? ""
      const name = attribute(tag, "name") ?? ""
      const type = (attribute(tag, "type") ?? "text").toLowerCase()
      if (!name && type !== "submit") continue
      fields.push({
        name,
        type,
        value: attribute(tag, "value") ?? "",
        checked: /\bchecked\b/i.test(tag),
      })
    }
    for (const select of body.matchAll(/<select\b([^>]*)>([\s\S]*?)<\/select>/gi)) {
      const tag = select[1] ?? ""
      const name = attribute(tag, "name")
      if (!name) continue
      const options: Array<{ value: string; selected: boolean }> = []
      for (const option of (select[2] ?? "").matchAll(/<option\b([^>]*)>/gi)) {
        const opt = option[1] ?? ""
        options.push({ value: attribute(opt, "value") ?? "", selected: /\bselected\b/i.test(opt) })
      }
      const first = options.at(0)
      if (!first) continue
      fields.push({
        name,
        type: "select",
        value: options.find((option) => option.selected)?.value ?? first.value,
        checked: false,
        options,
      })
    }
    for (const textarea of body.matchAll(/<textarea\b([^>]*)>([\s\S]*?)<\/textarea>/gi)) {
      const name = attribute(textarea[1] ?? "", "name")
      if (!name) continue
      fields.push({ name, type: "textarea", value: decode(textarea[2] ?? ""), checked: false })
    }
    for (const button of body.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/gi)) {
      const tag = button[1] ?? ""
      const name = attribute(tag, "name") ?? ""
      const raw = (attribute(tag, "type") ?? "submit").toLowerCase()
      const type = raw === "button" || raw === "reset" ? raw : "submit"
      if (!name && type !== "submit") continue
      fields.push({ name, type, value: attribute(tag, "value") ?? "", checked: false })
    }
    forms.push({
      action,
      method,
      fields,
      ...(attribute(attrs, "id") == null ? {} : { id: attribute(attrs, "id") }),
    })
  }
  return forms
}

function loopback(url: URL, label: string): URL {
  if (url.protocol !== "http:" || !LOOPBACK.has(url.hostname) || url.username || url.password) {
    throw new UtsDeviceError(`${label} must be a loopback http URL`)
  }
  return url
}

class Jar {
  private readonly cookies = new Map<string, string>()

  capture(response: Response): void {
    const headers = response.headers as Headers & { getSetCookie?: () => string[] }
    const values = headers.getSetCookie
      ? headers.getSetCookie()
      : [response.headers.get("set-cookie")].filter((value): value is string => value !== null)
    for (const header of values) {
      const first = header.split(";")[0] ?? ""
      const at = first.indexOf("=")
      if (at <= 0) continue
      const name = first.slice(0, at).trim()
      const value = first.slice(at + 1).trim()
      if (value === "") this.cookies.delete(name)
      else this.cookies.set(name, value)
    }
  }

  header(): string {
    return [...this.cookies.entries()].map(([name, value]) => `${name}=${value}`).join("; ")
  }
}

type Submission = {
  form: Form
  fields?: Record<string, string | (() => Promise<string>)>
  includeAllCheckboxes?: boolean
  submit?: string
}

export type DeviceSignInInput = {
  issuer: string
  email: string
  userCode: string
  verificationUrl?: string
  getCode: (email: string, signal: AbortSignal) => Promise<string>
  signal?: AbortSignal
  log?: (message: string) => void
}

type SignInFlow = DeviceSignInInput & { signal: AbortSignal }

export type DeviceSignInResult = {
  approved: true
  issuer: string
  email: string
  steps: number
  emailCodes: number
}

function pageText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300)
}

function elementAttributes(html: string, id: string): Record<string, string> | undefined {
  const tag = new RegExp(`<[a-z0-9]+\\b[^>]*\\bid\\s*=\\s*["']${id}["'][^>]*>`, "i").exec(html)
  if (!tag) return undefined
  const attrs: Record<string, string> = {}
  for (const match of tag[0].matchAll(/\b(data-[a-z0-9-]+|id)\s*=\s*("([^"]*)"|'([^']*)')/gi)) {
    const name = (match[1] ?? "").toLowerCase()
    attrs[name] = decode(match[3] ?? match[4] ?? "")
  }
  return attrs
}

function chooseSubmit(form: Form, preferred: string[] = []): string | undefined {
  const submits = form.fields.filter((field) => field.type === "submit")
  for (const name of preferred) {
    const match = submits.find((field) => field.name === name)
    if (match) return match.name
  }
  if (submits.length === 1) {
    const only = submits[0]
    if (only && only.name !== "") return only.name
  }
  return undefined
}

function selectForm(input: SignInFlow, forms: Form[]): Submission | undefined {
  const posts = forms.filter((form) => form.method === "POST")
  const withField = (...names: string[]) =>
    posts.find((form) => form.fields.some((field) => names.includes(field.name)))
  const device = posts.find(
    (form) => new URL(form.action).pathname === "/device" && form.fields.some((field) => field.name === "user_code"),
  )
  if (device) {
    const linked = device.fields.find((field) => field.name === "linked_code")
    const submit = chooseSubmit(device)
    return {
      form: device,
      fields: {
        user_code: input.userCode,
        ...(linked ? { linked_code: "" } : {}),
      },
      ...(submit ? { submit } : {}),
    }
  }
  const consent = withField("decision", "confirmation")
  if (consent) {
    const fields: Record<string, string> = {}
    for (const field of consent.fields) {
      if (field.name === "decision") fields.decision = "allow"
      if (field.name === "organization" && field.options?.some((option) => option.value === "personal")) {
        fields.organization = "personal"
      }
    }
    const submit = chooseSubmit(consent, ["confirmation", "decision"])
    return { form: consent, fields, includeAllCheckboxes: true, ...(submit ? { submit } : {}) }
  }
  const code = withField("code")
  if (code) {
    const submit = chooseSubmit(code)
    return {
      form: code,
      fields: { code: () => input.getCode(input.email, input.signal) },
      ...(submit ? { submit } : {}),
    }
  }
  const signup = posts.find((form) => new URL(form.action).pathname.endsWith("/signin/create")) ?? withField("id")
  if (signup) {
    const submit = chooseSubmit(signup)
    return {
      form: signup,
      fields: { "cf-turnstile-response": "local-action:create-account" },
      ...(submit ? { submit } : {}),
    }
  }
  const email = withField("email")
  if (email) {
    const fields: Record<string, string | (() => Promise<string>)> = {
      email: input.email,
      "cf-turnstile-response": "local-action:email-sign-in",
    }
    if (email.fields.some((field) => field.name === "device_code")) fields.device_code = input.userCode
    const submit = chooseSubmit(email)
    return { form: email, fields, ...(submit ? { submit } : {}) }
  }
  return undefined
}

async function formBody(
  input: Submission,
  origin: string,
  referer: string,
): Promise<{ url: URL; init: { method: "GET" | "POST"; headers: Record<string, string>; body?: string } }> {
  const url = new URL(input.form.action)
  loopback(url, "Form action")
  if (url.origin !== origin) throw new UtsDeviceError("Form action left the UTS issuer origin")
  const body = new URLSearchParams()
  const submits = input.form.fields.filter((field) => field.type === "submit")
  const submit =
    input.submit === undefined ? undefined : submits.find((field) => field.name === input.submit && field.name !== "")
  for (const field of input.form.fields) {
    if (field.type === "submit" || field.type === "button" || field.type === "reset") continue
    if (field.type === "checkbox") {
      if (field.checked || input.includeAllCheckboxes === true) body.append(field.name, field.value)
      continue
    }
    if (field.type === "radio") {
      if (field.checked) body.append(field.name, field.value)
      continue
    }
    body.append(field.name, field.value)
  }
  if (submit) body.append(submit.name, submit.value)
  for (const [name, value] of Object.entries(input.fields ?? {})) {
    body.set(name, typeof value === "function" ? await value() : value)
  }
  if (input.form.method === "GET") {
    for (const [key, value] of body) url.searchParams.set(key, value)
    return { url, init: { method: "GET" as const, headers: { referer } } }
  }
  return {
    url,
    init: {
      method: "POST" as const,
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        origin,
        referer,
      },
      body: body.toString(),
    },
  }
}

function approvalPayload(html: string): Record<string, unknown> | undefined {
  const element = elementAttributes(html, "device-user-code")
  if (!element) return undefined
  const userCode = element["data-user-code"]
  const source = element["data-code-source"]
  const approvalSession = element["data-approval-session"]
  const deviceCodeId = element["data-device-code-id"]
  if (!userCode || !source || !approvalSession || !deviceCodeId) {
    throw new UtsDeviceError("UTS approval page did not expose the expected device approval attributes")
  }
  if (elementAttributes(html, "device-consent")) {
    throw new UtsDeviceError("Third-party device consent pages are not supported by the TUI lifecycle flow")
  }
  return {
    user_code: userCode,
    source,
    approval_session: approvalSession,
    device_code_id: deviceCodeId,
    ...(element["data-approval-binding"] ? { approval_binding: element["data-approval-binding"] } : {}),
    approve: true,
  }
}

export async function completeLocalUtsDeviceSignIn(input: DeviceSignInInput): Promise<DeviceSignInResult> {
  const issuer = loopback(new URL(input.issuer), "UTS issuer")
  const origin = issuer.origin
  const signal = input.signal ?? new AbortController().signal
  const log = input.log ?? (() => undefined)
  const jar = new Jar()
  const request = async (url: URL, init: RequestInit = {}) => {
    loopback(url, "UTS navigation")
    if (url.origin !== origin) throw new UtsDeviceError("UTS navigation left the UTS issuer origin")
    const headers: Record<string, string> = {
      accept: "text/html,application/xhtml+xml",
      ...(init.headers as Record<string, string> | undefined),
    }
    const cookie = jar.header()
    if (cookie !== "") headers.cookie = cookie
    const response = await fetch(url, {
      method: init.method ?? "GET",
      headers,
      body: init.body,
      redirect: "manual",
      signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
    })
    jar.capture(response)
    return response
  }
  const start = input.verificationUrl ? new URL(input.verificationUrl) : new URL("/device", origin)
  const hash = new URLSearchParams(start.hash.startsWith("#") ? start.hash.slice(1) : start.hash)
  const userCode = input.userCode || start.searchParams.get("user_code") || hash.get("user_code")
  if (!userCode) throw new UtsDeviceError("Device verification URL did not include a user code")
  start.hash = ""
  if (start.origin !== origin) throw new UtsDeviceError("Device verification URL is not on the UTS issuer origin")
  const flow: SignInFlow = { ...input, userCode, getCode: input.getCode, signal }
  const codes = { count: 0 }
  let url = start
  let init: RequestInit = { method: "GET", headers: { referer: `${origin}/` } }
  for (let step = 0; step < MAX_STEPS; step++) {
    signal.throwIfAborted()
    const response = await request(url, init)
    const location = response.status >= 300 && response.status < 400 ? response.headers.get("location") : null
    if (location) {
      await response.body?.cancel()
      url = new URL(location, url)
      loopback(url, "UTS redirect")
      if (url.origin !== origin) throw new UtsDeviceError("UTS redirect left the UTS issuer origin")
      init = { method: "GET", headers: { referer: origin + "/" } }
      continue
    }
    const html = await response.text()
    if (!response.ok) {
      throw new UtsDeviceError(`UTS device sign-in failed at ${url.pathname} (${response.status}): ${pageText(html)}`)
    }
    const payload = approvalPayload(html)
    if (payload) {
      const decisionUrl = new URL("/device/decision", origin)
      const decision = await request(decisionUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin,
          referer: url.href,
        },
        body: JSON.stringify(payload),
      })
      const result = (await decision.json().catch(() => ({}))) as { outcome?: string; error?: string }
      if (decision.ok && result.outcome === "approved") {
        const evidence = { issuer: origin, email: input.email, steps: step + 1, emailCodes: codes.count }
        assertNoSecrets(evidence)
        return { approved: true, ...evidence }
      }
      if (result.error === "gate_required") {
        throw new UtsDeviceError(
          "UTS required a passkey step-up to approve the device code; the local sign-in was not recent",
          "gate_required",
        )
      }
      throw new UtsDeviceError(
        `UTS refused the device approval (${decision.status}): ${result.error ?? result.outcome ?? "unknown"}`,
        result.error ?? result.outcome,
      )
    }
    const submission = selectForm(flow, parseForms(html, url))
    if (!submission) {
      throw new UtsDeviceError(`No supported local UTS sign-in form at ${url.pathname}: ${pageText(html)}`)
    }
    if (submission.form.fields.some((field) => field.name === "code")) codes.count++
    const next = await formBody(submission, origin, url.href)
    log(`uts-device: ${submission.form.method} ${next.url.pathname}`)
    url = next.url
    init = next.init
  }
  throw new UtsDeviceError(`Local UTS device sign-in exceeded ${MAX_STEPS} steps`)
}
