## Pi activity in Agent Manager

In an Agent Manager terminal, start Pi with `pi -e /path/to/pi-activity.js`, using the `pi-activity.js` next to this file in the Kilo extension's `assets/terminal-agents` directory. This is opt-in and does not change your Pi configuration. Use a Pi version with the `ui_prompt_start` and `ui_prompt_end` extension events for input and approval status.

Pi reports and screen-based detection are enabled in local and dev builds. For other builds, set `experimental.terminal_agent_activity` to `true` in `kilo2.json` and open a new terminal.

Kilo reports activity automatically. Without the Pi extension, Agent Manager can recognize some working and waiting screens from foreground Pi, Claude Code, Codex, Kilo and OpenCode on macOS and Linux. It does not interpret ordinary terminal output as agent activity. Other platforms use explicit reports only.
