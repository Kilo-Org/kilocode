import { expect, test } from "bun:test"
import { rejects } from "node:assert/strict"
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileCredentials } from "../../src/kilocode/account/file"
import { selectPolicyOrganization, type LocalAccount } from "../../src/kilocode/account/local"
import { withAccountStore } from "../../src/kilocode/account/store"
import { client, type AccountClient, type PolicyGrant } from "../../src/kilocode/account/uts"

const env = "development"
const issuer = "http://localhost:8800"
const profileScope = "kilo-api:profile.read"
const policyScope = "kilo-api:permission-policy.read"
const sub = "switch-subject"
const sid = randomUUID()
const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
  .privateKey.export({ type: "pkcs8", format: "der" })
  .toString("base64url")
const refreshOf = (id: string) =>
  "kilo_rt_" + Buffer.from(id.replaceAll("-", ""), "hex").toString("base64url") + randomBytes(32).toString("base64url")
const grant = { sub, sid, key, refresh: refreshOf(sid) }

function tokens(claims: { scope: string; sid?: string; org?: string }) {
  const access =
    "eyJ9." +
    Buffer.from(
      JSON.stringify({
        iss: issuer,
        env,
        client_id: "kilo-cli",
        sub,
        sid,
        aud: "kilo-api",
        exp: Math.floor(Date.now() / 1000) + 600,
        ...claims,
      }),
    ).toString("base64url") +
    ".c2ln"
  const standard = { access_token: access, expires_in: 600, token_type: "Bearer", scope: claims.scope }
  return Response.json({ ...standard, issued_tokens: [{ ...standard, audience: "kilo-api" }] })
}

type Silent = "issued" | "interaction_required" | "access_denied"

/**
 * An issuer whose silent organization mint answers `silent`, with a counted stand-in for browser consent. Organization
 * grants it issues through consent are dedicated grants with their own session.
 */
async function account(silent: Silent) {
  const root = await mkdtemp(join(tmpdir(), "kilo-org-switch-"))
  const dir = join(root, "store")
  const counts = { silent: 0, consent: 0, revoke: 0 }
  const issued = new Map<string, PolicyGrant>()
  // Dedicated grants the issuer now refuses, as when organization SSO must be completed again.
  const refused = new Set<string>()
  const real = client(env, async (url, init) => {
    const request = new Request(url, init)
    const form = new URLSearchParams(await request.text())
    const path = new URL(request.url).pathname
    if (path === "/introspect")
      return Response.json({
        active: true,
        iss: issuer,
        client_id: "kilo-cli",
        token_type: "refresh_token",
        scope: profileScope,
        sub,
        sid,
        exp: Math.floor(Date.now() / 1000) + 600,
      })
    if (path === "/revoke") {
      counts.revoke++
      return new Response(null, { status: 200 })
    }
    expect(path).toBe("/token")
    expect(form.get("grant_type")).toBe("refresh_token")
    const org = form.get("org") ?? undefined
    const scope = form.get("scope") ?? ""
    if (scope === profileScope) return tokens({ scope })
    expect(scope).toBe(policyScope)
    const dedicated = [...issued.values()].find((policy) => policy.refresh === form.get("refresh_token"))
    if (dedicated && refused.has(dedicated.sid))
      return Response.json({ error: "interaction_required" }, { status: 400 })
    if (dedicated) return tokens({ scope, sid: dedicated.sid, org: dedicated.org })
    expect(form.get("refresh_token")).toBe(grant.refresh)
    counts.silent++
    if (silent === "issued") return tokens({ scope, org })
    return Response.json({ error: silent }, { status: 400 })
  })
  const oauth: AccountClient = {
    ...real,
    async acquirePolicy(org, owner, _display, _open, _signal, receive) {
      counts.consent++
      const id = randomUUID()
      const policy = { ...owner, org, sid: id, refresh: refreshOf(id) }
      issued.set(org, policy)
      await receive(policy, true)
      return policy
    },
  }
  const run: LocalAccount = (use) => withAccountStore(dir, env, (store) => use(store, oauth), fileCredentials(dir))
  await run(async (store) => {
    store.verify(sub)
    await store.write({ phase: "active", grant })
  })
  const select = (org: string | null) =>
    selectPolicyOrganization(
      run,
      org,
      () => {},
      async () => {
        throw new Error("The organization switch opened a browser")
      },
      AbortSignal.timeout(5_000),
    )
  const active = () =>
    run(async (store) => {
      const record = await store.read()
      if (record?.phase !== "active") throw new Error("The fixture account is not active")
      return record
    })
  return {
    root,
    counts,
    issued,
    refused,
    select,
    active,
    [Symbol.asyncDispose]: () => rm(root, { recursive: true, force: true }),
  }
}

test("a silent organization mint selects the organization with no browser and no extra grant", async () => {
  await using fixture = await account("issued")
  const org = randomUUID()
  const selected = await fixture.select(org)
  expect(selected.policy).toEqual({ ...grant, org })
  expect((await fixture.active()).policy).toEqual({ ...grant, org })
  expect(fixture.counts).toEqual({ silent: 1, consent: 0, revoke: 0 })

  // Leaving the organization never journals the account grant for revocation.
  await fixture.select(null)
  expect((await fixture.active()).policy).toBeUndefined()
  expect(fixture.counts).toEqual({ silent: 1, consent: 0, revoke: 0 })
})

test("an organization that requires interaction falls back to explicit consent", async () => {
  await using fixture = await account("interaction_required")
  const org = randomUUID()
  const selected = await fixture.select(org)
  expect(selected.policy).toEqual(fixture.issued.get(org))
  expect(fixture.counts).toEqual({ silent: 1, consent: 1, revoke: 0 })
})

test("a denied silent mint ends the switch without consent or a retry", async () => {
  await using fixture = await account("access_denied")
  await rejects(fixture.select(randomUUID()), { reason: "denied" })
  expect((await fixture.active()).policy).toBeUndefined()
  expect(fixture.counts).toEqual({ silent: 1, consent: 0, revoke: 0 })
})

test("returning to an organization reuses its cached grant instead of asking for consent again", async () => {
  await using fixture = await account("interaction_required")
  const first = randomUUID()
  const second = randomUUID()
  await fixture.select(first)
  const grantA = fixture.issued.get(first)
  expect(fixture.counts).toEqual({ silent: 1, consent: 1, revoke: 0 })

  await fixture.select(null)
  await fixture.select(first)
  expect((await fixture.active()).policy).toEqual(grantA)
  expect(fixture.counts).toEqual({ silent: 1, consent: 1, revoke: 0 })

  // Moving between two organizations keeps both grants; neither is revoked or re-consented.
  await fixture.select(second)
  await fixture.select(first)
  expect((await fixture.active()).policy).toEqual(grantA)
  expect(fixture.counts).toEqual({ silent: 2, consent: 2, revoke: 0 })
})

test("a cached grant the issuer refuses is evicted and the switch falls back to consent", async () => {
  await using fixture = await account("interaction_required")
  const org = randomUUID()
  await fixture.select(org)
  const stale = fixture.issued.get(org)
  if (!stale) throw new Error("Missing the first organization grant")
  await fixture.select(null)

  fixture.refused.add(stale.sid)
  await fixture.select(org)
  const renewed = fixture.issued.get(org)
  expect(renewed?.sid).not.toBe(stale.sid)
  expect((await fixture.active()).policy).toEqual(renewed)
  // The evicted grant is no longer kept for a return, so the selection sweep revokes it.
  expect(fixture.counts).toEqual({ silent: 2, consent: 2, revoke: 1 })
})
