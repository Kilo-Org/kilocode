// kilocode_change - new file
import { KiloRpc } from "../../../../src/kilocode/util/rpc"

KiloRpc.arm()
KiloRpc.listen({
  // The pre-fix parent asks for the legacy listener here; leaving it pending keeps that path
  // alive instead of letting it reach the managed bind failure.
  server: () => new Promise(() => {}),
  managedAccountServer: () => {
    throw new Error("listen EADDRINUSE: address already in use 127.0.0.1:0")
  },
  shutdown: async () => {
    // Deliberately slow so a process exit that skips the awaited teardown is observable.
    await Bun.sleep(2_000)
    const marker = process.env["KILO_TEST_MANAGED_TEARDOWN"]
    if (marker) await Bun.write(marker, "shutdown\n")
    return true
  },
})
