import { expect, spyOn, test } from "bun:test"
import * as child from "node:child_process"
import { invalidateClientContext } from "../../src/api/client-context.js"
import { authenticateWithDeviceAuthTUI } from "../../src/auth/device-auth-tui.js"

const locked = { id: "org-lock", name: "Locked" }
const other = { id: "org-other", name: "Other", role: "member" }
const enrollment = [
  { id: locked.id, managed: true },
  { id: other.id, managed: false },
]
const base = {
  user: { id: "account", email: "me@example.test" },
  organizations: [other],
  selectedOrganizationId: other.id,
  hasPersonalAccount: true,
}

test.each([
  { label: "available lock", status: 200, lock: "available", selected: locked.id },
  { label: "blocked lock", status: 200, lock: "access_blocked", selected: undefined },
  { label: "unlocked", status: 200, lock: null, selected: other.id },
  { label: "lock elsewhere", status: 200, context: "locked_elsewhere", selected: undefined },
  { label: "unknown", status: 200, context: "unavailable", selected: undefined },
  { label: "conflict", status: 409, selected: undefined },
  { label: "credential denial", status: 403, selected: undefined },
])("TUI sign-in keeps credentials and chooses only a safe default: $label", async (row) => {
  const token = `tui-token-${row.label.replaceAll(" ", "-")}`
  const fetcher = spyOn(globalThis, "fetch").mockImplementation(async (input, opts) => {
    const url = new URL(String(input))
    if (url.pathname === "/api/device-auth/codes") {
      return Response.json({ code: "ABCD", verificationUrl: "https://example.test/device", expiresIn: 600 })
    }
    if (url.pathname === "/api/device-auth/codes/ABCD") {
      return Response.json({ status: "approved", token, userEmail: base.user.email })
    }
    if (url.pathname !== "/api/profile" || url.search !== "?client_context=v1") throw new Error("unexpected request")
    expect(new Headers(opts?.headers).get("x-kilocode-organizationid")).toBeNull()
    if (row.status !== 200) return Response.json({ code: "ORGANIZATION_LOCK_CONFLICT" }, { status: row.status })
    return Response.json({
      ...base,
      clientContext: row.context
        ? { status: row.context }
        : {
            status: "available",
            organizations: enrollment,
            lockedOrganizationId: row.lock ? locked.id : null,
            ...(row.lock && { lockedOrganization: { name: locked.name, status: row.lock } }),
          },
    })
  })
  const open = spyOn(child, "execFile").mockImplementation(() => new child.ChildProcess())
  try {
    const auth = await authenticateWithDeviceAuthTUI()
    const result = await auth.callback()
    expect(result).toEqual({
      type: "success",
      provider: "kilo",
      access: token,
      refresh: token,
      expires: expect.any(Number),
      ...(row.selected && { accountId: row.selected }),
    })
    expect(open).toHaveBeenCalledTimes(1)
    expect(fetcher).toHaveBeenCalledTimes(row.context === "unavailable" ? 4 : 3)
  } finally {
    open.mockRestore()
    fetcher.mockRestore()
    invalidateClientContext(token)
  }
})
