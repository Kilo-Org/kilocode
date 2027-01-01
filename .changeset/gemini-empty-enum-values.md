---
"@kilocode/cli": patch
---

Fix Gemini requests rejected for MCP tool schemas that contain an empty-string enum value. The affected string branch is widened and the allowed values are kept in its description; tool calls are still validated against the original MCP schema.
