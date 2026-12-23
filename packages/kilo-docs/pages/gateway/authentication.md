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

The gateway accepts Personal Access Tokens (`kilo_pat_...`), Organization Service Account bot keys (`kilo_bot_...`), and legacy 30-day compatibility API keys (JWTs). See [how to get your API key](/docs/getting-started/setup-authentication#kilo-gateway-api-key) for step-by-step instructions.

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

The gateway applies the organization's [access policies](/docs/gateway/usage-and-billing#organization-controls) and charges any Kilo credit usage to its [shared balance](/docs/gateway/usage-and-billing#organization-accounts).

## OAuth 2.1 for third-party apps

If your app connects on behalf of a user instead of using your own API key, use OAuth 2.1. The user signs in and consents, and your app receives short-lived access tokens under the `kilo-gateway:inference` scope, with an optional read-only `kilo-gateway:profile.read` scope. See [OAuth 2.1 for third-party apps](/docs/gateway/oauth) for discovery endpoints, the PKCE and device code flows, and refresh token rules.

## Anonymous access

The gateway allows unauthenticated access for free models only. [Free model rate limits](/docs/gateway/usage-and-billing#free-model-rate-limits) apply per IP address for anonymous requests.

Free models include models tagged with `:free` in their model ID, such as `minimax/minimax-m2.1:free` and `z-ai/glm-5:free`.

## Bring Your Own Key (BYOK)

BYOK lets you use your own provider API keys with the Kilo AI Gateway. When a BYOK key is configured, requests are sent to the provider using your key. You are billed directly by the provider -- Kilo does not add any markup.

### Supported BYOK providers

| Provider | BYOK Key ID |
|---|---|
| Anthropic | `anthropic` |
| AWS Bedrock | `bedrock` |
| Azure Foundry | `azure` |
| Cohere | `cohere` |
| DeepSeek | `deepseek` |
| Fireworks | `fireworks` |
| Google AI Studio | `google` |
| Google Vertex AI | `vertex` |
| MiniMax | `minimax` |
| Mistral AI | `mistral` |
| Moonshot AI | `moonshotai` |
| Nebius Token Factory | `nebius` |
| Novita AI | `novita` |
| OpenAI API key | `openai` |
| SpaceXAI | `xai` |
| Xiaomi (pay as you go) | `xiaomi` |
| Z.ai (pay as you go) | `zai` |
| Alibaba Token Plan (Singapore) | `alibaba-token-plan` |
| BytePlus Coding Plan | `byteplus-coding` |
| Chutes BYOK | `chutes-byok` |
| Eden AI | `edenai` |
| Inceptron BYOK | `inceptron-byok` |
| Kimi Code | `kimi-coding` |
| Morph BYOK | `morph-byok` |
| Neuralwatt | `neuralwatt` |
| NVIDIA BYOK | `nvidia-byok` |
| Ollama Cloud | `ollama-cloud` |
| OpenCode Go | `opencode-go` |
| OrcaRouter | `orcarouter` |
| Synthetic | `synthetic` |
| Xiaomi Token Plan (Europe) | `xiaomi-token-plan-ams` |
| Xiaomi Token Plan (Singapore) | `xiaomi-token-plan-sgp` |
| Z.ai Coding Plan | `zai-coding` |
| OpenRouter | `openrouter` |
| Vercel AI Gateway | `vercel-ai-gateway` |

### How BYOK works

1. Add your provider API key in the [Kilo dashboard](https://app.kilo.ai) or through your Kilo Code extension settings
2. Keys are encrypted at rest using AES-256 encryption
3. When you make a request for a model from that provider, the gateway automatically uses your key
4. Usage is tracked but not billed to your Kilo balance (cost is set to $0)
5. For chat requests, if a BYOK route answers with an upstream key error, the gateway retries the remaining configured BYOK routes that serve the model, in route order
6. Connection-based billing routes (Claude billing and ChatGPT) do not fail over to later BYOK routes. They proceed to later routes only when **Fall back to Kilo credits** is enabled
7. Non-chat endpoints, such as embeddings and transcriptions, do not retry upstream key errors. They return the selected key's upstream error directly
8. By default, a chat request does not fall back to Kilo credits when every BYOK route fails. Enable the **Fall back to Kilo credits** setting to route failed or unservable chat BYOK requests to Kilo's own providers instead, billed to your Kilo credits

You can enable **Fall back to Kilo credits** on your personal BYOK page or, for organization-level BYOK, on your organization's BYOK page. Changing organization-level **Fall back to Kilo credits** is restricted to owners and admins. Auto models always fall back to Kilo credits, and requests for models without an enabled BYOK route use Kilo credits.

BYOK keys can be configured at the personal level or at the organization level. Organization-level keys apply to all members of the organization and are managed by owners, admins, and billing managers.

## Request headers

The gateway accepts the following headers:

| Header | Required | Description |
|---|---|---|
| `Authorization` | Yes (unless free model) | `Bearer <api_key>` |
| `Content-Type` | Yes | `application/json` |
| `X-KiloCode-OrganizationId` | No | Organization context for org-scoped requests |
| `X-KiloCode-TaskId` | No | Task identifier for prompt cache keying |
| `X-KiloCode-Version` | No | Client version string |
| `x-kilocode-mode` | No | Client agent mode hint; does not control `kilo-auto` routing |
