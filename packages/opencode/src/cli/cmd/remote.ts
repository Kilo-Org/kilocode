// kilocode_change - new file
import { cmd } from "./cmd"
import { buildInstanceAdvertisement } from "@/kilo-sessions/instance-advertisement"
import { Bus } from "@/bus"
import type { Argv } from "yargs"

// Re-export so existing unit tests that import from this module keep working.
export { buildInstanceAdvertisement }

function remoteOptions(yargs: Argv) {
  return yargs.option("tenant", {
    type: "string",
    describe: "Share only sessions belonging to this organization ID or personal",
  })
}

// Keep the top-level import graph light: this module is registered eagerly at CLI
// startup, so implementation dependencies are imported inside the handler (same
// deferral pattern as upstream opencode#30453).
export const RemoteCommand = cmd({
  command: "remote",
  describe: "enable remote connection for real-time session relay",
  builder: remoteOptions,
  handler: async ({ tenant }) => {
    const { bootstrap } = await import("../bootstrap")
    const { KiloSessions } = await import("@/kilo-sessions/kilo-sessions")
    const { context } = await import("@/project/instance-context")
    const { InstanceRuntime } = await import("@/project/instance-runtime")
    const { Instance } = await import("@/kilocode/instance")
    if (tenant !== undefined) {
      const { openTenantRoster } = await import("@/kilocode/account/tenant-roster")
      const { openUrl } = await import("@opencode-ai/core/open")
      const selection = await openTenantRoster(
        tenant,
        ({ url }) => console.error("Open to authorize Kilo roster: " + url),
        openUrl,
      )
      KiloSessions.selectRemoteRoster(selection)
    }
    await bootstrap(process.cwd(), async () => {
      // kilocode_change - K1 W1: advertise this instance on the relay
      // heartbeat so the cloud side can show it as a spawn-capable instance.
      // The process-wide `KILO_REMOTE_ATTACH_SESSION` guard was removed in K1
      // (in-process sessions only; no spawned children), so this is always
      // advertised for the explicit `kilo remote` command path.
      // enableRemote() also ensures a default advertisement; this explicit call
      // remains a legitimate replace (or no-op when identical) per the contract.
      KiloSessions.setInstanceAdvertisement(buildInstanceAdvertisement(Instance.directory, "remote"))

      await KiloSessions.enableRemote()
      console.log("Remote connection enabled.")

      const abort = new AbortController()
      // A process signal listener runs outside the AsyncLocalStorage scope that
      // bootstrap() opens, so `Instance.current` / `context.use()` called from
      // the handler would throw NotFound and surface as an unhandled-rejection
      // trace on Ctrl-C. Capture the live instance context here and restore it
      // around the teardown.
      const instance = context.use()
      const log = (await import("@opencode-ai/core/util/log")).Log.create({ service: "remote" })
      const shutdown = async () => {
        try {
          await context.provide(instance, async () => {
            KiloSessions.disableRemote("shutdown")
            await InstanceRuntime.disposeInstance(instance)
          })
        } catch (err) {
          log.warn("remote shutdown failed", { err })
        } finally {
          abort.abort()
        }
      }
      process.on("SIGTERM", shutdown)
      process.on("SIGINT", shutdown)
      process.on("SIGHUP", shutdown)
      const unsubscribe = Bus.subscribe(KiloSessions.Event.RemoteStatusChanged, ({ properties }) => {
        if (properties.notice) console.error(properties.notice)
        if (!properties.enabled && properties.notice) void shutdown()
      })
      try {
        const { promise, resolve } = Promise.withResolvers<void>()
        abort.signal.addEventListener("abort", () => resolve(), { once: true })
        await promise
      } finally {
        unsubscribe()
        process.off("SIGTERM", shutdown)
        process.off("SIGINT", shutdown)
        process.off("SIGHUP", shutdown)
      }
    })
  },
})
