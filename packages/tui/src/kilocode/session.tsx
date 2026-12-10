// Kilo's commands for the current session: `/copy-session`, `/sandbox` with its prompt footer indicator, and the
// session recap banner. They share one builtin so the Kilo builtins take one row in the Plugins dialog.
import { Plugin } from "@opencode/plugin/tui"
import { copySession } from "./copy-session"
import { recap } from "./recap"
import { sandbox } from "./sandbox"
import { cloudSessionPicker } from "./cloud-session-picker"

export default Plugin.define({
  id: "kilocode.session",
  setup(context) {
    copySession(context)
    sandbox(context)
    if (process.env.OPENCODE_APP_DIR_NAME === "kilo2") cloudSessionPicker(context)
    return recap(context)
  },
})
