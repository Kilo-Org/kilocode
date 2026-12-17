---
"@kilocode/cli": minor
---

Add the Kilo Gateway routing layer: named routing tiers (`kilo-auto/free`, `kilo-auth-bot`, `kilo-pro`, `media`) with hourly/daily windows, cooldowns, and per-session budgets; a circuit breaker that isolates failing providers and honours `Retry-After`; speculative racing that keeps the first free provider to respond and cancels the rest; and canary probes that detect silent model downgrades. Drive it from the terminal with `kilo gateway status`, `allow`, `canary`, `provider`, and `reset`.
