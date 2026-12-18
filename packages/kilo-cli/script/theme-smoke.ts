import { fixture } from "@kilocode/gateway-core/testing"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

if (import.meta.main) {
  if (process.argv.length > 3) throw new Error("Usage: bun script/theme-smoke.ts [compiled-binary-path]")
  await runThemeSmoke(process.argv[2])
}

export async function runThemeSmoke(executable?: string) {
  const repo = path.resolve(import.meta.dir, "../../..")
  const binary = executable && path.resolve(executable)
  const root = await mkdtemp(path.join(os.tmpdir(), "kilo-theme-smoke-"))
  using backend = fixture()

  try {
    await mkdir(path.join(root, "workspace"))
    for (const mode of ["dark", "light"] as const) {
      const profile = path.join(root, mode)
      await mkdir(profile)
      const state = { output: "", change: () => {} }
      const decoder = new TextDecoder()
      const terminal = new Bun.Terminal({
        cols: 120,
        rows: 40,
        data(terminal, data) {
          const text = decoder.decode(data, { stream: true })
          state.output = (state.output + text).slice(-200_000)
          if (text.includes("\x1b[6n")) terminal.write("\x1b[1;1R")
          if (text.includes("\x1b]11;?"))
            terminal.write(mode === "dark" ? "\x1b]11;rgb:0c0c/0a0a/0909\x07" : "\x1b]11;rgb:ffff/ffff/ffff\x07")
          state.change()
        },
      })
      const child = Bun.spawn(binary ? [binary, "--standalone"] : [process.execPath, "dev", "--standalone"], {
        cwd: binary ? path.join(root, "workspace") : repo,
        env: {
          ...Object.fromEntries(
            Object.entries(process.env).filter(([key]) =>
              /^(PATH|LANG|LC_ALL|TZ|SystemRoot|WINDIR|PATHEXT)$/.test(key),
            ),
          ),
          KILO_V2_PROFILE: profile,
          HOME: profile,
          OPENCODE_TEST_HOME: path.join(profile, "home"),
          XDG_CONFIG_HOME: path.join(profile, "config"),
          XDG_DATA_HOME: path.join(profile, "data"),
          XDG_STATE_HOME: path.join(profile, "state"),
          XDG_CACHE_HOME: path.join(profile, "cache"),
          INIT_CWD: path.join(root, "workspace"),
          KILO_API_URL: backend.url,
          KILO_DISABLE_AUTOUPDATE: "1",
          OPENCODE_DISABLE_AUTOUPDATE: "1",
          OPENCODE_CONFIG_CONTENT: JSON.stringify({ model: "kilo/kilo-auto/free", enabled_providers: ["kilo"] }),
          OPENCODE_CLI_CONFIG_CONTENT: JSON.stringify({ theme: { mode }, animations: false }),
          TERM: "xterm-256color",
          COLORTERM: "truecolor",
        },
        terminal,
        detached: true,
      })
      const until = async (label: string, predicate: (output: string) => boolean) => {
        const found = Promise.withResolvers<void>()
        const check = () => {
          if (predicate(state.output)) found.resolve()
        }
        state.change = check
        check()
        const timeout = setTimeout(
          () => found.reject(new Error(`Timed out waiting for ${label}\n${Bun.stripANSI(state.output)}`)),
          90_000,
        )
        try {
          await Promise.race([
            found.promise,
            child.exited.then((code) => {
              throw new Error(`CLI exited before ${label} (code ${code})`)
            }),
          ])
        } finally {
          clearTimeout(timeout)
          state.change = () => {}
        }
      }
      // `retry` for a key that is safe to repeat: a slow runner can drop it or paint after the wait started.
      const send = async (
        keys: string,
        label: string,
        predicate: (output: string) => boolean,
        retry = false,
      ) => {
        state.output = ""
        const found = until(label, predicate)
        terminal.write(keys)
        const again = retry ? setInterval(() => terminal.write(keys), 10_000) : undefined
        try {
          await found
        } finally {
          if (again) clearInterval(again)
        }
      }
      // A slow runner paints the slash list before it finishes filtering the typed command. Enter on an
      // unsettled list can pick another entry, so wait until the screen stops changing.
      const settle = async (quiet = 500, limit = 10_000) => {
        const start = Date.now()
        let last = state.output.length
        while (Date.now() - start < limit) {
          await Bun.sleep(quiet)
          if (state.output.length === last) return
          last = state.output.length
        }
      }
      try {
        await until(`default Kilo ${mode} home screen`, (output) => isKiloHome(output, mode))
        console.log(`PASS: ${binary ? "compiled" : "source"} default Kilo ${mode} home screen`)
        await send("/themes", "theme command", (output) => Bun.stripANSI(output).includes("Switch theme"))
        await settle()
        await send("\r", "theme picker", (output) => Bun.stripANSI(output).includes("Search themes"))
        await send("kilo", "current Kilo theme in search results", hasCurrentKiloRow)
        // Ctrl+U clears the picker search without closing it or confirming a theme.
        await send("\x15opencode", "OpenCode preview", (output) =>
          output.includes(mode === "dark" ? "\x1b[38;2;118;153;254m" : "\x1b[38;2;108;143;254m"),
        )
        // Escape cancels the preview and is safe to repeat when a slow runner drops or delays it.
        await send("\x1b", "Kilo restored on cancel", (output) => hasKiloPrompt(output, mode), true)
        console.log(`PASS: ${binary ? "compiled" : "source"} ${mode} picker, upstream preview and cancel`)
      } finally {
        try {
          terminal.write("\x03")
          await stopProcessGroup(child)
        } finally {
          terminal.close()
        }
      }
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

export function isKiloHome(output: string, mode: "light" | "dark") {
  return Bun.stripANSI(output).includes("ctrl+p commands") && hasKiloPrompt(output, mode)
}

export function hasCurrentKiloRow(output: string) {
  return /[●▪]\s*kilo(?:\s|$)/.test(Bun.stripANSI(output))
}

export function hasKiloPrompt(output: string, mode: "light" | "dark") {
  // The prompt paints theme.decrease(theme.background.raised.base), not the raw raised token.
  const background = mode === "dark" ? "36;32;31" : "222;222;221"
  return output.includes(`\x1b[48;2;${background}mAsk anything`)
}

export async function stopProcessGroup(child: Pick<Bun.Subprocess, "pid" | "exited" | "kill">) {
  await Promise.race([child.exited, Bun.sleep(2_000)])
  try {
    process.kill(-child.pid, "SIGKILL")
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "ESRCH") throw error
  }
  child.kill("SIGKILL")
  await Promise.race([child.exited, Bun.sleep(2_000)])
}
