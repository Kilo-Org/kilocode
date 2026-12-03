---
"kilo-code": minor
"@kilocode/cli": minor
"@kilocode/sdk": minor
"@kilocode/kilo-gateway": minor
---

Remove autocomplete, because Mistral is retiring Codestral, its only model, on December 31. Inline suggestions, chat ghost text, the Autocomplete settings tab and the `kilo-code.new.autocomplete.*` settings are gone. The SDK no longer has `client.kilo.fim`, and `@kilocode/kilo-gateway` no longer exports `./autocomplete` or `./fim`.
