import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { URL } from "node:url"
import { stripVTControlCharacters } from "node:util"
import type { BrowserContext, BrowserContextOptions } from "playwright-core"
import { BrowserProxy, type BrowserProxyHandle } from "./browser-proxy"
import { startBrowserProxyWorker } from "./browser-proxy-client"
import { identity } from "./browser-runtime"

const MAX_BODY = 32 * 1024
export const TIMEOUT = /ERR_CONNECTION_TIMED_OUT|ETIMEDOUT|Timeout \d+ms exceeded/i
export const MISSING = /Chrom(?:e|ium) distribution ("|')chrom(?:e|ium)(\1) is not found\b|Executable doesn't exist at\b/i

export class BrowserLaunchError extends Error {
  constructor(
    readonly missing: "chrome" | "chromium" | undefined,
    cause: unknown,
  ) {
    const detail = cause instanceof Error ? cause.message : String(cause)
    super(
      missing === "chrome"
        ? "Google Chrome was not found. Install Chrome or disable Use System Chrome in Kilo Settings > Experimental for the Integrated Browser to use an installed Playwright Chromium browser."
        : missing === "chromium"
          ? "A compatible Playwright Chromium browser was not found. Install one or enable Use System Chrome in Kilo Settings > Experimental for the Integrated Browser."
          : `The browser could not start. ${detail}`,
      { cause },
    )
    this.name = "BrowserLaunchError"
  }
}

export class BrowserNavigationError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message)
    this.name = "BrowserNavigationError"
  }
}

export function unreachable(url?: string): string {
  return `Cannot connect to ${url ?? "the local application"}. Make sure the local server is running.`
}

export function diagnostic(error: unknown, url?: string): string {
  const text = stripVTControlCharacters(error instanceof Error ? error.message : String(error))
  const launch = error instanceof BrowserLaunchError
  if (!launch && /ERR_CONNECTION_REFUSED|ECONNREFUSED/i.test(text)) return unreachable(url)
  if (!launch && TIMEOUT.test(text)) {
    return url && URL.parse(url)?.protocol === "https:"
      ? "The website did not respond in time. Check the URL and network connection, then try again."
      : "The local application did not respond in time. Check the server and try again."
  }
  if (!launch && /Target page, context or browser has been closed|Browser has been closed/i.test(text)) {
    return "The browser session was closed. Reopen the browser and try again."
  }
  return text
    .split(/\n\s*Call log:/i)[0]
    .replace(/^page\.(?:goto|reload):\s*/i, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 500)
}

export function reservePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      if (!address || typeof address === "string") {
        server.close(() => reject(new Error("Browser developer tools did not receive a local port")))
        return
      }
      server.close((error) => {
        if (error) return reject(error)
        resolve(address.port)
      })
    })
  })
}

export function writeJson(res: ServerResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value)
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(body) })
  res.end(body)
}

export function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on("data", (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_BODY) {
        reject(new Error("Request body is too large"))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")))
    req.on("error", reject)
  })
}

export interface BrowserContextFactory {
  debugging?: number
  version?: () => string
  newContext(options: BrowserContextOptions): Promise<BrowserContext>
  close(): Promise<void>
  isConnected?(): boolean
  on?(event: "disconnected", listener: () => void): unknown
}

export async function openBrowserPage(
  browser: BrowserContextFactory,
  url: URL,
  options: {
    colorScheme: "dark" | "light"
    proxyWorker?: boolean
    proxies: Set<BrowserProxyHandle>
    available: () => void
    log: (...args: unknown[]) => void
  },
) {
  const failure = new AbortController()
  const proxy = options.proxyWorker
    ? await startBrowserProxyWorker(() => failure.abort(new Error("Browser proxy stopped unexpectedly.")))
    : await BrowserProxy.start(url.protocol === "http:" ? url : "public")
  options.proxies.add(proxy)
  let context: BrowserContext | undefined
  try {
    options.available()
    const version = browser.version?.()
    const id = version ? identity(version) : undefined
    context = await browser.newContext({
      ...(id ? { userAgent: id.userAgent } : {}),
      serviceWorkers: "block",
      viewport: { width: 1280, height: 720 },
      deviceScaleFactor: 2,
      colorScheme: options.colorScheme,
      proxy: proxy.proxy,
      ignoreHTTPSErrors: false,
      acceptDownloads: false,
    })
    failure.signal.throwIfAborted()
    const page = await context.newPage()
    failure.signal.throwIfAborted()
    const session = await (async () => {
      if (!id || typeof context.newCDPSession !== "function") return undefined
      const session = await context.newCDPSession(page).catch((error: unknown) => {
        options.log("Browser identity session failed", error)
        return undefined
      })
      if (!session) return undefined
      try {
        await session.send("Emulation.setUserAgentOverride", {
          userAgent: id.userAgent,
          platform: id.platform,
          userAgentMetadata: id.userAgentMetadata,
        })
        return session
      } catch (error) {
        await session.detach().catch(() => undefined)
        options.log("Browser identity override failed", error)
        return undefined
      }
    })()
    failure.signal.throwIfAborted()
    return { context, page, proxy, failure: failure.signal, identity: session }
  } catch (error) {
    await proxy.close()
    options.proxies.delete(proxy)
    await context?.close().catch((cause: unknown) => options.log("Browser context close failed", cause))
    throw error
  }
}
