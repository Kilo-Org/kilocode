---
"@kilocode/cli": patch
---

Fix GPT-6 requests failing on OpenAI-compatible proxies such as LiteLLM that reject `max_tokens`.
