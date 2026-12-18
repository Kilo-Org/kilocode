// Load with `pi -e /path/to/pi-activity.js`. Does not modify Pi's configuration.
export default function activate(pi) {
  if (process.env.KILO_TERMINAL_ACTIVITY !== "1" || !process.stdout.isTTY) return

  let running = false
  let waiting = false
  let timer
  const report = () => {
    const state = waiting ? "waiting" : running ? "busy" : "idle"
    process.stdout.write(`\x1b]777;pi;activity;1;${state};${Date.now()}\x07`)
  }
  pi.on("session_start", () => {
    report()
    timer ??= setInterval(report, 5_000).unref()
  })
  pi.on("agent_start", () => {
    running = true
    report()
  })
  pi.on("ui_prompt_start", () => {
    waiting = true
    report()
  })
  pi.on("ui_prompt_end", () => {
    waiting = false
    report()
  })
  pi.on("agent_end", () => {
    running = false
    report()
  })
  pi.on("session_shutdown", () => {
    clearInterval(timer)
    timer = undefined
    running = false
    waiting = false
    report()
  })
}
