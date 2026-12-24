---
"@kilocode/cli": minor
"@kilocode/kilo-gateway": minor
---

Add an **Auto** reasoning effort option for models that expose effort levels. Auto clears any forced effort, including provider base defaults such as gpt-5 (medium) and gemini-3 (high), so the provider and model choose how much to think. For Claude models that require adaptive thinking (native Anthropic, Google Vertex, Amazon Bedrock, and SAP gateways), Auto keeps the adaptive flag, including its display setting, and removes only the effort. The option is offered for Kilo Gateway models, custom-provider fallback efforts, and models.dev heuristic or reasoning-option variants, and can be removed through provider config like any other variant. Kilo Gateway Anthropic requests send `thinking: disabled` only for an explicit reasoning-off variant and `adaptive` for reasoning-on variants; when reasoning is unset (such as Auto), the thinking setting is omitted so the provider decides.
