# permission

## GET /api/permission/request

Retrieve pending permission requests for a location.

Returns: `{ location: Location.PublicRef; data: Permission.Request[] }`

## Types

- `Location.PublicRef`: `{ directory: string }`
- `Permission.Approval`: `{ cause: "organization-policy" | "organization-manual" | "local"; revision?: number; capabilities: Permission.ApprovalCapabilities }`
- `Permission.ApprovalCapabilities`: `{ human: boolean; once: boolean; always: boolean; revalidate: boolean }`
- `Permission.Request`: `{ id: string; sessionID: string; action: string; resources: string[]; save?: string[]; metadata?: Record<string, unknown>; source?: Permission.Source; message?: string; approval?: Permission.Approval }`
- `Permission.Source`: `{ type: "tool"; messageID: string; id: string }`
