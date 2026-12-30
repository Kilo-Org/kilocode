---
title: "AI settings"
description: "Configure agent behavior, AI providers, and the local model server in Kilo Desktop."
---

# AI settings

Open Settings with the {% svgIcon src="/docs/img/desktop/settings.svg" /%} gear at the bottom of the sidebar or with ⌘, (macOS) or Ctrl+, (Windows/Linux), and use **Search settings** to jump to a section or an individual setting. See [General settings](/docs/desktop/settings/general) for more ways to open and navigate Settings. The **AI** settings cover agent behavior, AI providers, and the local model server.

## Agent behavior

The **Agent Behavior** section is where you review and install the [agents](/docs/code-with-ai/agents/using-agents), [skills](/docs/customize/skills), and [MCP servers](/docs/automate/mcp/what-is-mcp) Kilo can use.

Installed items are grouped by type, and you can search them or filter by **Agents**, **MCPs**, or **Skills**. The {% svgIcon src="/docs/img/desktop/list-filter.svg" /%} filter menu groups filters under **Show** (**User** and **Built-in**), **Workspaces**, and **Reset filters**. Each item shows the workspaces it applies to (such as **All workspaces**) and its author; remote MCP servers also show a **Remote** badge.

Expand an item to see its details and to remove it. MCP cards and expanded location rows show the server's status: **Connected**, **Disabled**, **Needs sign-in** (or **Sign in**), **Needs attention** (or **Failed**), or **Requires setup**. Use **Refresh** in the section header to re-check all installed items for changes. The **Refresh tools** action appears on an MCP card header when it has a single available location or uses a built-in server, and on each expanded location row, to refresh the tools for that MCP.

Select **+ Add** to open the **Kilo Marketplace**, where you can browse specialized agents, skills, and MCPs by category and install them. See [Marketplace](/docs/customize/marketplace) for the full catalog and how installing works.

Before an MCP is installed, Kilo shows exactly what it will add so you can review it:

- For an MCP that runs on your computer, the **Command** it starts and any **Environment** variables.
- For a remote MCP, the server **Address** and any **Headers**.
- When an MCP offers more than one way to run, an **Install method** choice.

A warning explains what kind of access you're granting (for example, *This MCP is started via a command on your computer*). If the MCP's configuration changes after you review it, Kilo refuses the install so you can check the new version first.

If the program an MCP needs isn't installed (for example `npx`), you'll see **This MCP server won't start yet**, with install commands you can copy for your OS. Select **Fix in chat** to have the agent help you install it.

## AI providers

The **AI Providers** section lists your enabled AI providers, and **Add AI Provider** (top-right) connects a new one.

