---
title: "Codebase Indexing"
description: "Index your codebase for improved AI understanding"
---

# Codebase Indexing

Codebase Indexing enables semantic code search across your entire project using AI embeddings. Instead of searching for exact text matches, it understands the _meaning_ of your queries, helping Kilo Code find relevant code even when you don't know specific function names or file locations.

{% callout type="info" title="Opt-in indexing" %}
Codebase Indexing is disabled by default. It starts only after you enable indexing globally or for an individual project. Configuring an embedding provider without enabling one of those toggles does not start indexing.
{% /callout %}

## What It Does

When enabled, the indexing system:

1. **Parses your code** using Tree-sitter to identify semantic blocks (functions, classes, methods)
2. **Creates embeddings** of each code block using AI models
3. **Stores vectors** in a vector database for fast similarity search
4. **Provides the [`semantic_search`](/docs/automate/tools/semantic-search) tool** to Kilo Code for intelligent code discovery

This enables natural language queries like "user authentication logic" or "database connection handling" to find relevant code across your entire project.

## Key Benefits

- **Semantic Search**: Find code by meaning, not just keywords
- **Enhanced AI Understanding**: Kilo Code can better comprehend and work with your codebase
- **Cross-Project Discovery**: Search across all files, not just what's open
- **Pattern Recognition**: Locate similar implementations and code patterns

## Setup

{% tabs %}
{% tab label="VSCode" %}

### Configure indexing

1. Open Kilo Code **Settings** → **Indexing**, or click the indexing indicator at the bottom of the prompt input panel.
2. Choose **Global** under **Configuration scope** and turn on **Enable globally** to index every workspace, or choose **Local** and turn on **Enable for this project** to index only the current workspace. Both toggles are off until explicitly enabled.
3. Pick an **Embedding Provider**. To use Kilo-hosted embeddings, select **Kilo** (available when signed in to Kilo); no provider-specific fields are prompted. Other providers require their own settings, such as an API key or base URL.
4. Pick a **Vector Store** (`LanceDB` or `Qdrant`) and configure it.
5. Optionally adjust **Tuning Parameters** (search score, batch size, retries, max results).
6. Save to start the initial scan.

You can also edit the `indexing` section in `kilo.jsonc` directly:

```json
{
  "indexing": {
    "enabled": true,
    "provider": "openai",
    "model": "text-embedding-3-small",
    "fileExtensions": [".php", ".js", ".css"],
    "vectorStore": "lancedb",
    "openai": { "apiKey": "sk-..." },
    "lancedb": {}
  }
}
```

To select the built-in Kilo provider, set `provider` to `"kilo"`. It authenticates through your Kilo account and requires no provider-specific credentials:

```json
{
  "indexing": {
    "enabled": true,
    "provider": "kilo"
  }
}
```

### Embedding providers

