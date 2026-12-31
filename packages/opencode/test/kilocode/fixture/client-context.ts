export const profilePath = "/api/profile?client_context=v1"

export function profile(id: string, organizations: { id: string; managed: boolean }[] = []) {
  return Response.json({
    user: { id, email: "member@example.test" },
    hasPersonalAccount: true,
    organizations: organizations.map(({ id }) => ({ id, name: "Fixture organization", role: "member" })),
    clientContext: { status: "available", lockedOrganizationId: null, organizations },
  })
}
