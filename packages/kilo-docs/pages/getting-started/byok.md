---
title: "Bring Your Own Key (BYOK)"
description: "Use your own API keys, connect a ChatGPT subscription, or link Claude billing with Kilo Gateway while retaining platform features"
---

# Bring Your Own Key (BYOK)

Bring Your Own Key (BYOK) lets you use your own API keys when using the Kilo Gateway, while retaining Kilo platform features like Code Reviews and Cloud Agents.

You can also connect a ChatGPT subscription from this page without an API key. [ChatGPT connections](/docs/getting-started/byok#connect-a-chatgpt-subscription) and [provider API keys](/docs/getting-started/byok#add-a-byok-key) have different setup and billing behavior.

For Claude models, we recommend [linking a Claude API organization](/docs/getting-started/byok#link-claude-billing) instead of saving an Anthropic API key. Anthropic bills your organization directly and no key leaves it.

A user or organization may want to use BYOK to:

- Utilize new models quickly, Kilo Gateway supports most new models in minutes
- Use subscriptions with third-party AI providers, for example the [Z.ai Coding Plan](https://z.ai/subscribe), [Kimi Code](https://platform.moonshot.ai/), or the [BytePlus Coding Plan](https://www.byteplus.com/)
- Attribute usage against existing provider commitments or agreements
- Use existing credits with a provider

## Supported BYOK providers

Kilo Gateway supports BYOK keys for these providers.

### Standard API keys

Use your provider API key to route matching models through your account:

- Anthropic
- AWS Bedrock
- Azure Foundry
- Cohere
- DeepSeek
- Fireworks
- Google AI Studio
- Google Vertex AI
- MiniMax
- Mistral AI
- Moonshot AI
- Nebius Token Factory
- Novita AI
- OpenAI API key
- SpaceXAI
- Xiaomi (pay as you go)
- Z.ai (pay as you go)

### Subscription and direct provider plans

These providers offer coding-focused subscriptions or dedicated endpoints. Bring the API key issued by your plan to use its included models through the Kilo Gateway:

- Alibaba Token Plan (Singapore)
- BytePlus Coding Plan
- Chutes BYOK
- Inceptron BYOK
- Kimi Code
- Morph BYOK
- Neuralwatt
- NVIDIA BYOK
- Ollama Cloud
- OpenCode Go
- OrcaRouter
- Synthetic
- Xiaomi Token Plan (Europe)
- Xiaomi Token Plan (Singapore)
- Z.ai Coding Plan

### Multi-provider gateways

Connect another gateway to route its models through the Kilo Gateway:

- Eden AI
- OpenRouter
- Vercel AI Gateway

## Connect a ChatGPT subscription

Connect **OpenAI (ChatGPT subscription)** on the [BYOK page](https://app.kilo.ai/byok) to use your subscription allowance for supported OpenAI models through the Kilo Gateway. No OpenAI API key is needed.

See [ChatGPT subscription setup](/docs/ai-providers/openai-chatgpt-plus-pro#connect-your-subscription-to-kilo) for connection steps, personal and organization scope, and billing details.

## Link Claude billing

Link a Claude API organization on the [BYOK page](https://app.kilo.ai/byok) with the **Claude (linked billing)** card. Anthropic then bills that organization directly for Claude models used through the Kilo Gateway. No Anthropic API key is needed.

Linked billing uses API pricing, not a Claude Pro or Max subscription. In an organization, only owners and admins can set it up, and one link covers every member.

Your Anthropic account's settings are not applied. The only thing that changes is billing. For example, if your account has zero data retention (ZDR) or a HIPAA agreement, those do not apply. If you need them, [use your own Anthropic API key](/docs/ai-providers/anthropic) instead.

See [Claude linked billing](/docs/ai-providers/claude-linked-billing) for setup steps.

## Add a BYOK key

1. Log into the Kilo platform and select the account or organization you want to add the BYOK key to.
2. Navigate to the [Bring Your Own Key (BYOK) page](https://app.kilo.ai/byok), available in the sidebar under `Account`.
3. Click `Add Your First Key`, select the provider, and paste your API key.
4. Save.

### AWS Bedrock configuration

AWS Bedrock requires JSON credentials. Use one of these two formats; don't mix fields from both.

**Bedrock API key:** Generate a key in the AWS Bedrock console and use a region where the key and model are available. Replace the key before it expires.

```json
{
  "apiKey": "...",
  "region": "us-east-1"
}
```

**IAM credentials:**

```json
{
  "accessKeyId": "AKIA...",
  "secretAccessKey": "...",
  "region": "us-east-1"
}
```

| Field | Description |
|---|---|
| `accessKeyId` | Your AWS access key ID |
| `secretAccessKey` | Your AWS secret access key |
| `region` | The AWS region where Bedrock is enabled (e.g., `us-east-1`, `eu-west-1`) |

Your IAM user or role must have the following permissions:

- `bedrock:InvokeModel`
- `bedrock:InvokeModelWithResponseStream`

### Azure Foundry configuration

Select **Azure Foundry** and enter JSON credentials. Use `resourceName` for the subdomain of your endpoint only, such as `my-resource` from `https://my-resource.openai.azure.com`, not the full URL:

```json
{
  "apiKey": "...",
  "resourceName": "my-resource"
}
```

Before you add the key:

- Keep key-based (local) authentication enabled on the Azure resource. Kilo authenticates with the API key.
- Deploy the models you want to use on that resource. Not every model is available in every Azure region or deployment type, so check Microsoft's [model region availability](https://learn.microsoft.com/en-us/azure/foundry/foundry-models/concepts/models-sold-directly-by-azure-region-availability) before you create the resource. Newer models are the most likely to be missing from a region. For example, as of December 2026 the GPT-6.2 models can't be deployed in East US 2 or North Europe. Treat the Microsoft page as the source of truth.

#### Deployment names

Without a mapping, Kilo calls the Azure deployment named after the Kilo model ID without the `openai/` prefix. For example, `openai/gpt-6.2-sol` calls the deployment `gpt-6.2-sol`. If you name each deployment exactly after the model, you don't need `modelMappings`.

If your deployment names differ from the model names, add `modelMappings` to map each model to its Azure deployment:

```json
{
  "apiKey": "...",
  "resourceName": "my-resource",
  "modelMappings": [
    {
      "gatewayModelSlug": "openai/gpt-6.2-sol",
      "customModelId": "my-sol-deployment"
    }
  ]
}
```

| Field | Description |
|---|---|
| `gatewayModelSlug` | The Kilo model ID |
| `customModelId` | Your Azure deployment name |

Models without a mapping still use the default deployment name when other models in the same credential are mapped. To change mappings later, update the key and paste the full JSON again.

To confirm that traffic uses your key, open the resource in Azure Monitor, go to **Metrics**, and split **Azure OpenAI Requests** by deployment.

#### Troubleshooting

If a request fails with this error, Azure found no deployment with the requested name on your resource:

```text
[BYOK] The API deployment for this resource does not exist. If you created the deployment within the last 5 minutes, please wait a moment and try again.
```

Kilo returns Azure's error and doesn't fall back to Kilo's keys. Check these causes:

- **The model isn't deployed.** For example, `gpt-6.2-sol` is deployed but `gpt-6.2-astra` is selected. Deploy the model or select the deployed one.
- **The deployment has a custom name.** Add a `modelMappings` entry, or rename the deployment to the model name.
- **`resourceName` points to a different resource.** Correct it.
- **The resource is in a region where the model isn't available.** Create the resource in a supported region.
- **The deployment is new.** Wait about 5 minutes and retry.

To list the deployment names on a resource, run:

```bash
az cognitiveservices account deployment list -n <resource> -g <resource-group> --query "[].{deployment:name, model:properties.model.name}" -o table
```

### Google Vertex AI configuration

Select **Google Vertex AI** and enter JSON credentials with your Google Cloud project, location, and service account key:

```json
{
  "project": "my-gcp-project",
  "location": "us-central1",
  "googleCredentials": {
    "clientEmail": "kilo-byok@my-gcp-project.iam.gserviceaccount.com",
    "privateKey": "<service-account-private-key>"
  }
}
```

| Field | Required | Description |
|---|---|---|
| `project` | Yes | Your Google Cloud project ID |
| `location` | Yes | The Vertex AI location, such as `us-central1` or `global` |
| `googleCredentials.clientEmail` | Yes | The service account email from your JSON key |
| `googleCredentials.privateKey` | Yes | The private key from your JSON key, including the `BEGIN` and `END` lines |

Before you add the key:

- Enable the Vertex AI API on your Google Cloud project.
- Grant the service account permission to use Vertex AI, such as the Vertex AI User role.
- Create a JSON key for the service account. See [Google Vertex AI](/docs/ai-providers/vertex) for the GCP setup steps and model access requirements.

## How Bring Your Own Key works

These rules apply to saved API keys. Eligible requests use a connected ChatGPT subscription or a Claude billing link first.

- When you use the **Kilo Gateway** provider, Kilo checks if there's a BYOK key for the selected model's provider.
- If a matching BYOK key exists and the request is not served by a connected subscription like ChatGPT or a Claude billing link, the request is routed using your key.
- If the key is invalid, the request fails. It does not fall back to using Kilo's keys.
- Subscription-based providers (such as the Z.ai Coding Plan or Kimi Code) only expose the models included in that plan. Select one of those models to route traffic through your subscription.

## Local credentials and organization policy

BYOK keys saved on your Kilo account or organization are stored on Kilo and applied server-side by Kilo Gateway. They remain subject to organization model access policies.

Client-local credentials are configured directly in the client, such as local provider profiles, custom providers, direct provider API keys, and custom voice transcription endpoints. When an organization **Client configuration** policy sets **Disable client BYOK**, the extension and CLI block local provider, custom provider, and direct-key requests. In VS Code, custom voice transcription requests are also blocked, although the Speech to Text Base URL and API key fields remain visible in **Settings** > **Models**. Enforcement is fail-closed: if the client cannot verify the active policy, those credentials stay blocked. See [Managed permission policies](/docs/collaborate/enterprise/groups#managed-permission-policies).

## Using BYOK in the Extensions and CLI

- BYOK works with the Kilo Gateway provider. Users should ensure that is set as the active [provider](/docs/ai-providers).
- Kilo Gateway models that can use one of your enabled personal or organization BYOK providers display a `BYOK` badge in the model picker. The badge does not apply to models selected through other providers.
- Select a model with the `BYOK` badge, for example Claude Sonnet 4.5 if you configured BYOK for Anthropic, or GLM-4.7 if you configured the Z.ai Coding Plan.
- (Optional) Validate with the provider that traffic is being served by that key.
