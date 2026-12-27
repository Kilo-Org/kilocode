---
title: "Using Ollama with Kilo Code | Run Local Models"
description: "Run local AI models with Ollama in Kilo Code for offline, private coding. Setup guide for VS Code and the CLI."
sidebar_label: Ollama
---

# Using Ollama With Kilo Code

Kilo Code supports running models locally using Ollama. This provides privacy, offline access, and potentially lower costs, but requires more setup and a powerful computer. Local Ollama is not a built-in provider, so you configure it as a custom OpenAI-compatible provider with an explicit model list and your local base URL.

**Website:** [https://ollama.com/](https://ollama.com/)

{% callout type="info" title="Local Ollama vs. Ollama Cloud" %}
**Local Ollama** is not included in Kilo's built-in provider catalog. Configure a custom provider with the provider ID `ollama` and the OpenAI-compatible API to use a local Ollama daemon started with `ollama serve`. The provider needs an explicit `models` entry and connects to `http://127.0.0.1:11434/v1`. This keeps the `ollama/<model_name>` format, for example `ollama/qwen3-coder:30b`.

**Ollama Cloud** is a separate hosted provider (`ollama-cloud`) available through Kilo Gateway and BYOK flows. It does not connect to `http://127.0.0.1:11434`.
{% /callout %}

<!-- <image src="/docs/img/providers/ollama-devstral-snake.png" alt="Vibe coding a Snake game using devstral" width="500" />
*Vibe coding a Snake game using devstral* -->

## Managing Expectations

The LLMs that can be run locally are generally much smaller than cloud-hosted LLMs such as Claude and GPT and the results will be much less impressive.
They are much more likely to get stuck in loops, fail to use tools properly or produce syntax errors in code.
More trial and error will be required to find the right prompt.
Running LLMs locally is often also not very fast.
Using simple prompts, keeping conversations short and disabling MCP tools can result in a speed-up.

## Hardware Requirements

You will need a GPU with a large amount of VRAM (24GB or more) or a MacBook with a large amount of unified RAM (32GB or more) to run the models discussed below at decent speed.

## Selecting a Model

Ollama supports many different models.
You can find a list of available models on the [Ollama website](https://ollama.com/library).

For the Kilo Code agent the current recommendation is `qwen3-coder:30b`. `qwen3-coder:30b` sometimes fails to call tools correctly (it is much more likely to have this problem than the full `qwen3-coder:480b` model). As a mixture-of-experts model, this could be because it activated the wrong experts. Whenever this happens, try changing your prompt or use the Enhance Prompt button.

An alternative to `qwen3-coder:30b` is `devstral:24b`. For other features of Kilo Code such as Enhance Prompt or Commit Message Generation smaller models may suffice.

## Setting up Ollama

To set up Ollama for use with Kilo Code, follow the instructions below.

### Download and Install Ollama

Download the Ollama installer from the [Ollama website](https://ollama.com/) (or use the package manager for your operating system). Follow the installation instructions, then make sure Ollama is running:

```bash
ollama serve
```

### Download a Model

To download a model, open a second terminal (`ollama serve` needs to be running) and run:

```bash
ollama pull <model_name>
```

For example:

```bash
ollama pull qwen3-coder:30b
```

### Configure the Context Size

By default Ollama truncates prompts to a very short length, [as documented here](https://github.com/ollama/ollama/blob/4383a3ab7a075eff78b31f7dc84c747e2fcd22b8/docs/faq.md#how-can-i-specify-the-context-window-size).

You need to have at least 32k to get decent results, but increasing the context size increases memory usage and may decrease performance, depending on your hardware.

Two settings are involved:

- **Ollama's server-side context length** controls how much of the prompt Ollama accepts. Raise it for the model, for example by setting the `OLLAMA_CONTEXT_LENGTH` environment variable before starting Ollama:

  ```bash
  OLLAMA_CONTEXT_LENGTH=32768 ollama serve
  ```

  Alternatively, add `PARAMETER num_ctx 32768` to a custom Modelfile.

- **Kilo's `limit.context`** tells Kilo how large the model's context window is, so compaction and token accounting match the model. It is not sent to Ollama. Set it under `provider.ollama.models.<model>` in your `kilo.json` config file. See [Token Limits](/docs/code-with-ai/agents/custom-models#token-limits-limit) for details.

### Configure the Timeout

By default, API requests time out after 5 minutes. Local models can be slow, so if you hit this timeout, increase it with `provider.ollama.options.timeout` in your `kilo.json` config file. The value is in milliseconds, or use `false` to disable the timeout. Add the option to your custom Ollama provider configuration:

```jsonc
{
  "provider": {
    "ollama": {
      "npm": "@ai-sdk/openai-compatible",
      "models": {
        "qwen3-coder:30b": {
          "name": "Qwen3 Coder 30B",
          "tool_call": true,
          "limit": {
            "context": 32768,
            "output": 8192,
          },
        },
      },
      "options": {
        "baseURL": "http://127.0.0.1:11434/v1",
        "timeout": 600000,
      },
    },
  },
}
```

### Configure Kilo Code

{% tabs %}
{% tab label="VSCode" %}

Local Ollama is not in the built-in provider list, so add it as a custom provider instead of selecting a catalog entry:

1. Open **Settings** (gear icon) and go to the **Providers** tab.
2. Scroll to the bottom and click **Custom provider**.
3. Set **Provider ID** to `ollama` and **Display name** to Ollama.
4. Select **OpenAI Compatible** as the **Provider API**.
5. Set **Base URL** to `http://127.0.0.1:11434/v1`, changing the host if Ollama runs elsewhere.
6. Leave **API key** empty or enter any non-empty value since local Ollama does not require one.
7. Add at least one model, for example `qwen3-coder:30b`. The model ID must match the name Ollama serves.
8. Click **Submit** to save.

The extension stores your provider credentials in Kilo's `auth.json` credential store, not in `kilo.json`. For token limits, timeout, and further models, edit your provider configuration directly — see the **CLI** tab for the file format.

{% /tab %}
{% tab label="CLI" %}

Local Ollama is not in the built-in provider catalog, so define a custom provider with the ID `ollama` in your config file. You must define at least one model under `provider.ollama.models`; without a `models` entry, Kilo has no selectable models for the provider. No API key is needed since Ollama runs locally.

Use `ollama/<model_name>` for the selected model. If you see `ollama-cloud/...`, you are using the hosted provider instead of your local Ollama server.

**Config file** (`~/.config/kilo/kilo.json` or `./kilo.json`):

```jsonc
{
  "provider": {
    "ollama": {
      "npm": "@ai-sdk/openai-compatible",
      "models": {
        "qwen3-coder:30b": {
          "name": "Qwen3 Coder 30B",
          "tool_call": true,
          "limit": {
            "context": 32768,
            "output": 8192,
          },
        },
      },
      "options": {
        "baseURL": "http://127.0.0.1:11434/v1",
      },
    },
  },
}
```

Then set your default model:

```jsonc
{
  "model": "ollama/qwen3-coder:30b",
}
```

{% /tab %}
{% /tabs %}

## Using Custom or Unlisted Models

To add another Ollama model, add an entry under `provider.ollama.models` whose key matches the model name Ollama serves. For example:

```jsonc
{
  "model": "ollama/my-finetune:latest",
  "provider": {
    "ollama": {
      "npm": "@ai-sdk/openai-compatible",
      "models": {
        "my-finetune:latest": {
          "name": "My Fine-tuned Model",
          "tool_call": true,
          "limit": {
            "context": 32768,
            "output": 8192,
          },
        },
      },
      "options": {
        "baseURL": "http://127.0.0.1:11434/v1",
      },
    },
  },
}
```

See [Custom Models](/docs/code-with-ai/agents/custom-models) for the full list of configuration fields and more examples.

## Further Reading

Refer to the [Ollama documentation](https://ollama.com/docs) for more information on installing, configuring and using Ollama.
