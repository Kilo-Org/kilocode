// kilocode_change - new file
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

export function secretServiceTools() {
  const bin = mkdtempSync(join(tmpdir(), "kilo-uts-probe-fixture-"))
  writeFileSync(
    join(bin, "gdbus"),
    `#!/bin/sh\ncase "$*" in\n *ReadAlias*) printf "(objectpath '/org/freedesktop/secrets/collection/test',)\\n" ;;\n *) exit 1 ;;\nesac\n`,
    { mode: 0o700 },
  )
  writeFileSync(join(bin, "secret-tool"), "#!/bin/sh\nexit 1\n", { mode: 0o700 })
  return {
    env: { PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`, DBUS_SESSION_BUS_ADDRESS: "unix:path=/synthetic" },
    dispose: () => rmSync(bin, { recursive: true, force: true }),
  }
}