The **Kilo Gateway** is the default path to models. When you're signed in it shows your account email and available balance; when you're signed out, use **Sign in**. Manage your account from the [Account](/docs/desktop/settings/general#account) section.

Other providers appear below the gateway:

- **Providers you add** — providers you connect with an API key or by signing in. Each has a delete action; providers connected with an API key can also be edited.
- **System credentials** — some providers (such as **Amazon Bedrock**) connect automatically using credentials already on your machine rather than a stored API key. Expand the card to see the environment variables that were detected (for example, `AWS_PROFILE`). These are managed outside the app, so they can't be edited or removed here.

Local models are managed in the [Local model server](#local-model-server) section.

To add a provider, select **Add AI Provider** and either:

- **Choose a provider**. **Recommended** lists popular providers you haven't connected yet, such as **Amazon Bedrock**, **Anthropic**, **OpenAI**, **Google**, **OpenRouter**, and **Vercel**. Use **Search providers...** to find any other provider. Depending on the provider, paste its **API key**, enter the credentials it asks for (for example, AWS credentials for Amazon Bedrock), or sign in with an existing subscription. Providers that offer more than one way to connect ask you to select a login method; for example, OpenAI offers **ChatGPT Pro/Plus (browser)**. Signing in opens your browser: confirm the code shown in the dialog, or paste the authorization code back into it and select **Connect**.
- **Add a custom provider** with **Custom provider** for any OpenAI- or Anthropic-compatible endpoint. To enable a custom AI provider, you'll need:
    - The **Provider name**.
    - An **API format**: **OpenAI Compatible** (the default), **OpenAI Responses**, or **Anthropic Messages**.
    - A **Base URL** that starts with `http://` or `https://`.
    - An optional **API key**, only needed when the endpoint requires authentication.
    - A **Models** list with at least one entry. Each model has a **Model ID**, a required **Context**, an optional **Max output**, and **Reasoning** and **Images** toggles; use the **Remove** action to delete a model. The **All models** toggles turn **Reasoning** or **Images** on or off for every model at once.

    Select **Load models from server** to query the endpoint's model list at `<Base URL>/models`, then search the results and add one or more models. The action is enabled only when the **Base URL** is a valid `http://` or `https://` URL. If loading fails, Kilo shows an actionable error with **Try again**. You can still add models by **Model ID** manually.

    **Context** is required for every model before you can save. Enter a whole number from **256** to **1,048,576** tokens using digits, optional thousands separators, or a `K` suffix (`64K` equals `65,536`). A missing **Context** blocks saving, and Kilo uses the value for conversation compaction.

    When you add a model, Kilo tries to detect its context window automatically from **llama.cpp** and **vLLM** servers. You can also select the detect button beside the **Context** field to retry detection. Detection shows **Context from server** with the detected value or **Context not detected** when the server doesn't report one. **Save** is disabled while detection runs. If the server connection changes, Kilo clears detected contexts and keeps values you entered manually.

    **Max output** is optional. When you set it, enter a whole number from **1** to **1,048,576** tokens that is no more than half the model's **Context**. When you leave it blank, Kilo reserves a fifth of the **Context** for replies, up to **32,000** tokens.

    Before saving, Kilo validates the form: the **Provider name** and an `http://` or `https://` **Base URL** are required, at least one model is required, **Model ID** values must be unique, and token limits must be whole numbers in range.

    **Advanced settings** adds custom request headers. Each header requires both a name and a value, and header names must be unique (case-insensitive). Use `{env:MY_API_TOKEN}` in a header value to pull a secret from the environment.

Hosted models run through the gateway, so signing in is required to use them.

For details on the gateway itself, see [Models & Providers](/docs/gateway/models-and-providers).

## Local model server

The **Local Model Server** section manages a server that runs models on your own machine and makes them available to Kilo through an OpenAI-compatible endpoint. The toggle at the top starts and stops the server; the status beside it reads **Idle**, **Starting…**, or **Running**.

**System Monitor** shows live **CPU**, **RAM**, and **GPU** usage so you can gauge how much headroom a model has.

**Connect** holds the details an external client needs once the server is running: a copyable **Server Address** (for example `http://127.0.0.1:51009/v1`) and a masked **API Key**. Both read *Unavailable* until the server starts. {% svgIcon src="/docs/img/desktop/cable.svg" /%} **Request info** opens example request URLs and `curl` commands for the endpoints.

**Models** lists the models you've added and lets you configure each one. Select **Add model** and choose:

- **Catalog → Anaconda** — opens the **Anaconda Model Catalog**, where you can browse and download models from Anaconda. See [Model catalog](#model-catalog).
- **Catalog → NVIDIA** — available on supported NVIDIA RTX GPUs on Windows and Linux; opens the public **NVIDIA Model Catalog**, backed by NVIDIA's local inference recipes.
- **Import → Local GGUF** — adds a model from a `.gguf` file on disk.

Once you have models, use **Search models** and the source filter (**All models**, **Catalog models**, or **Imported models**) to narrow the list. Each model shows whether it's **Loaded** or **Not loaded**. Its {% svgIcon src="/docs/img/desktop/ellipsis.svg" /%} menu can **Remove from model server** or reveal the file on disk. For a model you downloaded from the catalog, it can also **Delete downloaded model**, which removes the file from your computer; you can download it again later. Expand a catalog model and select **View in catalog** to open its catalog entry.

### Model catalog

The local model server doesn't require a Kilo account. The **Anaconda Model Catalog** lists models available through your Anaconda account. If you aren't signed in, select **Sign in to Anaconda**. Kilo Desktop opens your browser to finish signing in, and the button reads **Waiting for browser…** until you do; select **Cancel** to stop. You can also sign in from [Account](/docs/desktop/settings/general#account).

- **Recommended Models** suggests **Chat & coding** and **Lightweight models** that suit your machine.
- **Search models** matches names, publishers, descriptions, licenses, tags, and quantizations. The sort button orders the list by **Newest**, **Estimated performance**, **Fastest**, **Largest**, or **Smallest**.
- Each model shows its capabilities (**Chat**, **Tool calling**, **Vision**, **Embedding**) and an estimate of how it runs on your machine, from **Runs Great** to **Too Heavy**, with approximate tokens per second.

Select a model to see its **Details**: a description, **Parameters**, **Context Window**, **License**, **Purpose**, and **Capabilities**. To download it, go to **Add to model server**, choose a quantization (each one shows its file size), and select **Add model**. Kilo Desktop picks the quantization that best fits your hardware by default, and you can't add one that needs more memory than your machine can safely use.

The **NVIDIA Model Catalog** is public and requires no account. It's available on supported NVIDIA RTX GPUs on Windows and Linux and is backed by NVIDIA's local inference recipes.

While the file downloads, the model shows **Downloading** with a percentage; select {% svgIcon src="/docs/img/desktop/x.svg" /%} to cancel. Kilo Desktop retries when the connection drops, and if a download stops, for example because you quit the app, adding the model again continues where it left off. The model shows **Verifying** while Kilo Desktop checks the finished file, and **Added** when it's ready. If a download fails — for example, because there isn't enough disk space — the error appears below the quantization, and you can select **Try again**.

### Model settings

Select a model to open its settings, grouped into **General**, **Sampling**, and **Advanced** tabs. Every control has an automatic default so you only change what you need. Models with a launch recipe, such as NVIDIA catalog models, start from the recipe's defaults for `llama.cpp` flags, context length, and sampling. Your changes override the recipe values, and matching **Extra Arguments** override the recipe flags. After making a change, you can select the {% svgIcon src="/docs/img/desktop/rotate-ccw.svg" /%} reset button next to a control to return it to the default. Changes save automatically.

**General**

- **Coding tools and instructions** — on by default, so the model receives Kilo's coding instructions and tools to edit files and run commands. Turn it off for faster, chat-only replies; workspace instructions (`AGENTS.md`) are still sent, trimmed to fit the context length. For catalog models whose metadata indicates they don't support tool calling, this stays off and locked.
- **Context length** — the maximum number of tokens the model holds at once, including the conversation so far and the response being generated. Defaults to **64K** (**65,536** tokens), capped by the model's catalog maximum when that's lower, unless a launch recipe or an **Extra Arguments** context flag overrides it. Larger values use more memory and can slow generation. Ranges from **256** to **1,048,576** tokens. If you set a value above a catalog model's known maximum, your value is kept and Desktop warns that replies may degrade past that limit. When coding tools are on, context length drives Kilo's automatic conversation compaction: it reserves 20% of the context for output when **Max tokens** is unlimited and uses Desktop's default 80% compaction threshold unless configured otherwise. With coding tools off, the model compacts only when `llama.cpp` reports a context overflow.
- **Temperature** — how random the output is. Lower values are more predictable and focused; higher values are more varied and creative. Ranges from **0** to **2**.
- **Max tokens** — the maximum number of tokens the model generates in a single response. Unlimited by default; ranges from **1** to **1,048,576**.

**Sampling**

- **Top P** — limits sampling to the most likely tokens whose probabilities add up to this value (nucleus sampling). Lower values keep output focused; higher values allow more variety. Ranges from **0** to **1**.
- **Top K** — limits sampling to this many of the most likely tokens; **0** removes the limit. Ranges from **0** to **100**.
- **Min P** — drops tokens whose probability is below this fraction of the most likely token's probability. Ranges from **0** to **1**.
- **Repetition penalty** — discourages repeating the same sequences of tokens. Higher values penalize repetition more; **1** disables it. Ranges from **0** to **2**.
- **Presence penalty** — nudges the model toward tokens it hasn't used yet, encouraging new topics; **0** disables it. Ranges from **0** to **2**.

**Advanced**

- **Extra Arguments** — pass `llama.cpp` flags exactly as you would on the command line (for example `--n-gpu-layers 99`). Matching flags override the settings in the other tabs and launch recipe defaults; app-managed flags are refused.

### Runtime settings

**Runtime** controls how the server itself runs:

- **Server port** — leave blank to pick an available port automatically or enter a specific port.
- **Models kept loaded** — keep **One model** loaded to save memory, or **All models** you use.
- **Serve on local network** — let trusted devices on your Wi-Fi or LAN connect.

See [Local inference](/docs/desktop/features/local-inference) for how local models appear in chats.
