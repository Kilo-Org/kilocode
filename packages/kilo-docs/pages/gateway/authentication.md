---
title: "Authentication"
description: "Learn how to authenticate with the Kilo AI Gateway using API keys, session tokens, and Bring Your Own Key (BYOK)."
---

# Authentication

The Kilo AI Gateway supports multiple authentication methods depending on your use case.

## API key authentication

The primary authentication method is a Bearer token passed in the `Authorization` header:

```bash
Authorization: Bearer <your_api_key>
```

API keys are JWT tokens tied to your Kilo account. See [how to get your API key](/docs/getting-started/setup-authentication#kilo-gateway-api-key) for step-by-step instructions.

### Using your API key

{% tabs %}
{% tab label="TypeScript" %}

```typescript
import { createOpenAI } from "@ai-sdk/openai"

const kilo = createOpenAI({
  baseURL: "https://ai-gateway.kilo.ai/api/v1",
  apiKey: process.env.KILO_API_KEY,
})
```

{% /tab %}
{% tab label="Python" %}

```python
from openai import OpenAI

client = OpenAI(
    api_key=os.getenv("KILO_API_KEY"),
    base_url="https://ai-gateway.kilo.ai/api/v1",
)
```

{% /tab %}
{% tab label="cURL" %}

```bash
curl -X POST "https://ai-gateway.kilo.ai/api/v1/chat/completions" \
  -H "Authorization: Bearer $KILO_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model": "anthropic/claude-sonnet-4.5", "messages": [{"role": "user", "content": "Hello"}]}'
```

{% /tab %}
{% /tabs %}

## Organization tokens

When making requests on behalf of an organization, include the organization ID in the request header:

```
X-KiloCode-OrganizationId: your_org_id
```

Organization tokens are scoped with a 15-minute expiry and enforce the organization's policies, including model allow lists, provider restrictions, and per-user spending limits.

## OAuth 2.1 for third-party apps

If your app connects on behalf of a user instead of using your own API key, use OAuth 2.1. The user signs in and consents, and your app receives short-lived access tokens under the `kilo-gateway:inference` scope, with an optional read-only `kilo-gateway:profile.read` scope. See [OAuth 2.1 for third-party apps](/docs/gateway/oauth) for discovery endpoints, the PKCE and device code flows, and refresh token rules.

## Anonymous access

The gateway allows unauthenticated access for free models only. Anonymous requests are identified by IP address and are subject to rate limiting (100 requests per hour per IP).

Free models include models tagged with `:free` in their model ID, such as `minimax/minimax-m2.1:free` and `z-ai/glm-5:free`.

## Bring Your Own Key (BYOK)

BYOK lets you use your own provider API keys with the Kilo AI Gateway. When a BYOK key is configured, requests are sent to the provider using your key. You are billed directly by the provider -- Kilo does not add any markup.

### Supported BYOK providers

| Provider | BYOK Key ID |
|---|---|
| Anthropic | `anthropic` |
| AWS Bedrock | `bedrock` |
| Azure Foundry (experimental) | `azure` |
| DeepSeek | `deepseek` |
| Fireworks | `fireworks` |
| Google AI Studio | `google` |
| Mistral AI | `mistral` |
| Moonshot AI (Kimi) | `moonshotai` |
| Nebius Token Factory | `nebius` |
| Novita | `novita` |
| OpenAI | `openai` |
| MiniMax | `minimax` |
| SpaceXAI | `xai` |
| Xiaomi | `xiaomi` |
| Z.ai | `zai` |
| OpenRouter | `openrouter` |
| Vertex AI | `vertex` |
| Cohere | `cohere` |
| Eden AI | `edenai` |
| Vercel AI Gateway | `vercel-ai-gateway` |
| Alibaba Token Plan | `alibaba-token-plan` |
| Morph BYOK | `morph-byok` |
| BytePlus Coding Plan | `byteplus-coding` |
| Chutes BYOK | `chutes-byok` |
| Inceptron BYOK | `inceptron-byok` |
| Kimi Code | `kimi-coding` |
| Martian | `martian` |
| Neuralwatt | `neuralwatt` |
| NVIDIA | `nvidia-byok` |
| Ollama Cloud | `ollama-cloud` |
| OpenCode Go | `opencode-go` |
| OrcaRouter | `orcarouter` |
| Synthetic | `synthetic` |
| Xiaomi Token Plan (Europe) | `xiaomi-token-plan-ams` |
| Xiaomi Token Plan (Singapore) | `xiaomi-token-plan-sgp` |
| Z.ai Coding Plan | `zai-coding` |

### How BYOK works

1. Add your provider API key in the [Kilo dashboard](https://app.kilo.ai) or through your Kilo Code extension settings
2. Keys are encrypted at rest using AES-256 encryption
3. When you make a request for a model from that provider, the gateway automatically uses your key
4. Usage is tracked but not billed to your Kilo balance (cost is set to $0)
5. If a BYOK key's provider answers with an error, the gateway retries with your next BYOK key that serves the model, in route order
6. By default, BYOK fails closed: when every BYOK key fails, the request returns the last key's failure and does not fall back to Kilo's keys
7. To allow fallback, enable **Fall back to Kilo credits** in your BYOK settings. When enabled, a request whose BYOK keys all fail falls back to Kilo's keys and is billed to your Kilo credits

Models without a BYOK route and paid auto models (`kilo-auto/frontier`, `kilo-auto/efficient`) do not use BYOK keys and are billed to your Kilo credits. Free auto models (`kilo-auto/free`) do not use BYOK keys and require no credits. `kilo-auto/small` does not use BYOK keys and follows your account balance: it resolves to a paid small model when your account has a paid balance and to a `:free` model otherwise.

BYOK keys can be configured at the personal level or at the organization level, including the **Fall back to Kilo credits** setting for each scope. Organization-level keys apply to all members of the organization and require owner or admin access to manage.

## Request headers

The gateway accepts the following headers:

| Header | Required | Description |
|---|---|---|
| `Authorization` | Yes (unless free model) | `Bearer <api_key>` |
| `Content-Type` | Yes | `application/json` |
| `X-KiloCode-OrganizationId` | No | Organization context for org-scoped requests |
| `X-KiloCode-TaskId` | No | Task identifier for prompt cache keying |
| `X-KiloCode-Version` | No | Client version string |
| `x-kilocode-mode` | No | Mode hint for `kilo-auto` model routing |
