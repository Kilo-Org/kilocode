import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { organizationID, prepareWorkspace, secondOrganizationID, startManagedPolicyFixture } from "../src/managed-policy/fixture"
import type { FixtureOptions } from "../src/managed-policy/fixture"
import type { GaOrgKey } from "../src/managed-policy/ga"

export function gaOrganization(organization: GaOrgKey) {
  return organization === "primary" ? organizationID : secondOrganizationID
}

function layout(dir: string) {
  const root = join(dir, "project")
  const workspace = join(root, "workspace")
  prepareWorkspace(workspace, root)
  return { home: join(dir, "home"), root, workspace }
}

export function gaFixture(options: FixtureOptions = {}) {
  const dir = mkdtempSync(join(tmpdir(), "kilo-policy-ga-"))
  const paths = layout(dir)
  const fixture = startManagedPolicyFixture({ home: paths.home, workspace: paths.workspace, options })
  return {
    fixture,
    dispose() {
      fixture.stop()
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

export async function issueGaToken(fixture: ReturnType<typeof startManagedPolicyFixture>, org?: string) {
  const issuer = fixture.env.KILO_CLI_UTS_DEV_ISSUER
  const device = (await fetch(`${issuer}/device_authorization`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(org ? { org } : {}),
  }).then((response) => response.json())) as { device_code: string }
  return (await fetch(`${issuer}/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      device_code: device.device_code,
    }),
  }).then((response) => response.json())) as { access_token: string }
}

export async function fetchGaProfile(
  fixture: ReturnType<typeof startManagedPolicyFixture>,
  token: string,
) {
  const response = await fetch(`${fixture.serverBase}/api/profile?client_context=v1`, {
    headers: { authorization: `Bearer ${token}` },
  })
  return { response, body: (await response.json()) as Record<string, unknown> }
}

export async function fetchGaPolicy(
  fixture: ReturnType<typeof startManagedPolicyFixture>,
  token: string,
  organization: string,
  etag?: string,
) {
  const headers: Record<string, string> = { authorization: `Bearer ${token}` }
  if (etag !== undefined) headers["if-none-match"] = etag
  const response = await fetch(
    `${fixture.serverBase}/api/organizations/${organization}/policy/permission?os=linux`,
    { headers },
  )
  const text = response.status === 304 ? "" : await response.text()
  const body = text ? (JSON.parse(text) as Record<string, unknown>) : undefined
  return { response, body }
}
