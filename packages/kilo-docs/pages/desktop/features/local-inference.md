---
title: "Local inference"
description: "Run models on your own machine with the local model server in Kilo Desktop."
---

# Local inference

Run models on your own machine through a managed local model server, so you can work with a model without sending your prompts to a hosted provider.

{% callout type="info" %}
The local model server doesn't require a Kilo account. Downloading models from the Anaconda catalog requires an [Anaconda account](/docs/desktop/settings/general#account). The NVIDIA catalog is public and doesn't require an account.
{% /callout %}

## Set up a local model

Turn the server on and add a model from the [Local Model Server](/docs/desktop/settings/ai#local-model-server) settings:

- **Download one from the catalog.** Select **Add model → Catalog → Anaconda** to browse the Anaconda model catalog. Kilo Desktop recommends models that suit your hardware, estimates how well each one runs, and downloads the file for you.
- **Download an NVIDIA model.** On supported NVIDIA RTX GPUs on Windows and Linux, select **Add model → Catalog → NVIDIA** to browse the public NVIDIA catalog, backed by NVIDIA's local inference recipes. NVIDIA models run with those recipes, which supply automatic defaults for `llama.cpp` flags, context length, and sampling; your changes override the recipe values, and matching **Extra Arguments** override the recipe flags.
- **Import a GGUF file.** Select **Add model → Import → Local GGUF** to add a `.gguf` file that's already on your disk.

Eligible models downloaded with Anaconda Desktop may also be imported automatically. The settings cover the full set of server and per-model options.

## Pick it in chat

To use a local model in a chat, open the model picker, then select {% svgIcon src="/docs/img/desktop/server.svg" /%} **Local Model Server**. Selecting it can start the server. Choose an available model; it's prepared before your prompt runs. First use may take time while the runtime is installed and the model is prepared.

**Coding tools and instructions** is on by default, so the model receives Kilo's coding instructions and tools to edit files and run commands. For catalog models whose metadata indicates they don't support tool calling, it stays off and locked. Turn it off in the model's **General** settings for faster, chat-only replies; workspace instructions (`AGENTS.md`) are still sent, trimmed to fit the context length.

When coding tools are off, the composer shows a **Chat only** badge beside the model chip. Select it to open the **This model can only chat** popover. If you turned coding tools off yourself, the popover includes a **Turn on coding tools** link to the model's settings; models that don't support tool calling don't show this link. If a chat-only reply claims it completed work or says it can't act, Kilo shows a *No files were changed or commands run in this turn.* note beneath the reply.

## Connect other apps

The server's **Connect** panel provides an OpenAI-compatible HTTP address and API key. **Serve on local network** is off by default. If you enable it, use a trusted network and protect the key: HTTP is unencrypted, and copied request examples contain the key.

