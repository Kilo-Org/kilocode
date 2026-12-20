---
title: "Using SAP AI Core with Kilo Code"
description: "Connect SAP AI Core to Kilo Code to use enterprise foundation models from your SAP BTP account. Setup and authentication guide."
sidebar_label: SAP AI Core
---

# Using SAP AI Core With Kilo Code

Kilo Code supports accessing models through SAP AI Core, a service in the SAP Business Technology Platform that lets you efficiently run AI scenarios in a standardized, scalable, and hyperscaler-agnostic manner.

**Website:** [https://help.sap.com/docs/sap-ai-core](https://help.sap.com/docs/sap-ai-core)

## Prerequisites

- **SAP BTP Account:** You need an active SAP Business Technology Platform account.
- **SAP AI Core Service:** You must have access to the SAP AI Core service in your BTP subaccount.
- **Service Instance:** Create a service instance of SAP AI Core with appropriate service plan.
- **Service Key:** Generate a service key for your SAP AI Core service instance to obtain the required credentials.

## Getting credentials

To use SAP AI Core with Kilo Code, you'll need to create a service key for your SAP AI Core service instance:

1. **In SAP BTP cockpit:**
   - Navigate to your subaccount
   - Go to "Services" → "Instances and Subscriptions"
   - Find your SAP AI Core service instance
   - Create a new service key

2. **Copy the service key JSON:**
   The service key contains the connection details and OAuth2 credentials that Kilo Code needs. Copy the complete service key JSON object rather than entering individual fields such as the Client ID, Client Secret, Auth URL, or Base URL separately. The JSON may include an optional resource group, which defaults to `"default"`.

## Configuration in Kilo Code

{% tabs %}
{% tab label="VS Code" %}

Open **Settings** (gear icon) and go to the **Providers** tab to add SAP AI Core. Paste the complete SAP AI Core service key JSON into the **SAP AI Core API key** field.

The extension stores this credential in Kilo's credential store, not in your `kilo.json` config file.

{% /tab %}
{% tab label="CLI" %}

SAP AI Core authenticates with the service key JSON. Set the credentials as environment variables or reference the provider in your config file.

**Environment variables:**

```bash
export AICORE_SERVICE_KEY='{"your": "service-key-json"}'
export AICORE_DEPLOYMENT_ID="your-deployment-id"
export AICORE_RESOURCE_GROUP="your-resource-group"
```

`AICORE_SERVICE_KEY` is required. `AICORE_DEPLOYMENT_ID` and `AICORE_RESOURCE_GROUP` are optional; when a service key is present, the provider passes these values to the SAP AI SDK.

**Config file** (`~/.config/kilo/kilo.json` or `./kilo.json`):

```jsonc
{
  "provider": {
    "sap-ai-core": {},
  },
}
```

Then set your default model:

```jsonc
{
  "model": "sap-ai-core/model-name",
}
```

{% /tab %}
{% /tabs %}

## Tips and notes

- **Authentication:** SAP AI Core authenticates using the service key JSON, which contains the OAuth2 credentials and API endpoint.
- **Resource groups:** If you use multiple resource groups, set `AICORE_RESOURCE_GROUP` to the appropriate resource group. Otherwise, the provider uses the `"default"` resource group.
- **Deployments:** Models are resolved through the SAP AI provider SDK using the requested model ID. You may need an active deployment for the model you select; set `AICORE_DEPLOYMENT_ID` when your setup requires a specific deployment.
- **Permissions:** Ensure your service key has the necessary permissions to access the models you want to use.

## Troubleshooting

### Common issues

1. **Authentication failures:**
   - Verify that you pasted the complete service key JSON, including all fields.
   - Ensure your service key hasn't expired.
   - Confirm that `AICORE_SERVICE_KEY` is set in the CLI environment, or that the credential is saved in the VS Code extension.

2. **No models available:**
   - Check that you have the necessary permissions in your resource group.
   - Verify that the service key is valid and points to the correct SAP AI Core instance.
   - Ensure the model you want to use has an active deployment if your SAP AI Core setup requires one.

3. **Resource group issues:**
   - Verify you're using the correct resource group. Set `AICORE_RESOURCE_GROUP` if you need a group other than `"default"`.

## Getting started

To get started with SAP AI Core:

1. Set up your SAP BTP account and access the SAP AI Core service.
2. Create a service instance and generate a service key.
3. Copy the complete service key JSON.
4. Configure Kilo Code with your service key: paste it into the SAP AI Core API key field in VS Code, or set `AICORE_SERVICE_KEY` for the CLI.
5. Select an appropriate model and start coding.

For detailed setup instructions and service configuration, visit the [SAP AI Core documentation](https://help.sap.com/docs/sap-ai-core).
