# `@kilocode/kilo-antigravity`

Google Antigravity plugin and MCP App bridge for Kilo Code.

## Features

| Surface | Name | Description |
|---|---|---|
| MCP App UI | `kilo_dashboard` (`ui://kilo/dashboard.html`) | Interactive inline and side-pane dashboard for repository overview, Kilo server status, index metrics, and project memories |
| MCP Tool | `kilo_repo_overview` | Fast ecosystem, package manager, entrypoint, git ref, and bounded directory tree summary |
| MCP Tool | `kilo_code_search` | Incremental AST/symbol-chunked BM25 codebase search with optional Gemini/OpenAI embedding cosine reranking |
| MCP Tool | `kilo_server_status` | Probes a running `kilo2` / `kilo` loopback server (`/api/info`) and reports index cache metrics |
| MCP Tool | `kilo_memory_save` / `kilo_memory_recall` | Git-worktree-aware durable project memory with automatic secret and URI credential redaction |
| MCP Tool | `kilo_read_document` | Extracts text and TSV tables from `.xlsx`, `.ods`, and `.docx` archives with hidden-sheet filtering |
| Skills | `kilo-code-review`, `kilo-project-memory` | Multi-track subagent code review and recall-first project memory workflows |

## Installation in Google Antigravity

Copy or symlink this package into `~/.gemini/config/plugins/kilo-antigravity`, or reference `packages` in a workspace `.agents/plugins.json`:

```json
{
  "entries": [
    {
      "path": "packages",
      "include_only": ["kilo-antigravity"]
    }
  ]
}
```
