import { SessionVisibility } from "@opencode-ai/schema/kilocode/session-visibility"

export { SessionVisibility }

export function showsDollars(value: SessionVisibility | undefined, now = Date.now()): boolean {
  return value?.status === "visible" && (value.expiresAt === undefined || now < value.expiresAt)
}
