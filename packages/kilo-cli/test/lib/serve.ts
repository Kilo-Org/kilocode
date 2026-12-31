// Starts the Kilo host's `serve --stdio` as a child process on a throwaway machine (./v1-machine), the way VS Code
// starts it, with every Kilo, OpenCode and XDG variable of this process dropped. Nothing here reaches a real Kilo folder.
import { fixture } from "@kilocode/gateway-core/testing"
import { mkdir } from "node:fs/promises"
import path from "node:path"

type Box = {
  readonly root: string
  readonly home: string
  readonly paths: { readonly data: string; readonly config: string; readonly state: string }
}

const password = "secret"

export function inheritedEnv(env: NodeJS.ProcessEnv) {
  return Object.fromEntries(Object.entries(env).filter(([key]) => !/^(XDG|OPENCODE|KILO2?|KILOCODE)_/i.test(key)))
}

/**
 * The environment of a Kilo process on `box`: its XDG folders and home, a fixture Kilo backend, the server password, and
 * none of this process's Kilo, OpenCode or XDG variables. Dispose the backend when done.
 */
export async function machineEnv(box: Box, extra: Record<string, string> = {}) {
  const backend = fixture()
  const tmp = path.join(box.root, "tmp")
  await mkdir(tmp, { recursive: true })
  const env = {
    ...inheritedEnv(process.env),
    HOME: box.home,
    USERPROFILE: box.home,
    TMPDIR: tmp,
    TEMP: tmp,
    TMP: tmp,
    XDG_DATA_HOME: path.dirname(box.paths.data),
    XDG_CONFIG_HOME: path.dirname(box.paths.config),
    XDG_STATE_HOME: path.dirname(box.paths.state),
    XDG_CACHE_HOME: path.join(box.root, "cache"),
    KILO_DISABLE_CHANNEL_DB: "1",
    KILO_API_URL: backend.url,
    OPENCODE_DISABLE_AUTOUPDATE: "1",
    OPENCODE_SERVER_PASSWORD: password,
    ...extra,
  }
  return { env, backend }
}

export async function serveStdio(box: Box, extra: Record<string, string> = {}) {
  const { env, backend } = await machineEnv(box, extra)
  const child = Bun.spawn([process.execPath, path.join(import.meta.dir, "../../src/index.ts"), "serve", "--stdio"], {
    cwd: path.join(import.meta.dir, "../.."),
    env,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  })
  const reader = child.stdout.getReader()
  const text = { value: "" }
  while (!text.value.includes("\n")) {
    const chunk = await reader.read()
    if (chunk.done) {
      backend[Symbol.dispose]()
      throw new Error(`the server ended early: ${await new Response(child.stderr).text()}`)
    }
    text.value += new TextDecoder().decode(chunk.value)
  }
  reader.releaseLock()
  const url = (JSON.parse(text.value.slice(0, text.value.indexOf("\n"))) as { url: string }).url
  const authorization = `Basic ${btoa(`opencode:${password}`)}`
  const request = (method: string, pathname: string, body?: unknown, auth = true) =>
    fetch(new URL(pathname, url), {
      method,
      headers: {
        ...(auth ? { authorization } : {}),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    })
  return {
    url,
    child,
    request,
    async [Symbol.asyncDispose]() {
      child.stdin.end()
      await child.exited
      backend[Symbol.dispose]()
    },
  }
}
