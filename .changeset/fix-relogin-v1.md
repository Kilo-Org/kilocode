---
"@kilocode/cli": patch
"kilo-code": patch
---

Surface expired/revoked managed UTS sessions in VS Code ProfileView, clear inactive local grants before starting a new sign-in so re-login does not hit `already_signed_in`, and update CLI/TUI signed-out prompts to reference `kilo account login`.