| Provider | How to use | Notes |
|---|---|---|
| **Kilo** | Kilo account sign-in | Built-in hosted provider. No provider-specific fields or vector dimension are prompted. Selected by default when signed in to Kilo and no other provider is configured. |
| **OpenAI** | API key | Default model: `text-embedding-3-small`. `text-embedding-3-large` for higher accuracy. |
| **Ollama** | Local base URL | No API costs. Runs fully offline. |
| **OpenAI-Compatible** | Base URL + optional API key | For self-hosted or third-party OpenAI-compatible endpoints, including unauthenticated local servers. |
| **Gemini** | Google AI API key | Supports `gemini-embedding-001` and other Gemini embedding models. |
| **Mistral** | API key from [Mistral Studio](https://console.mistral.ai/api-keys/) | Use a standard Studio API key, as described on the [Mistral provider page](/docs/ai-providers/mistral#getting-an-api-key). |
| **Vercel AI Gateway** | API key | Routes requests through [Vercel AI Gateway](https://vercel.com/docs/ai-gateway). |
| **AWS Bedrock** | AWS region + profile | Uses the AWS SDK credential chain. |
| **OpenRouter** | API key (optional specific provider) | Routes through [OpenRouter](https://openrouter.ai/). |
| **Voyage** | API key | Voyage `voyage-code-3` is tuned for code. |

### Vector stores

- **LanceDB** (default). Embedded and file-based, with no server to run. Stores data under your Kilo data directory by default.
- **Qdrant**. External server recommended for team deployments and larger codebases. See [Setting Up Qdrant](#setting-up-qdrant).

{% callout type="warning" title="Intel Macs" %}
LanceDB does not support Intel Macs. Select **Qdrant** and configure a Qdrant server instead.
{% /callout %}

{% callout type="tip" %}
For a fully local, zero-cost setup, combine **Ollama** (embeddings) with **LanceDB** (vector store — no separate server needed).
{% /callout %}

### Status indicator

The prompt input panel shows a compact indexing status indicator that reflects the current state (Standby / In Progress / Complete / Error) along with progress when scanning or embedding.

{% /tab %}
{% tab label="CLI" %}

### Configure indexing

The `/indexing` command (and aliases `/index`, `/embedding`) is available when the indexing plugin is installed. Indexing remains disabled until it is enabled globally or for the current project.

Open a Kilo TUI session and run:

```text
/indexing
```

(aliases: `/index`, `/embedding`)

This opens an interactive configuration dialog where you can:

- **Toggle** indexing on/off
- Choose an **Embedding Provider**. **Kilo** uses your Kilo account sign-in and prompts for no provider fields; other providers prompt for their settings (API key, base URL, AWS region, etc.)
- Set the **Embedding Model** (blank = provider default)
- Set the **Vector Dimension** (blank = auto-detect from the model)
- Choose a **Vector Store** (`LanceDB` or `Qdrant`) and configure its connection
- Adjust **Tuning Parameters** (search threshold, batch size, retries, max results)

All changes are written to your `kilo.jsonc` config and take effect immediately.

You can also edit the `indexing` section directly. This is the full shape of the section:

```json
{
  "indexing": {
    "enabled": true,
    "provider": "voyage",
    "model": "voyage-code-3",
    "dimension": 1024,
    "vectorStore": "lancedb",
    "voyage": {
      "apiKey": "pa-..."
    },
    "lancedb": {},
    "fileExtensions": [".php", ".js", ".css"],
    "searchMinScore": 0.4,
    "searchMaxResults": 50,
    "embeddingBatchSize": 60,
    "scannerMaxBatchRetries": 3
  }
}
```

To select the built-in Kilo provider, set `provider` to `"kilo"`. It authenticates through your Kilo account and needs no provider-specific credentials:

```json
{
  "indexing": {
    "enabled": true,
    "provider": "kilo"
  }
}
```

### Embedding providers

| Provider | Config key | Settings | Notes |
|---|---|---|---|
| **Kilo** | `kilo` | Kilo account sign-in | Built-in hosted provider; no provider fields are prompted. Selected by default when signed in to Kilo and no other provider is configured. Authenticates with your Kilo account; `indexing.kilo` config overrides are not used. |
| **OpenAI** | `openai` | `{ apiKey }` | Default: `text-embedding-3-small`. |
| **Ollama** | `ollama` | `{ baseUrl }` | No API costs. Runs fully offline. |
| **OpenAI-Compatible** | `openai-compatible` | `{ baseUrl, apiKey?, documentPrompt?, queryPrompt? }` | For self-hosted or third-party endpoints, including unauthenticated local servers. |
| **Gemini** | `gemini` | `{ apiKey }` | Supports `gemini-embedding-001`. |
| **Mistral** | `mistral` | `{ apiKey }` | Use a standard [Mistral Studio](https://console.mistral.ai/api-keys/) API key, as described on the [Mistral provider page](/docs/ai-providers/mistral#getting-an-api-key). |
| **Vercel AI Gateway** | `vercel-ai-gateway` | `{ apiKey }` | Routes through [Vercel AI Gateway](https://vercel.com/docs/ai-gateway). |
| **AWS Bedrock** | `bedrock` | `{ region, profile }` | Uses AWS SDK credential chain. |
| **OpenRouter** | `openrouter` | `{ apiKey, specificProvider? }` | Routes through [OpenRouter](https://openrouter.ai/). |
| **Voyage** | `voyage` | `{ apiKey }` | `voyage-code-3` is tuned for code. |

### Vector stores

- `lancedb` uses `{ directory? }` and is the default. It is embedded and file-based, with no server to run. Kilo uses its data directory when `directory` is omitted.
- `qdrant` uses `{ url?, apiKey? }`. See [Setting Up Qdrant](#setting-up-qdrant).

{% callout type="tip" %}
For a fully local, zero-cost setup, combine **Ollama** (embeddings) with **LanceDB** (vector store — no separate server needed).
{% /callout %}

### Status indicator

When the indexing plugin is active, the TUI session sidebar shows a **Code Indexing** section with a colored dot and a live status label:

- **In Progress**: Shows the percentage and file counts when known, for example `42% (21/50 files)`. Shows only the percentage when the total file count is unknown, or `In progress` when no percentage is available yet.
- **Complete**: `Complete`
- **Standby**: `Standby`
- **Disabled**: `Disabled`
- **Error**: The backend error message, falling back to `Failed` when no message is provided

If the backend status message adds detail beyond the label, it appears on a separate muted line below the label.

{% /tab %}
{% /tabs %}

## OpenAI-compatible prompt names

Some embedding models use different instructions for source code and search queries. If your OpenAI-compatible endpoint supports the `prompt_name` request field, set **Document Prompt Name** and **Query Prompt Name** in the VS Code Indexing settings, or configure `documentPrompt` and `queryPrompt` in `kilo.jsonc`.

Kilo sends the document prompt during the initial scan and subsequent file updates, and the query prompt when searching. Prompt names are optional and case-sensitive. When a setting is omitted, Kilo sends no `prompt_name` for that operation, preserving the endpoint's default behavior. In JSON configuration, an explicit empty string sends `"prompt_name": ""`, which endpoints such as Gufo use to disable a server default. Clearing a prompt field in the settings UI removes the setting.

### Gufo with EmbeddingGemma 2

Use a Gufo build that includes [named prompt support, contributed by jabata in PR #823](https://github.com/gufo-org/gufo/pull/823). Keep the model's `config_sentence_transformers.json` in its checkpoint directory, because Gufo reads the available prompts from that file.

```bash
gufo serve embedding --model /path/to/embeddinggemma-2 --port 8080
```

Add these settings to your global or project `kilo.jsonc`:

```json
{
  "indexing": {
    "enabled": true,
    "provider": "openai-compatible",
    "model": "embeddinggemma-2",
    "dimension": 768,
    "vectorStore": "lancedb",
    "openai-compatible": {
      "baseUrl": "http://127.0.0.1:8080/v1",
      "documentPrompt": "document",
      "queryPrompt": "CodeRetrieval"
    }
  }
}
```

Use the Gufo host reachable from the extension's backend. In a remote VS Code window, `127.0.0.1` refers to the remote machine. The model ID must match Gufo's served model name. Keep all 768 dimensions for maximum embedding quality.

Gufo applies `title: none | text: ` to code chunks and `task: code retrieval | query: ` to searches. Kilo sends the original text, so do not also prepend these prefixes yourself. Both named settings override Gufo's global default for their respective operations; a single `--default-prompt-name` cannot choose the correct prompt for both operations.

Changing `documentPrompt` makes the existing index incompatible and rebuilds its vectors. Changing only `queryPrompt` does not require re-embedding documents. If you change the model or document formatting on the server without changing Kilo's configuration, rebuild the index yourself so searches do not mix incompatible vectors.

## Setting Up Qdrant

If you choose **Qdrant** as your vector store, you need a running Qdrant server.

### Quick Local Setup

**Using Docker:**

```bash
docker run -p 6333:6333 qdrant/qdrant
```

**Using Docker Compose:**

```yaml
version: "3.8"
services:
  qdrant:
    image: qdrant/qdrant
    ports:
      - "6333:6333"
    volumes:
      - qdrant_storage:/qdrant/storage
volumes:
  qdrant_storage:
```

### Production Deployment

For team or production use:

- [Qdrant Cloud](https://cloud.qdrant.io/) — managed service
- Self-hosted on AWS, GCP, or Azure
- Local server with network access for team sharing

## Understanding Index Status

The interface shows real-time status:

- **Standby**: Not running, awaiting configuration or paused
- **In Progress**: Currently processing files (with a progress percentage and `processed/total` count)
- **Complete**: Up-to-date and ready for searches
- **Error**: Failed state, with an error message
- **Disabled**: Indexing is turned off or not yet configured

## How Files Are Processed

### Smart Code Parsing

- **Tree-sitter Integration**: Uses AST parsing to identify semantic code blocks
- **Language Support**: Broad language coverage via Tree-sitter — C, C#, C++, CSS, Elisp, Elixir, Go, HTML, Java, JavaScript, Kotlin, Lua, OCaml, PHP, Python, Ruby, Rust, Scala, Solidity, Swift, SystemRDL, TLA+, TOML, TSX, TypeScript, Vue, Zig, and more
- **Markdown Support**: Dedicated parser for markdown and documentation
- **Fallback**: Line-based chunking for unsupported file types
- **Block Sizing**:
  - Minimum: 100 characters
  - Maximum: 1,000 characters
  - Splits large functions intelligently

### Automatic File Filtering

Set `indexing.fileExtensions` to a non-empty array to index only the listed file extensions. Values are case-insensitive and may be written with or without a leading dot. When this setting is omitted, Kilo uses its built-in language list. Configured text formats without a Tree-sitter parser use line-based fallback chunking.

```json
{
  "indexing": {
    "fileExtensions": [".php", ".js", ".css"]
  }
}
```

The configured list replaces the built-in defaults rather than adding to them. Clear the field in the settings UI to restore the defaults, or to inherit the global list from project scope.

The indexer automatically excludes:

- Binary files and images
- Large files (&gt;1MB)
- Git repositories (`.git` folders)
- Dependencies (`node_modules`, `vendor`, etc.)
- Files matching `.gitignore` and [`.kilocodeignore`](/docs/customize/context/kilocodeignore) patterns

### Incremental Updates

- **File Watching**: Monitors the workspace for changes and re-indexes in the background
- **Smart Updates**: Only reprocesses modified files
- **Hash-based Caching**: Avoids reprocessing unchanged content
- **Branch Switching**: Automatically handles Git branch changes

## Tuning Parameters

These advanced settings live under the `indexing` key and are exposed in the CLI's `/indexing → Tuning Parameters` menu and the VS Code extension's Indexing settings:

| Setting | Default | Description |
|---|---|---|
| `searchMinScore` | `0.4` | Minimum cosine similarity (0-1) for a result to be returned. |
| `searchMaxResults` | `50` | Maximum number of results returned per search. |
| `embeddingBatchSize` | `60` | Number of code segments per embedding batch. Lower this if your embedding endpoint has strict rate limits. |
| `scannerMaxBatchRetries` | `3` | Maximum retry attempts for a failed embedding batch. |

## Best Practices

### Model Selection

**OpenAI:**

- **`text-embedding-3-small`**: Best balance of performance and cost
- **`text-embedding-3-large`**: Higher accuracy, 5x more expensive
- **`text-embedding-ada-002`**: Legacy model, lower cost

**Ollama:**

- **`mxbai-embed-large`**: The largest and highest-quality embedding model
- **`nomic-embed-text`**: Best balance of performance and embedding quality
- **`all-minilm`**: Compact model with lower quality but faster performance

**Voyage:**

- **`voyage-code-3`**: Code-tuned embeddings; strong default for source-heavy repos

### Security Considerations

- **API Keys**: Stored in your `kilo.jsonc` config. Treat that file as a secret in shared environments.
- **Code Privacy**: Only small code snippets are sent for embedding — never whole files.
- **Local Processing**: All parsing (Tree-sitter) happens locally.
- **Fully Local Option**: Pair **Ollama** (embeddings) with **LanceDB** (local vector store) for a setup that never leaves your machine.
- **Qdrant Security**: Use authentication for production deployments.

## Current Limitations

- **File Size**: 1MB maximum per file
- **Single Workspace**: One workspace at a time
- **Dependencies**: Requires an embedding provider, and — for Qdrant — a running Qdrant instance
- **Language Coverage**: Optimal parsing is limited to Tree-sitter supported languages

## Troubleshooting

### Embeddings fail or indexing stalls (llama.cpp / Ollama)

If your local embedding server is based on llama.cpp (including Ollama), indexing can fail with errors about `n_ubatch` or `GGML_ASSERT`. Ensure both batch size (`-b`) and micro-batch size (`-ub`) are set to the same value for embedding models, then restart the server. For Ollama, configure `num_batch` in your Modelfile or request options to match the same effective value.

### Indexing status stays on "Disabled"

- Check that `indexing.enabled` is `true` in your `kilo.jsonc`
- Verify that the selected provider has all required credentials set
- If using Qdrant, make sure the Qdrant server is reachable at the configured URL

### Rate-limit or batch errors with a hosted provider

Lower `embeddingBatchSize` under `indexing` (default `60`). Smaller batches send fewer segments per request and are less likely to hit per-request or per-minute rate limits.

## Using the Search Feature

Once indexed, Kilo Code can use the [`semantic_search`](/docs/automate/tools/semantic-search) tool to find relevant code:

**Example Queries:**

- "How is user authentication handled?"
- "Database connection setup"
- "Error handling patterns"
- "API endpoint definitions"

The tool provides Kilo Code with:

- Relevant code snippets (up to your configured `searchMaxResults`)
- File paths and line numbers
- Similarity scores
- Contextual information

### Search Results Configuration

Tune result volume and quality via:

- **`searchMaxResults`** — default `50`. Lower for faster, more focused responses; higher for more context.
- **`searchMinScore`** — default `0.4`. Raise to require closer matches; lower to include more tangentially related code.

## Privacy & Security

- **Code stays local**: Only small code snippets are sent for embedding
- **Embeddings are numeric**: Not human-readable representations
- **Secure storage**: API keys are stored in your local `kilo.jsonc` configuration
- **Fully local option**: Use **Ollama + LanceDB** for completely local processing
- **Access control**: Respects existing file permissions and `.kilocodeignore`
