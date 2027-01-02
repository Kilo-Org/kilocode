// kilocode_change - new file
import { ConfigContentFile } from "../../../src/config/content-file"
import { KiloRpc } from "../../../src/kilocode/util/rpc"

KiloRpc.arm()
KiloRpc.listen({
  seedConfigContent(input: { path: string; text: string }) {
    ConfigContentFile.seed(input)
  },
  loaded(_input: undefined) {
    return {
      content: ConfigContentFile.consume(),
      env: process.env.KILO_CONFIG_CONTENT_FILE ?? null,
    }
  },
})
