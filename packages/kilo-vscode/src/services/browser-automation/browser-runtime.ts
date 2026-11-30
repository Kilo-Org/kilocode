import type { LaunchOptions } from "playwright-core"

export function brokerOptions(
  system: boolean,
  port: number | undefined,
  proxy: NonNullable<LaunchOptions["proxy"]>,
): LaunchOptions {
  const base = options(system, port)
  return {
    ...base,
    proxy,
    ignoreDefaultArgs: ["--disable-popup-blocking", ...(port ? ["--disable-extensions"] : [])],
    args: [
      ...(base.args ?? []).filter((arg) => arg !== "--no-proxy-server"),
      "--force-device-scale-factor=2",
      "--disable-quic",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
      "--webrtc-ip-handling-policy=disable_non_proxied_udp",
      "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
      ...(port ? ["--enable-unsafe-extension-debugging"] : []),
    ],
  }
}

export function options(
  system: boolean,
  port?: number,
  env: Record<string, string | undefined> = process.env,
): LaunchOptions {
  return {
    chromiumSandbox: true,
    headless: true,
    env: Object.fromEntries(
      Object.entries(env).filter(
        ([key, value]) =>
          typeof value === "string" &&
          !/proxy/i.test(key) &&
          !/(TOKEN|SECRET|PASSWORD|CREDENTIAL|AUTH|API[_-]?KEY|ACCESS[_-]?KEY|PRIVATE[_-]?KEY)(_|$)/i.test(key),
      ),
    ),
    args: [
      "--no-proxy-server",
      // The Integrated Browser is a user-facing browser, not a test runner. Playwright's
      // CDP attachment otherwise exposes the automation marker that bot checks reject.
      "--disable-blink-features=AutomationControlled",
      ...(port ? ["--remote-debugging-address=127.0.0.1", `--remote-debugging-port=${port}`] : []),
    ],
    ...(system ? { channel: "chrome" } : {}),
  }
}

/**
 * Browser identity for the user-facing Integrated Browser.
 *
 * Playwright reports `HeadlessChrome/<major>` and drives the page through CDP,
 * which makes the integrated browser look like a test runner to sites that
 * gate on the user agent or client hints. Keep the installed browser version
 * but present the same Chrome identity a normal window sends. The returned
 * metadata is applied through CDP, because a context user agent alone leaves
 * `Sec-CH-UA` and `navigator.userAgentData` on the headless shell.
 */
export function identity(version: string, platform = process.platform, arch = process.arch) {
  const major = version.split(".")[0] || version
  const system =
    platform === "darwin"
      ? { ua: "Macintosh; Intel Mac OS X 10_15_7", token: "MacIntel", name: "macOS", version: "15.0.0" }
      : platform === "win32"
        ? { ua: "Windows NT 10.0; Win64; x64", token: "Win32", name: "Windows", version: "10.0.0" }
        : arch === "arm64"
          ? { ua: "X11; Linux aarch64", token: "Linux aarch64", name: "Linux", version: "" }
          : { ua: "X11; Linux x86_64", token: "Linux x86_64", name: "Linux", version: "" }
  const architecture = arch === "arm64" ? "arm" : "x86"
  return {
    userAgent: `Mozilla/5.0 (${system.ua}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`,
    platform: system.token,
    userAgentMetadata: {
      brands: [
        { brand: "Not.A/Brand", version: "99" },
        { brand: "Chromium", version: major },
        { brand: "Google Chrome", version: major },
      ],
      fullVersionList: [
        { brand: "Not.A/Brand", version: "99.0.0.0" },
        { brand: "Chromium", version },
        { brand: "Google Chrome", version },
      ],
      fullVersion: version,
      platform: system.name,
      platformVersion: system.version,
      architecture,
      model: "",
      mobile: false,
      bitness: "64",
      wow64: false,
    },
  }
}

export function userAgent(version: string, platform = process.platform, arch = process.arch): string {
  return identity(version, platform, arch).userAgent
}
