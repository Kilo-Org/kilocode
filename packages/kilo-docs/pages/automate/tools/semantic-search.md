---
title: Semantic Search Tool | Kilo Code Docs
description: Learn how the semantic_search tool uses AI embeddings and vector search to find semantically relevant code across your indexed codebase.
---

# semantic_search

{% callout type="info" title="Setup required" %}
The `semantic_search` tool is part of the [Codebase Indexing](/docs/customize/context/codebase-indexing) feature. It requires an embedding provider and an enabled, built index. LanceDB is the default vector store and runs embedded, so it needs no separate server.
{% /callout %}

The `semantic_search` tool performs semantic searches across your indexed codebase using AI embeddings. Unlike traditional text-based search, it understands the meaning of your queries and finds relevant code even when exact keywords don't match.

Use it early for open-ended exploration, then follow up with `grep` and `read` once you know the likely files or symbols. Tool calls use JSON arguments, not XML tags.

---

## Parameters

The tool accepts these parameters:

- `query` (required): Natural language search query describing what you're looking for. Write the query in English.
- `path` (optional): Subdirectory path, relative to the indexed root, to limit the search scope. Omit it to search the whole indexed root. Paths outside the workspace root are rejected.

Example JSON arguments:

```json
{
  "query": "user login and authentication logic",
  "path": "src/api"
}
```

---

## What it does

This tool searches through your indexed codebase using semantic similarity rather than exact text matching. It finds code blocks that are conceptually related to your query, even if they don't contain the exact words you searched for. Results include relevant code snippets with file paths, line numbers, and similarity scores.

Only one workspace root is indexed: the project directory of the current session. In a multi-root editor workspace, files in other workspace folders are not searchable with `semantic_search`; use `read`, `grep`, or `glob` with an absolute path for those files. Those tools search the indexed root by default and may require `external_directory` approval beyond it.

---

## When is it used?

- When Kilo Code needs to find code related to specific functionality across your project
- When looking for implementation patterns or similar code structures
- When searching for error handling, authentication, or other conceptual code patterns
- When exploring unfamiliar codebases to understand how features are implemented
- When finding related code that might be affected by changes or refactoring

Avoid `semantic_search` when you already know an exact symbol or pattern (use `grep`), when finding files by name or extension (use `glob`), or when reading a known file (use `read`).

---

## Key features

- **Semantic understanding**: Finds code by meaning rather than exact keyword matches
- **Cross-project search**: Searches across the entire indexed root, not just open files
- **Contextual results**: Returns code snippets with file paths and line ranges for easy lookup
- **Similarity scoring**: Results ranked by relevance with similarity scores (0-1 scale)
- **Scope filtering**: Optional `path` parameter to limit searches to a subdirectory of the indexed root
- **Configurable results**: Tune the maximum number of results and minimum similarity score
- **UI integration**: Structured result metadata is exposed to UI consumers, and the CLI TUI renders a compact inline "Codebase Search" summary showing the query, optional path, and result count when matches are found
- **Empty-result diagnostics**: Explains the index state when nothing matches

---

## Requirements

This tool is available only when Codebase Indexing is properly configured:

- **Feature enabled**: In VS Code, Codebase Indexing is enabled once you grant project consent for the current project; the `indexing.enabled` config switch is not consulted there. In the CLI, Codebase Indexing must be enabled globally or for the current project via config.
- **Embedding provider**: Configure one of the supported embedding providers
- **Vector store**: Use the default embedded LanceDB store, or configure an external Qdrant server. Qdrant is required on Intel Macs.
- **Index state**: The workspace must have an index to search. Empty results explain whether indexing is disabled, failed, still building, inactive, complete, or unavailable.

---

## Vector stores

| Store | Default | Notes |
|---|---|---|
| **LanceDB** | Yes | Embedded and file-based with no server to run. Stores data under your Kilo data directory by default, or under `indexing.lancedb.directory` when configured. |
| **Qdrant** | No | Optional external server configured with `indexing.qdrant.url` and optional `indexing.qdrant.apiKey`. Required on Intel Macs because LanceDB does not support them. |

See [Codebase Indexing](/docs/customize/context/codebase-indexing) for setup steps and Qdrant configuration.

