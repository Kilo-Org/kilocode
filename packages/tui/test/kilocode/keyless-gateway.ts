export function keylessGateway() {
  const previous = process.env.OPENCODE_TUI_KEYLESS_PROVIDER
  process.env.OPENCODE_TUI_KEYLESS_PROVIDER = "kilo"
  return {
    [Symbol.dispose]() {
      if (previous === undefined) delete process.env.OPENCODE_TUI_KEYLESS_PROVIDER
      else process.env.OPENCODE_TUI_KEYLESS_PROVIDER = previous
    },
  }
}
