import { expect, test } from "bun:test"
import { loginFlow } from "../src/account/browser"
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

test.each([
  "https://evil.example/api/v1",
  "http://evil.example/api/v1",
  "https://localhost:19310/api/v1",
  "http://192.168.1.10:19310/api/v1",
  "not a url",
])("development overrides reject non-loopback endpoint %s", (value) => {
  expect(() => gatewayBaseURL("development", { KILO_CLI_UTS_DEV_GATEWAY: value })).toThrow(AccountError)
})