---

## Embedding providers

The tool supports 10 embedding providers. Configure the provider and its credentials under the `indexing` key in `kilo.jsonc` or in the indexing settings UI.

| Provider | Config key | Notes |
|---|---|---|
| **Kilo** | `kilo` | Kilo-hosted embeddings authenticated with your Kilo account sign-in. No provider-specific fields are prompted, and `indexing.kilo` config overrides are not used. |
| **OpenAI** | `openai` | Uses an OpenAI API key. |
| **Ollama** | `ollama` | Local embedding server configured with a base URL. No API costs. |
| **OpenAI-Compatible** | `openai-compatible` | Self-hosted or third-party OpenAI-compatible endpoint with a base URL and optional API key. |
| **Gemini** | `gemini` | Uses a Google AI API key. |
| **Mistral** | `mistral` | Uses a Mistral Studio API key. |
| **Vercel AI Gateway** | `vercel-ai-gateway` | Routes embeddings through Vercel AI Gateway with an API key. |
| **AWS Bedrock** | `bedrock` | Uses an AWS region, optional profile, and the AWS SDK credential chain. |
| **OpenRouter** | `openrouter` | Uses an OpenRouter API key and an optional specific provider. |
| **Voyage** | `voyage` | Uses a Voyage API key. `voyage-code-3` is tuned for code. |

---

## Limitations and tuning

