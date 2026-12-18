---
"@kilocode/core": patch
---

Add a CloudWise MaaS provider plugin. CloudWise is an OpenAI-compatible gateway whose catalog is already published on models.dev, so it reaches the catalog through the generic `@ai-sdk/openai-compatible` path. The plugin only names the provider and applies the usual Kilo attribution headers, gated on the `cloudwise` provider ID and the `https://api-us.cloudwise.ai/api/v1` endpoint so custom providers on another host stay untouched.
