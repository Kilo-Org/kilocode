import { expect, test } from "bun:test"
import { loginFlow, openAccountBrowser } from "../src/account/browser"
import { accountBrowserURL } from "../src/account/browser-url"
import { openWindowsBrowser } from "../src/account/windows-shell"
import { AccountError, gatewayBaseURL } from "../src/account/uts"

test.each([
  // [platform, env, device, tty, expected]
  ["darwin", {}, false, true, "browser"],
  ["win32", {}, false, true, "browser"],
  ["linux", { DISPLAY: ":0" }, false, true, "browser"],
  ["linux", { WAYLAND_DISPLAY: "wayland-1" }, false, true, "browser"],
  ["linux", {}, false, true, "device"],
  ["darwin", {}, true, true, "device"],
  ["win32", {}, true, true, "device"],
  ["darwin", {}, false, false, "device"],
  ["linux", { DISPLAY: ":0" }, false, false, "device"],
  ["darwin", { SSH_CONNECTION: "10.0.0.1 1 10.0.0.2 22" }, false, true, "device"],
  ["win32", { SSH_TTY: "/dev/pts/0" }, false, true, "device"],
  ["linux", { DISPLAY: ":0", SSH_CONNECTION: "x" }, false, true, "device"],
] as const)("loginFlow on %s", (platform, env, device, tty, expected) => {
  expect(loginFlow(device, tty, platform, env)).toBe(expected)
})

test("openWindowsBrowser executes the URL and uninitializes on success", () => {
  const calls: string[] = []
  openWindowsBrowser("http://127.0.0.1/callback", {
    initialize: (flags) => (calls.push(`init ${flags}`), 0),
    execute: (url) => (calls.push(`exec ${url.toString("utf16le")}`), 42n),
    uninitialize: () => void calls.push("uninit"),
  })
  expect(calls).toEqual(["init 6", "exec http://127.0.0.1/callback\0", "uninit"])
})

test("openWindowsBrowser fails closed when ShellExecute refuses", () => {
  const calls: string[] = []
  expect(() =>
    openWindowsBrowser("http://127.0.0.1/callback", {
      initialize: () => 0,
      execute: () => 2n,
      uninitialize: () => void calls.push("uninit"),
    }),
  ).toThrow("run account login --device instead")
  expect(calls).toEqual(["uninit"])
  expect(() =>
    openWindowsBrowser("http://127.0.0.1/callback", {
      initialize: () => -1,
      execute: () => 42n,
      uninitialize: () => void calls.push("uninit"),
    }),
  ).toThrow("run account login --device instead")
})

test.each([
  "https://uts.kiloapps.io/authorize?state=x",
  "http://localhost:19800/authorize?state=x",
  "http://127.0.0.1:19800/device",
  "http://[::1]:19800/device",
])("accountBrowserURL accepts %s", (value) => {
  expect(accountBrowserURL(value)).toBe(new URL(value).href)
})

test.each([
  "file:///etc/passwd",
  "ms-msdt:/id PCWDiagnostic",
  "\\\\server\\share\\payload",
  "https://example.com/\x00evil",
  "https://example.com/line\nbreak",
  "https://user:pass@example.com/authorize",
  "http://evil.example/authorize",
  "http://192.168.1.10/authorize",
  "-a Calculator",
  " https://example.com/authorize",
  "https://example.com/authorize ",
  "javascript:alert(1)",
])("accountBrowserURL rejects %j", (value) => {
  expect(() => accountBrowserURL(value)).toThrow(AccountError)
})

test("openAccountBrowser and openWindowsBrowser reject before any OS launch", async () => {
  await expect(openAccountBrowser("file:///etc/passwd")).rejects.toThrow(AccountError)
  const calls: string[] = []
  expect(() =>
    openWindowsBrowser("ms-msdt:/id PCWDiagnostic", {
      initialize: () => (calls.push("init"), 0),
      execute: () => (calls.push("exec"), 42n),
      uninitialize: () => void calls.push("uninit"),
    }),
  ).toThrow(AccountError)
  expect(calls).toEqual([])
})

test("development overrides accept loopback endpoints on private ports", () => {
  expect(gatewayBaseURL("development", { KILO_CLI_UTS_DEV_GATEWAY: "http://127.0.0.1:19310/api/v1" })).toBe(
    "http://127.0.0.1:19310/api/v1",
  )
  expect(gatewayBaseURL("development", { KILO_CLI_UTS_DEV_GATEWAY: "http://[::1]:19310/api/v1" })).toBe(
    "http://[::1]:19310/api/v1",
  )
  expect(gatewayBaseURL("development", {})).toBe("http://localhost:3010/api/v1")
  expect(gatewayBaseURL("production", { KILO_CLI_UTS_DEV_GATEWAY: "http://127.0.0.1:19310/api/v1" })).toBe(
    "https://ai-gateway.kilo.ai/api/v1",
  )
})

test("development overrides normalize trailing slashes to the canonical base", () => {
  expect(gatewayBaseURL("development", { KILO_CLI_UTS_DEV_GATEWAY: "http://127.0.0.1:19310/api/v1/" })).toBe(
    "http://127.0.0.1:19310/api/v1",
  )
  expect(gatewayBaseURL("development", { KILO_CLI_UTS_DEV_GATEWAY: "http://localhost:19310/api/v1///" })).toBe(
    "http://localhost:19310/api/v1",
  )
})

test.each([
  "https://evil.example/api/v1",
  "http://evil.example/api/v1",
  "https://localhost:19310/api/v1",
  "http://192.168.1.10:19310/api/v1",
  "not a url",
  "http://user:pass@127.0.0.1:19310/api/v1",
  "http://127.0.0.1:19310/api/v1?next=https://evil.example",
  "http://127.0.0.1:19310/api/v1#fragment",
  " http://127.0.0.1:19310/api/v1",
  "http://127.0.0.1:19310/api/v1 ",
  "http://127.0.0.1:19310/api/v1\x07",
  "http://127.0.0.1:19310/",
  "http://127.0.0.1:19310/api/v2",
  "http://127.0.0.1:19310/models",
])("development overrides reject endpoint %j", (value) => {
  expect(() => gatewayBaseURL("development", { KILO_CLI_UTS_DEV_GATEWAY: value })).toThrow(AccountError)
})