- **Requires configuration**: Depends on an embedding provider and an enabled index
- **Index dependency**: Only searches through indexed code blocks
- **Result limits**: `searchMaxResults` accepts a positive integer and defaults to 50
- **Similarity threshold**: Only returns results above `searchMinScore` (configurable from 0 to 1; the default is the embedding model's threshold, falling back to 0.4)
- **File size limits**: Limited to files under 1MB that were successfully indexed
- **Language support**: Effectiveness depends on Tree-sitter language support
- **Single root**: Searches only the one indexed workspace root; use `read`, `grep`, or `glob` with absolute paths for other workspace folders

---

## How it works

When the `semantic_search` tool is invoked, it follows this process:

1. **Availability validation**:
   - Verifies that the code index manager is available and initialized
   - Confirms codebase indexing is enabled and configured
   - Checks that the current index state allows searching

2. **Query processing**:
   - Takes your natural language query and generates an embedding vector
   - Uses the same embedding provider configured for indexing
   - Converts the semantic meaning of your query into a mathematical representation

3. **Vector search execution**:
   - Searches the configured vector store (LanceDB by default, or Qdrant) for similar code embeddings
   - Uses cosine similarity to find the most relevant code blocks
   - Applies the minimum similarity threshold (`searchMinScore`, default: the embedding model's threshold, falling back to 0.4) to filter results
   - Limits results to `searchMaxResults` (positive integer, default 50)

4. **Path filtering** (if specified):
   - Resolves the path relative to the indexed root and rejects paths outside it
   - Filters results to only include files within the specified directory path
   - Maintains relevance ranking within the filtered scope

5. **Result processing and formatting**:
   - Converts absolute file paths to workspace-relative paths
   - Structures results with file paths, line ranges, similarity scores, and code content
   - Formats the results as plain text returned to the model

6. **Output and metadata**:
   - **Model output**: Plain text containing a header with the query and searched scope, followed by numbered `path:startLine-endLine (score ...)` entries and their code chunks. When nothing matches, the output names the indexed root and scope along with the index state diagnostic.
   - **Tool metadata**: Structured `results`, `root`, and (for empty results) index `state` data for UI consumers.
   - **CLI TUI**: Renders a compact inline "Codebase Search" summary with the query, optional path, and result count (shown only when matches are found) instead of the full result list.

---

## Workspace scoping

`semantic_search` indexes and searches a single root: the current session's project directory. The optional `path` parameter narrows searches to a subdirectory of that root.

- Relative paths are resolved from the indexed root, so `src/api` searches `<project>/src/api`.
- Paths that resolve outside the indexed root are rejected.
- In a multi-root workspace, only one root is indexed. Files in other workspace folders may appear as `@` mentions, but `semantic_search` cannot search them.
- To inspect files outside the indexed root, use `read`, `grep`, or `glob` with an absolute path. Those tools search the indexed root by default and need `external_directory` approval to go beyond it.

---

## Empty results and index state

An empty result is not proof that no matching code exists. When a search returns no matches, the output still names the indexed root and scope that were searched, then reports the index state:

| Index state | Empty-result diagnostic |
|---|---|
| **Disabled** | Codebase indexing is disabled for the project, so nothing was searched. |
| **Error** | Codebase indexing failed, so nothing was searched. Includes the reported error detail when available. |
| **In Progress** | The index is still building, with progress percentage and processed/total files. Results are incomplete. |
| **Standby** | The index is not active, so results are incomplete. Includes the reported detail when available. |
| **Complete** | The index is up to date, so no semantically similar code exists in the searched scope. |

If the index status cannot be queried at all, the output uses a separate fallback message: "The index could not be queried, so this is not evidence that no matching code exists." This fallback is not an index state.

The output also notes that only the indexed root is covered. Files in other workspace folders are not searchable here, so reach them with `read`, `grep`, or `glob` on an absolute path.

---

## Search query best practices

### Effective query patterns

**Good: Conceptual and specific**

```json
{
  "query": "user authentication and password validation"
}
```

**Good: Feature-focused**

```json
{
  "query": "database connection pool setup"
}
```

**Good: Problem-oriented**

```json
{
  "query": "error handling for API requests"
}
```

**Less effective: Too generic**

```json
{
  "query": "function"
}
```

### Query types that work well

- **Functional descriptions**: "file upload processing", "email validation logic"
- **Technical patterns**: "singleton pattern implementation", "factory method usage"
- **Domain concepts**: "user profile management", "payment processing workflow"
- **Architecture components**: "middleware configuration", "database migration scripts"

---

## Directory scoping

Use the optional `path` parameter to focus searches on specific parts of your codebase. Paths are relative to the indexed root and cannot escape it.

**Search within API modules:**

```json
{
  "query": "endpoint validation middleware",
  "path": "src/api"
}
```

**Search in test files:**

```json
{
  "query": "mock data setup patterns",
  "path": "tests"
}
```

**Search specific feature directories:**

```json
{
  "query": "component state management",
  "path": "src/components/auth"
}
```

---

## Result interpretation

### Similarity scores

- **0.8-1.0**: Highly relevant matches, likely exactly what you're looking for
- **0.6-0.8**: Good matches with strong conceptual similarity
- **0.4-0.6**: Potentially relevant but may require review
- **Below searchMinScore**: Filtered out as too dissimilar (default threshold is model-specific, falling back to 0.4)

### Result structure

Each search result includes:

- **File path**: Workspace-relative path to the file containing the match
- **Score**: Similarity score indicating relevance
- **Line range**: Start and end line numbers for the code block
- **Code chunk**: The actual code content that matched your query

The model receives these results as plain text, formatted as a header followed by numbered `path:startLine-endLine (score ...)` entries and code chunks. The CLI TUI instead renders a compact inline "Codebase Search" summary showing the query, optional path, and result count when matches are found.

---

## Examples when used

- When implementing a new feature, Kilo Code searches for "authentication middleware" to understand existing patterns before writing new code.
- When debugging an issue, Kilo Code searches for "error handling in API calls" to find related error patterns across the codebase.
- When refactoring code, Kilo Code searches for "database transaction patterns" to ensure consistency across all database operations.
- When onboarding to a new codebase, Kilo Code searches for "configuration loading" to understand how the application bootstraps.

---

## Usage examples

Searching for authentication-related code across the entire project:

```json
{
  "query": "user login and authentication logic"
}
```

Finding database-related code in a specific directory:

```json
{
  "query": "database connection and query execution",
  "path": "src/data"
}
```

Looking for error handling patterns in API code:

```json
{
  "query": "HTTP error responses and exception handling",
  "path": "src/api"
}
```

Searching for testing utilities and mock setups:

```json
{
  "query": "test setup and mock data creation",
  "path": "tests"
}
```

Finding configuration and environment setup code:

```json
{
  "query": "environment variables and application configuration"
}
```
