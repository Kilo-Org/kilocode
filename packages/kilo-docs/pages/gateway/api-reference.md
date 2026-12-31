---
title: "API Reference"
description: "Complete API reference for the Kilo AI Gateway, including inference, embeddings, audio, and model catalog endpoints."
---

# API Reference

The Kilo AI Gateway provides an OpenAI-compatible API. All endpoints use the base URL:

```
https://ai-gateway.kilo.ai/api/v1
```

For programmatic organization usage data, see the separate [Analytics API reference](https://app.kilo.ai/api/docs) and [organization analytics guide](/docs/collaborate/teams/analytics#analytics-api).

## OpenAPI specification

Retrieve the public OpenAPI 3.1.0 specification for the gateway API:

```
GET /openapi.json
HEAD /openapi.json
```

The full URL is `https://ai-gateway.kilo.ai/api/v1/openapi.json`. No authentication is required, and both `GET` and `HEAD` are supported.

## Chat completions

Create a chat completion. This is the primary endpoint for interacting with AI models.

```
POST /chat/completions
```

### Request body

```typescript
type ProviderPreferences = {
  order?: string[] // Provider slugs to try in order
  sort?: "price" | "throughput" | "latency" // Provider sorting preference
  only?: string[] // Only route to these provider slugs
  ignore?: string[] // Exclude these provider slugs
  data_collection?: "allow" | "deny" // Whether providers may collect or retain data
  zdr?: boolean // Require zero data retention providers
  require_parameters?: boolean // Only route to providers that support all request parameters
  allow_fallbacks?: boolean // Allow fallback to other providers
  max_price?: {
    prompt?: number // Maximum prompt price per token
    completion?: number // Maximum completion price per token
  }
}

type ChatCompletionRequest = {
  // Required
  model: string // Model ID (e.g., "anthropic/claude-sonnet-4.5")
  messages: Message[] // Array of conversation messages

  // Streaming
  stream?: boolean // Enable SSE streaming (default: false)
  stream_options?: {
    include_usage?: boolean // Include usage in the final streaming chunk
  }

  // Provider routing and privacy preferences
  provider?: ProviderPreferences

  // Generation parameters
  max_tokens?: number // Maximum tokens to generate
  temperature?: number // Sampling temperature (0-2)
  top_p?: number // Nucleus sampling (0-1)
  stop?: string | string[] // Stop sequences
  frequency_penalty?: number // Frequency penalty (-2 to 2)
  presence_penalty?: number // Presence penalty (-2 to 2)

  // Tool calling
  tools?: Tool[] // Available tools/functions
  tool_choice?: ToolChoice // Tool selection strategy

  // Structured output
  response_format?: ResponseFormat

  // Other
  user?: string // End-user identifier for safety
  seed?: number // Deterministic sampling seed
}
```

Use `provider` to control provider routing and privacy for a request. Organization policies can only tighten these preferences and routes — for example by restricting providers or requiring stricter privacy settings — and cannot relax a preference you request or an organization policy.

{% callout type="warning" %}
`providerOptions` is not supported on LLM proxy routes (chat completions, responses, messages, and Gemini), embeddings, or System One. Requests that include `providerOptions` are rejected with HTTP `400` and `error_type: "unsupported_field"`. Use `provider` for provider routing and privacy preferences instead.
{% /callout %}

### Message types

```typescript
type Message =
  | { role: "system"; content: string }
  | { role: "user"; content: string | ContentPart[] }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; content: string; tool_call_id: string }

type ContentPart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string; detail?: string } }

type Tool = {
  type: "function"
  function: {
    name: string
    description?: string
    parameters: object // JSON Schema
  }
}

type ToolChoice = "none" | "auto" | "required" | { type: "function"; function: { name: string } }
```

### Response (non-streaming)

```typescript
type ChatCompletionResponse = {
  id: string
  object: "chat.completion"
  created: number
  model: string
  choices: Array<{
    index: number
    message: {
      role: "assistant"
      content: string | null
      tool_calls?: ToolCall[]
    }
    finish_reason: "stop" | "length" | "tool_calls" | "content_filter"
  }>
  usage: {
    prompt_tokens: number
    completion_tokens: number
    total_tokens: number
  }
}
```

### Response (streaming)

When `stream: true`, the response is a series of SSE events. The gateway accepts `stream_options` and automatically sets `stream_options.include_usage` to `true` when streaming, so the final SSE chunk includes `usage`:

```typescript
type ChatCompletionChunk = {
  id: string
  object: "chat.completion.chunk"
  created: number
  model: string
  choices: Array<{
    index: number
    delta: {
      role?: "assistant"
      content?: string
      tool_calls?: ToolCall[]
    }
    finish_reason: string | null
  }>
  // Only in the final chunk
  usage?: {
    prompt_tokens: number
    completion_tokens: number
    total_tokens: number
  }
}
```

### Example request

```bash
curl -X POST "https://ai-gateway.kilo.ai/api/v1/chat/completions" \
  -H "Authorization: Bearer $KILO_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "anthropic/claude-sonnet-4.5",
    "messages": [
      {"role": "system", "content": "You are a helpful assistant."},
      {"role": "user", "content": "What is quantum computing?"}
    ],
    "max_tokens": 500,
    "temperature": 0.7
  }'
```

### Example response

```json
{
  "id": "gen-abc123",
  "object": "chat.completion",
  "created": 1739000000,
  "model": "anthropic/claude-sonnet-4.5",
  "choices": [
    {
      "index": 0,
      "message": {
        "role": "assistant",
        "content": "Quantum computing is a type of computation that uses quantum mechanics..."
      },
      "finish_reason": "stop"
    }
  ],
  "usage": {
    "prompt_tokens": 25,
    "completion_tokens": 150,
    "total_tokens": 175
  }
}
```

## Tool calling

The gateway supports function/tool calling with automatic repair for common issues like duplicate tool calls and orphan cleanup.

### Request with tools

```json
{
  "model": "anthropic/claude-sonnet-4.5",
  "messages": [{ "role": "user", "content": "What's the weather in San Francisco?" }],
  "tools": [
    {
      "type": "function",
      "function": {
        "name": "get_weather",
        "description": "Get the current weather for a location",
        "parameters": {
          "type": "object",
          "properties": {
            "location": {
              "type": "string",
              "description": "City name"
            }
          },
          "required": ["location"]
        }
      }
    }
  ],
  "tool_choice": "auto"
}
```

### Tool call response

```json
{
  "choices": [
    {
      "message": {
        "role": "assistant",
        "content": null,
        "tool_calls": [
          {
            "id": "call_abc123",
            "type": "function",
            "function": {
              "name": "get_weather",
              "arguments": "{\"location\":\"San Francisco\"}"
            }
          }
        ]
      },
      "finish_reason": "tool_calls"
    }
  ]
}
```

### Tool call repair

The gateway automatically handles common tool calling issues:

- **Deduplication**: Removes duplicate tool calls with the same ID
- **Orphan cleanup**: Removes tool result messages without matching tool calls
- **Missing results**: Inserts placeholder results for tool calls without responses
- **ID normalization**: Normalizes tool call IDs per provider requirements (Anthropic, Mistral)

## OpenAI Responses API

Create a response with the OpenAI Responses API. Use this endpoint with OpenAI SDKs and clients that target `/responses` instead of `/chat/completions`.

```
POST /responses
```

Authentication follows the same rules as chat completions: send a Bearer API key, or an OAuth access token with the `kilo-gateway:inference` scope. Anonymous access is limited to free models. See [Authentication](/docs/gateway/authentication) and [OAuth 2.1 for third-party apps](/docs/gateway/oauth).

### Request example

```json
{
  "model": "openai/gpt-5.4",
  "input": "Summarize the benefits of vector search in one paragraph.",
  "stream": false
}
```

The request accepts standard OpenAI Responses API fields, including `model`, `input`, `instructions`, `tools`, and `stream`. When `stream` is `true`, the response is a series of SSE events.

```typescript
type ResponsesRequest = {
  model: string // Model ID (e.g., "openai/gpt-5.4")
  input: string | object[] // Conversation input
  instructions?: string
  tools?: object[]
  stream?: boolean
  // Additional OpenAI Responses API fields are passed through, except
  // `store: true` and `previous_response_id`, which are rejected
}
```

{% callout type="warning" %}
The Responses API is stateless. Requests that include `store: true` or `previous_response_id` are rejected with HTTP `400` (`error_type: "unsupported_field"`). Other additional OpenAI Responses API fields pass through.

`providerOptions` is also not supported on the Responses API. Requests that include `providerOptions` are rejected with HTTP `400` and `error_type: "unsupported_field"`. Use `provider` for provider routing and privacy preferences instead.
{% /callout %}

### Response

The gateway returns an OpenAI-compatible Responses object with `id`, `object`, `created`, `model`, `output`, and `usage`. Streaming responses emit OpenAI-compatible SSE events.

## Anthropic Messages API

Create a message with the Anthropic Messages API. Use this endpoint with Anthropic SDKs and clients that target `/messages`.

```
POST /messages
```

Authentication follows the same rules as chat completions: send a Bearer API key, or an OAuth access token with the `kilo-gateway:inference` scope. Anonymous access is limited to free models.

### Request example

```json
{
  "model": "anthropic/claude-sonnet-4.6",
  "max_tokens": 500,
  "messages": [{ "role": "user", "content": "What is quantum computing?" }]
}
```

The request accepts standard Anthropic Messages API fields, including `model`, `max_tokens`, `messages`, `system`, `tools`, `temperature`, and `stream`.

### Response

The gateway returns an Anthropic-compatible message object with `id`, `type`, `role`, `content`, `stop_reason`, and `usage`. When `stream` is `true`, the response is an Anthropic-compatible SSE stream.

`providerOptions` is not supported on the Messages API. Requests that include `providerOptions` are rejected with HTTP `400` and `error_type: "unsupported_field"`. Use `provider` for provider routing and privacy preferences instead.

## Gemini API

Call Gemini-native `generateContent` and `streamGenerateContent` routes. These routes are available under both the default base URL and the `v1beta` compatibility base URL:

```
POST https://ai-gateway.kilo.ai/api/v1/models/{model}:generateContent
POST https://ai-gateway.kilo.ai/api/v1/models/{model}:streamGenerateContent?alt=sse
POST https://ai-gateway.kilo.ai/api/v1beta/models/{model}:generateContent
POST https://ai-gateway.kilo.ai/api/v1beta/models/{model}:streamGenerateContent?alt=sse
POST https://ai-gateway.kilo.ai/api/v1/{model}:generateContent
POST https://ai-gateway.kilo.ai/api/v1/{model}:streamGenerateContent?alt=sse
POST https://ai-gateway.kilo.ai/api/v1beta/{model}:generateContent
POST https://ai-gateway.kilo.ai/api/v1beta/{model}:streamGenerateContent?alt=sse
```

`{model}` is the model ID. The gateway accepts both the `models/{model}` form and the bare `{model}` form under `/api/v1` and `/api/v1beta`. The request body uses Gemini API fields such as `contents`, `systemInstruction`, and `generationConfig`.

Authentication follows the same rules as chat completions: send a Bearer API key, or an OAuth access token with the `kilo-gateway:inference` scope. Anonymous access is limited to free models.

Both Gemini route forms share the same OAuth resource rule: they have no endpoint-specific protected resource metadata documents, so use the origin `https://ai-gateway.kilo.ai` or the service URN `urn:kilo:service:kilo-gateway` as the `resource` indicator instead of an exact endpoint URL. See [OAuth 2.1 for third-party apps](/docs/gateway/oauth).

`providerOptions` is not supported on Gemini-style routes. Requests that include `providerOptions` are rejected with HTTP `400` and `error_type: "unsupported_field"`. Use `provider` for provider routing and privacy preferences instead.

### Request example

```json
{
  "contents": [
    {
      "role": "user",
      "parts": [{ "text": "What is quantum computing?" }]
    }
  ],
  "generationConfig": {
    "maxOutputTokens": 500,
    "temperature": 0.7
  }
}
```

### Response

`generateContent` returns a Gemini-compatible response with `candidates` and `usageMetadata`. `streamGenerateContent` returns the streamed response as server-sent events.

## TypeSafe System One

Route TypeSafe System One requests through the gateway with your Kilo API key. This endpoint is not OpenAI-compatible; use it with the `@typesafe-ai/sdk` client, with its base URL set to `https://ai-gateway.kilo.ai/api` (the SDK appends `/v1/systemone`).

```
POST /systemone
```

By default, the gateway forwards each request to OpenRouter using the platform credential, so no OpenRouter key is required. Requests route to the Vercel AI Gateway when your user or organization BYOK key, or your organization gateway settings, direct them there. Models served only by Vercel are not supported.

Any System One model in OpenRouter's catalog is accepted; non-System One models return `404`. When a request omits the model, it defaults to `typesafe/jev-1.13`, and the bare `jev-1.13` SDK model ID is accepted as an alias for it.

{% callout type="warning" %}
`providerOptions` is not supported on System One requests. Requests that include `providerOptions` are rejected with HTTP `400` and `error_type: "unsupported_field"`. Use `provider` for provider routing and privacy preferences instead.
{% /callout %}

Gateway authentication, rate limits, and organization policy apply, and balance checks apply to default routes. Upstream usage on default routes is billed to your Kilo account. BYOK routes don't require Kilo credits and bill upstream usage to the BYOK provider key instead.

Request limits:

- `state` is capped at 128 KiB of serialized JSON.
- `questions` is capped at 128 KiB of serialized JSON.
- Each request must include between 1 and 64 questions.

```typescript
import { TypeSafeClient } from "@typesafe-ai/sdk"

const client = new TypeSafeClient({
  apiKey: process.env.KILO_API_KEY,
  baseURL: "https://ai-gateway.kilo.ai/api",
  defaultModel: "typesafe/jev-1.13",
})

const result = await client.systemOne({
  state: "I was charged twice for my subscription.",
  questions: { refund: { type: "noul", instructions: "Is the customer asking for money back?" } },
})
```

## List models

Retrieve the list of available models.

```
GET /models
```

No authentication required.

### Response

Returns an OpenAI-compatible model list:

```json
{
  "data": [
    {
      "id": "anthropic/claude-sonnet-4.5",
      "object": "model",
      "created": 1739000000,
      "owned_by": "anthropic",
      "name": "Claude Sonnet 4.5",
      "context_length": 200000,
      "pricing": {
        "prompt": "0.000003",
        "completion": "0.000015"
      }
    }
  ]
}
```

## List providers

Retrieve the list of available providers.

```
GET /providers
```

No authentication required.

## List models by provider

Retrieve available models grouped by provider.

```
GET /models-by-provider
```

No authentication required. The response returns provider groups and OpenRouter catalog model entries rather than the flat OpenAI-compatible model list from `GET /models`:

```json
{
  "providers": [
    {
      "slug": "anthropic",
      "name": "Anthropic",
      "displayName": "Anthropic",
      "dataPolicy": {
        "training": false,
        "retainsPrompts": false,
        "canPublish": false
      },
      "models": [
        {
          "slug": "anthropic/claude-sonnet-4.6",
          "name": "Claude Sonnet 4.6",
          "author": "anthropic",
          "description": "Claude Sonnet 4.6 model card",
          "context_length": 200000,
          "input_modalities": ["text", "image"],
          "output_modalities": ["text"],
          "group": "Anthropic",
          "updated_at": "2026-01-15T00:00:00Z",
          "endpoint": {
            "provider_name": "Anthropic",
            "context_length": 200000,
            "pricing": {
              "prompt": "0.000003",
              "completion": "0.000015"
            }
          }
        }
      ]
    }
  ],
  "total_providers": 1,
  "total_models": 1,
  "generated_at": "2026-01-15T00:00:00Z"
}
```

The top-level response contains `providers`, `total_providers`, `total_models`, and `generated_at`. Each provider entry includes `slug`, `name`, `displayName`, `dataPolicy`, and `models`. Each model entry uses OpenRouter catalog fields such as `slug`, `name`, `author`, `description`, `context_length`, `input_modalities`, `output_modalities`, `group`, `updated_at`, and `endpoint`.

Send the optional `X-KiloCode-OrganizationId` header to filter the response to the models available to an organization.

## List model endpoints

List the upstream provider endpoints that can serve a specific model.

```
GET /models/{provider}/{model}/endpoints
```

`{provider}` is the provider slug and `{model}` is the model slug. For example, `/models/anthropic/claude-sonnet-4.6/endpoints` lists the endpoints serving `anthropic/claude-sonnet-4.6`.

No authentication required. The response lists the available provider endpoints for the model, including the upstream provider and endpoint details.

## Validate a model

Validate a model ID against the gateway catalog and the authenticated account's member catalog before sending an inference request.

```
POST /models/validate
```

Authentication is optional on this route. Send a JSON body with the `modelId` to validate:

```json
{
  "modelId": "anthropic/claude-sonnet-4.6"
}
```

The response returns `200` with `{ "valid": true }` when the model is available, or `{ "valid": false, "reason": "unavailable" }` when it is not. A missing or malformed `modelId` returns `400`, and an unexpected server failure returns `500`.

This personal endpoint does not validate against an organization through a header. Sending an `X-KiloCode-OrganizationId` header with the request returns HTTP `400`. The error text points to `POST /api/organizations/[id]/models/validate`; use the organization route [`POST /organizations/{id}/models/validate`](#validate-an-organization-model) documented below instead.

## Organization models

Retrieve the models available to a specific organization.

```
GET /organizations/{id}/models
```

Requires authentication, membership in the organization, and an OAuth access token carrying the `kilo-api:organizations.read` UTS scope. Permitted bound bot and runtime credentials are also accepted.

Send the optional `audience` query parameter to select which catalog to return:

- `audience=member` (default): the member-facing catalog for the organization.
- `audience=shared_services`: the shared-services catalog.

Any other `audience` value returns HTTP `400`. The response has the same shape as `GET /models`. The organization's model and provider restrictions and BYOK configuration determine which models are returned.

### Validate an organization model

Validate a model ID against an organization's member catalog and policies before sending an inference request.

```
POST /organizations/{id}/models/validate
```

Requires authentication and membership in the organization. The credential must be bound to the organization identified by `{id}` in the path, and validation uses that organization's member catalog. Send the same `modelId` JSON body as `POST /models/validate`:

```json
{
  "modelId": "anthropic/claude-sonnet-4.6"
}
```

The response returns `200` with `{ "valid": true }` when the model is valid and available to the organization, or `{ "valid": false, "reason": "unavailable" }` when it is not. A missing or malformed `modelId` returns `400`, and an unexpected server failure returns `500`.

## Embeddings

Create embeddings for one or more input strings. The request and response follow the OpenAI embeddings API.

```
POST /embeddings
```

Authentication follows the same rules as chat completions: send a Bearer API key, or an OAuth access token with the `kilo-gateway:inference` scope.

### Request example

```bash
curl -X POST "https://ai-gateway.kilo.ai/api/v1/embeddings" \
  -H "Authorization: Bearer $KILO_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "mistralai/mistral-embed-2312",
    "input": ["First document", "Second document"]
  }'
```

```typescript
type EmbeddingRequest = {
  model: string // Embedding model ID
  input: string | string[] | number[] | number[][] // Text or token IDs to embed
  provider?: ProviderPreferences // Provider routing and privacy preferences
  input_type?: string // Input type hint for models that support it (e.g., "query" or "document")
  dimensions?: number // Embedding dimension for models that support variable dimensions
  encoding_format?: "float" | "base64" // Response encoding (default: "float")
  safety_identifier?: string // Identifier for provider safety monitoring
}
```

`input` accepts a single string, an array of strings, a single token-ID array (`number[]`), or an array of token-ID arrays (`number[][]`). Each request accepts up to 2048 inputs. `provider` uses the same routing and privacy preferences as chat completions, and organization policy can only tighten them. When `dimensions` is set, fixed-dimension embedding models reject conflicting values.

{% callout type="warning" %}
`providerOptions` is not supported on embeddings requests. Requests that include `providerOptions` are rejected with HTTP `400` and `error_type: "unsupported_field"`. Use `provider` for provider routing and privacy preferences instead.
{% /callout %}

### Response

```typescript
type EmbeddingResponse = {
  object: "list"
  data: Array<{
    object: "embedding"
    embedding: number[] | string // number[] for "float", base64 string for "base64"
    index: number
  }>
  model: string
  usage: {
    prompt_tokens: number
    total_tokens: number
  }
}
```

By default, `data[].embedding` is a float `number[]`. When you request `encoding_format: "base64"`, each `data[].embedding` value is a base64-encoded `string`.

## List embedding models

Retrieve the embedding model catalog used by Kilo indexing and search features.

```
GET /embedding-models
```

No authentication is required for the shared catalog. Send a Bearer API key or OAuth access token with the `X-KiloCode-OrganizationId` header to scope the catalog to an organization.

### Response

```json
{
  "defaultModel": "mistralai/mistral-embed-2312",
  "models": [
    {
      "id": "mistralai/mistral-embed-2312",
      "name": "Mistral Embed 2312",
      "dimension": 1024,
      "scoreThreshold": 0.35,
      "dimensionMode": "fixed",
      "note": "Optional note"
    }
  ],
  "aliases": {
    "mistral-embed-2312": "mistralai/mistral-embed-2312"
  }
}
```

`models[].dimension` is the embedding vector size, `models[].scoreThreshold` is the minimum similarity score used for semantic search, and `models[].note` is optional. `models[].dimensionMode` is optional; `"fixed"` means the model only supports its fixed dimension, and requests that specify a conflicting `dimensions` value are rejected. `aliases` maps alternative model names to canonical model IDs.

When you send `X-KiloCode-OrganizationId`, the response only includes models and aliases allowed for that organization. If organization filtering excludes the default model, `defaultModel` falls back to the first allowed model. If no models are allowed for the organization, the endpoint returns HTTP `409`.

## Audio transcriptions

Transcribe an audio file. The endpoint accepts both JSON and `multipart/form-data` requests.

```
POST /audio/transcriptions
```

Requires authentication. Include the `X-KiloCode-OrganizationId` header to use organization context. See [Voice Transcription](/docs/code-with-ai/features/speech-to-text) for client setup.

### JSON request

Send base64-encoded audio with `input_audio`:

```typescript
type TranscriptionRequest = {
  model: string // Transcription model ID (e.g., "fish-audio/transcribe-1")
  input_audio: {
    data: string // Base64-encoded audio
    format: string // Audio format (e.g., "wav")
  }
  language?: string
  prompt?: string
  temperature?: number
}
```

### Multipart request

Send the audio as a file upload using OpenAI-compatible form fields:

| Field | Required | Description |
|---|---|---|
| `file` | Yes | Audio file to transcribe. |
| `model` | Yes | Transcription model ID. |
| `language` | No | Language hint for transcription. |

### Response

```json
{
  "text": "Hello, world!",
  "usage": {
    "prompt_tokens": 10,
    "completion_tokens": 5,
    "total_tokens": 15
  }
}
```

`usage` is optional and depends on the transcription provider.

## List transcription models

Retrieve the transcription models available to your account or organization.

```
GET /transcription-models
```

No authentication required for the shared transcription model catalog. Organization-scoped catalogs use the `X-KiloCode-OrganizationId` header.

### Response

```json
{
  "data": [
    {
      "id": "fish-audio/transcribe-1",
      "name": "Fish Audio: Transcribe 1"
    }
  ]
}
```

## Account profile

Retrieve the authenticated account's profile, organization, and balance.

```
GET /profile
```

Requires authentication with a direct interactive-user OAuth 2.1 access token carrying the `kilo-gateway:profile.read` scope. API keys, such as Personal Access Tokens and organization bot keys, are not accepted and return `401` with `invalid_token`. Calling this endpoint with an inference-only OAuth token returns `403` with `insufficient_scope`. See [OAuth 2.1 for third-party apps](/docs/gateway/oauth) for the profile scope and organization binding rules.

### Response

```json
{
  "account": {
    "id": "acct_123",
    "name": "Example User",
    "email": "user@example.com"
  },
  "organization": {
    "id": "org_123",
    "name": "Acme"
  },
  "balance": {
    "credits": 14.25,
    "isDepleted": false
  }
}
```

`organization` is `null` for a personal account. The response is scoped to the authenticated account and organization.

## Auto-routing preview

Preview the routing decision for an auto model without generating a completion.

```
POST /auto-routing/preview
```

Requires authentication. Send a JSON body with `prompt` and `profile`, plus an optional `currentModel` object. `currentModel` must include both a `model` and a `variant` field:

```json
{
  "prompt": "Design a database schema",
  "profile": "frontier",
  "currentModel": {
    "model": "anthropic/claude-sonnet-4.6",
    "variant": "default"
  }
}
```

The request schema is strict. Chat-completions fields such as `model` and `messages` are rejected with a `400` error. The preview endpoint accepts request bodies up to 64 KiB and allows 5 requests per minute. Requests that exceed the body limit fail with `413` (Payload Too Large), and requests that exceed the per-minute quota fail with `429` (Too Many Requests). These preview limits are separate from the 64 MiB inference and 1 MiB control request body limits described below. The response returns the routing decision the gateway would apply for the request, including the resolved model. No completion is generated, but the classifier call is billed. See [Models & Providers](/docs/gateway/models-and-providers) for details on `kilo-auto/*` models.

## Request size limits

Request body size limits depend on the endpoint:

- Inference endpoints accept request bodies up to 64 MiB.
- Control endpoints, such as model validation, accept request bodies up to 1 MiB.
- The auto-routing preview endpoint accepts request bodies up to 64 KiB.

Requests that exceed the applicable limit fail with an HTTP 413 (Payload Too Large) error.

This most commonly happens when a conversation history contains many large inline images (base64-encoded `image_url` content parts). If you hit this limit, reduce the size or number of inline images in the conversation history -- for example, downscale or compress images before encoding them, or drop older image parts from earlier messages.

## Error codes

| HTTP Status | Description |
|---|---|
| 400 | Bad request -- invalid parameters or model ID, or a request blocked by a guardrail |
| 401 | Unauthorized -- invalid or missing API key |
| 402 | Insufficient balance -- add credits to continue |
| 403 | Forbidden -- for example, the OAuth token lacks the required scope |
| 404 | Model blocked by organization policy or no eligible provider |
| 409 | Conflict -- no embedding models are allowed for the organization |
| 413 | Payload too large -- request body exceeds the applicable limit (64 MiB for inference, 1 MiB for control endpoints, or 64 KiB for auto-routing previews) |
| 422 | Unprocessable entity -- upstream credential refused and fixable by the caller, such as an invalid or missing BYOK key |
| 429 | Rate limited -- too many requests |
| 500 | Internal server error |
| 502 | Provider error -- upstream provider returned an error, or a provider/Kilo credential was rejected and cannot be fixed by the caller |
| 503 | Service unavailable -- provider temporarily unavailable, a guardrail is unavailable, or automatic top-up in progress |

### Error response format

The gateway does not use a single error envelope. Always branch on the HTTP status code, then inspect the body:

- **Billing errors (402)** return a top-level `error_type` alongside an `error` object containing `title`, `message`, and optional fields such as `balance` or `buyCreditsUrl`.
- **Gateway rate-limit errors (429)** include `error_type` and `message`. For free model limits, check `account_quota` for signed-in requests or `error.code` for anonymous requests. See [Rate limiting](/docs/gateway/usage-and-billing#rate-limiting).
- **Other gateway and provider errors** may wrap the message in an `error` object:

```json
{
  "error": {
    "message": "Human-readable error description"
  }
}
```

### Machine-readable error types

Some responses include a machine-readable `error_type` so callers can handle them without parsing human-readable text:

| `error_type` | HTTP Status | Details |
|---|---|---|
| `paid_model_auth_required` | `401` | The model requires authentication or a paid credential. The response includes `error.code: "PAID_MODEL_AUTH_REQUIRED"`. |
| `model_data_consent_required` | `400` | Data collection consent is required for the requested model. The response sends `x-should-retry: false` and `error.code: "MODEL_DATA_CONSENT_REQUIRED"`. User requests include `metadata.modelId` and `metadata.consentUrl`; organization bot keys receive a message-only response. |
| `data_collection_required` | `400` | The request requires data collection, or requests zero data retention (`zdr: true`) but no zero-data-retention provider is available. |

{% callout type="info" %}
When the gateway receives a 402 (Payment Required) from an upstream provider, it returns 503 to the client to avoid exposing internal billing details.
{% /callout %}

### Guardrail errors

Requests can be blocked or fail when a guardrail rejects the content or the guardrail service is unavailable:

| HTTP Status | Description |
|---|---|
| 400 | Guardrail block -- the request was blocked by a guardrail |
| 503 | Guardrail unavailable -- the guardrail service could not evaluate the request; retry later |

### Context length errors

If your request exceeds the model's context window, you'll receive a descriptive error:

```json
{
  "error": {
    "message": "This request exceeds the model's context window of 200000 tokens. Your request contains approximately 250000 tokens."
  }
}
```
