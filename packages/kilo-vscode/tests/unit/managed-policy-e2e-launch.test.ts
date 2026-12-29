import { describe, expect, it } from "bun:test"
import { cdpUrl, installArgs, launchArgs } from "../../tests/managed-policy-e2e/launch"

describe("VS Code managed-policy launch arguments", () => {
  const input = {
    workspace: "/tmp/workspace",
    userData: "/tmp/user-data",
    extensions: "/tmp/extensions",
    debug: 9229,
  }

  it("preserves the existing native launch flags and ordering", () => {
    const args = launchArgs(input)
    expect(args).toEqual([
      "/tmp/workspace",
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
      "--user-data-dir=/tmp/user-data",
      "--extensions-dir=/tmp/extensions",
      "--remote-debugging-port=9229",
    ])
  })

  it("adds headless-safe flags for container runs", () => {
    const args = launchArgs({ ...input, headless: true })
    expect(args.slice(0, 14)).toEqual(launchArgs(input))
    expect(args.slice(14)).toEqual([
      "--disable-gpu",
      "--no-sandbox",
      "--disable-dev-shm-usage",
      "--remote-debugging-address=127.0.0.1",
    ])
    expect(launchArgs(input)).not.toContain("--no-sandbox")
    expect(launchArgs(input)).not.toContain("--remote-debugging-address=127.0.0.1")
  })

  it("builds VS Code CLI install arguments for isolated directories", () => {
    expect(
      installArgs({
        vsix: "/artifacts/kilo-code-managed-policy.vsix",
        extensions: "/tmp/extensions",
        userData: "/tmp/install-data",
      }),
    ).toEqual([
      "--install-extension",
      "/artifacts/kilo-code-managed-policy.vsix",
      "--force",
      "--extensions-dir=/tmp/extensions",
      "--user-data-dir=/tmp/install-data",
    ])
  })

  it("connects CDP over loopback only", () => {
    expect(cdpUrl(9229)).toBe("http://127.0.0.1:9229")
  })
})
