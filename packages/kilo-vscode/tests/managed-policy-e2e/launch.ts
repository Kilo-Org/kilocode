export type LaunchInput = {
  workspace: string
  userData: string
  extensions: string
  debug: number
  headless?: boolean
}

export function launchArgs(input: LaunchInput): string[] {
  const args = [
    input.workspace,
    "--new-window",
    "--skip-welcome",
    "--skip-release-notes",
    "--disable-updates",
    "--disable-workspace-trust",
    "--force-disable-user-env",
    "--use-inmemory-secretstorage",
    "--use-mock-keychain",
    "--password-store=basic",
    "--locale=en",
    `--user-data-dir=${input.userData}`,
    `--extensions-dir=${input.extensions}`,
    `--remote-debugging-port=${input.debug}`,
  ]
  if (input.headless) {
    args.push("--disable-gpu", "--no-sandbox", "--disable-dev-shm-usage", "--remote-debugging-address=127.0.0.1")
  }
  return args
}

export function installArgs(input: { vsix: string; extensions: string; userData: string }): string[] {
  return [
    "--install-extension",
    input.vsix,
    "--force",
    `--extensions-dir=${input.extensions}`,
    `--user-data-dir=${input.userData}`,
  ]
}

export function cdpUrl(port: number): string {
  return `http://127.0.0.1:${port}`
}
