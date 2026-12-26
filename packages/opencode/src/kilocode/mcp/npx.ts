// Bun can launch the npx shim with a bare argv[0] on Windows. In that case
// %~dp0 points at the workspace and the shim looks for npm in the wrong place.
// Let the SDK handle arguments and escaping as usual, including for custom shims.
export function resolveNpx(command: string, env?: Record<string, string>) {
  if (process.platform !== "win32" || !/^npx(?:\.cmd)?$/i.test(command)) return command
  return Bun.which(command, { PATH: env?.PATH ?? env?.Path ?? process.env.PATH }) ?? command
}
