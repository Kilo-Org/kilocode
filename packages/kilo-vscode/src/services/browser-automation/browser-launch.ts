import type { LaunchOptions } from "playwright-core"
import { BrowserLaunchError, MISSING, reservePort, type BrowserContextFactory } from "./browser-page"
import { BrowserProxy } from "./browser-proxy"
import { brokerOptions } from "./browser-runtime"

export interface BrowserLaunchOptions {
  log: (...args: unknown[]) => void
  launch?: (options: LaunchOptions) => Promise<BrowserContextFactory>
  useSystemChrome?: () => boolean
  fallback?: () => boolean
}

// Keep Playwright out of extension activation, including when the broker is listening for tool calls.
async function launch(options: LaunchOptions): Promise<BrowserContextFactory> {
  const { chromium } = await import("playwright-core")
  return chromium.launch(options)
}

export async function launchBrowser(opts: BrowserLaunchOptions, available: () => void) {
  let system = opts.useSystemChrome?.() !== false
  const start = opts.launch ?? launch
  let gateway: BrowserProxy | undefined
  try {
    const port = opts.launch ? undefined : await reservePort()
    gateway = await BrowserProxy.start("deny")
    available()
    const config = brokerOptions(system, port, gateway.proxy)
    const browser = await start(config).catch((error: unknown) => {
      const detail = error instanceof Error ? error.message : String(error)
      if (!system || !opts.fallback?.() || !MISSING.test(detail)) throw error
      system = false
      opts.log("Chrome is not installed in WSL. Trying Playwright Chromium.")
      return start({ ...config, channel: undefined })
    })
    return { browser, port, gateway }
  } catch (error) {
    await gateway?.close().catch((failure: unknown) => opts.log("Browser proxy close failed", failure))
    const detail = error instanceof Error ? error.message : String(error)
    const missing = MISSING.test(detail) ? (system ? "chrome" : "chromium") : undefined
    throw new BrowserLaunchError(missing, error)
  }
}
