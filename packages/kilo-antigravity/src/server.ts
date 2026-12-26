import { probeKiloServer } from "./backend.ts"
import { buildDashboardSnapshot, DASHBOARD_URI, renderDashboardHtml } from "./dashboard.ts"
import { recallMemory, saveMemory, type RecallMemoryInput, type SaveMemoryInput } from "./memory.ts"
import { extractDocument } from "./office.ts"
import { renderOverview } from "./overview.ts"
import { renderIndexStatus, searchCodebase, type SearchCodeInput } from "./search.ts"

export interface JsonRpcRequest {
  jsonrpc?: string
  id?: number | string | null
  method?: string
  params?: Record<string, unknown>
}

export interface JsonRpcResponse {
  jsonrpc: "2.0"
  id: number | string
  result?: unknown
  error?: { code: number; message: string }
}

const DASHBOARD_META = {
  ui: { resourceUri: DASHBOARD_URI },
  "com.google.antigravity/ui": {
    entrypoints: [{ type: "aux_pane", title: "Kilo Code" }],
  },
}

export const TOOL_DEFINITIONS = [
  {
    name: "kilo_dashboard",
    title: "Kilo Code Dashboard",
    description:
      "Open the interactive Kilo Code dashboard showing repository overview, local AST/BM25 index metrics, Kilo v2 server connection status, and recent redacted project memories.",
    _meta: DASHBOARD_META,
    inputSchema: {
      type: "object",
      properties: {
        workspace: {
          type: "string",
          description: "Optional absolute path to the workspace root (defaults to current working directory).",
        },
      },
    },
  },
  {
    name: "kilo_repo_overview",
    description:
      "Generate a structural repository overview: ecosystems, package manager, dependency manifests, entrypoints, git branch/HEAD, and bounded directory tree.",
    inputSchema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "Absolute path to the repository or subdirectory to inspect.",
        },
        depth: {
          type: "integer",
          minimum: 1,
          maximum: 6,
          description: "Maximum directory tree depth (1-6, default 3).",
        },
      },
    },
  },
  {
    name: "kilo_code_search",
    description:
      "Search a codebase by natural-language concept or symbol intent using incremental AST/symbol chunking, BM25 ranking, and optional Gemini/OpenAI embedding cosine reranking.",
    inputSchema: {
      type: "object",
      required: ["query"],
      properties: {
        query: {
          type: "string",
          description: "Natural-language or multi-term symbol search query.",
        },
        workspace: {
          type: "string",
          description: "Absolute path to the workspace root.",
        },
        path: {
          type: "string",
          description: "Optional relative subdirectory filter within the workspace.",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 25,
          description: "Maximum chunks to return (default 8).",
        },
        rerank: {
          type: "boolean",
          description: "Set true to rerank top candidates with Gemini/OpenAI embeddings when an API key is set.",
        },
      },
    },
  },
  {
    name: "kilo_server_status",
    description: "Check Kilo v2 background server connectivity and local codebase index statistics for a workspace.",
    inputSchema: {
      type: "object",
      properties: {
        workspace: {
          type: "string",
          description: "Absolute path to the workspace root.",
        },
      },
    },
  },
  {
    name: "kilo_memory_save",
    description:
      "Save, correct, or forget durable repository-scoped project memory (architecture decisions, environment quirks, corrections, or session digests) with automatic secret/URI redaction.",
    inputSchema: {
      type: "object",
      required: ["action"],
      properties: {
        action: {
          type: "string",
          enum: ["remember", "correct", "forget", "skip"],
          description: "Memory mutation action.",
        },
        workspace: {
          type: "string",
          description: "Absolute path to the workspace root.",
        },
        category: {
          type: "string",
          enum: ["project", "environment", "corrections", "constraints", "digest"],
          description: "Memory category bucket.",
        },
        key: {
          type: "string",
          description: "Optional stable snake_case identifier.",
        },
        text: {
          type: "string",
          description: "Concise durable memory statement for remember/correct.",
        },
        query: {
          type: "string",
          description: "Key or substring to match when action='forget'.",
        },
        sessionID: {
          type: "string",
          description: "Optional session ID when recording a handoff digest.",
        },
      },
    },
  },
  {
    name: "kilo_memory_recall",
    description: "Search or list durable repository-scoped project memories and session digests.",
    inputSchema: {
      type: "object",
      properties: {
        mode: {
          type: "string",
          enum: ["search", "typed", "digest", "catalog"],
          description: "Recall mode (default 'search').",
        },
        query: {
          type: "string",
          description: "Keywords or identifiers to match (required for search/typed).",
        },
        workspace: {
          type: "string",
          description: "Absolute path to the workspace root.",
        },
        sessionID: {
          type: "string",
          description: "Optional session ID filter for digest mode.",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 25,
          description: "Maximum entries to return (default 8).",
        },
      },
    },
  },
  {
    name: "kilo_read_document",
    description: "Extract plain text and TSV tables from .xlsx, .ods, and .docx files with hidden-sheet filtering.",
    inputSchema: {
      type: "object",
      required: ["path"],
      properties: {
        path: {
          type: "string",
          description: "Absolute path to the .xlsx, .ods, or .docx document.",
        },
      },
    },
  },
]

export async function dispatchRpc(
  req: JsonRpcRequest,
  env: Record<string, string | undefined>,
): Promise<JsonRpcResponse | undefined> {
  if (req.id == null) return undefined
  const id = req.id
  const method = req.method ?? ""

  if (method === "initialize") return handleInitialize(id, req.params)
  if (method === "ping") return { jsonrpc: "2.0", id, result: {} }
  if (method === "tools/list") return { jsonrpc: "2.0", id, result: { tools: TOOL_DEFINITIONS } }
  if (method === "resources/list") return handleResourcesList(id)
  if (method === "resources/read") return await handleResourceRead(id, req.params, env)
  if (method === "tools/call") return await handleToolCall(id, req.params, env)

  return {
    jsonrpc: "2.0",
    id,
    error: { code: -32601, message: `Method not found: ${method}` },
  }
}

function handleInitialize(id: number | string, params?: Record<string, unknown>): JsonRpcResponse {
  const requested = params?.protocolVersion
  const protocolVersion =
    typeof requested === "string" && ["2024-11-05", "2025-03-26", "2025-06-18"].includes(requested)
      ? requested
      : "2025-03-26"

  return {
    jsonrpc: "2.0",
    id,
    result: {
      protocolVersion,
      capabilities: {
        tools: {},
        resources: {},
      },
      serverInfo: {
        name: "kilo-antigravity",
        version: "0.1.0",
      },
    },
  }
}

function handleResourcesList(id: number | string): JsonRpcResponse {
  return {
    jsonrpc: "2.0",
    id,
    result: {
      resources: [
        {
          uri: DASHBOARD_URI,
          name: "Kilo Code Dashboard",
          description: "Interactive workspace overview, index metrics, and project memory viewer",
          mimeType: "text/html;profile=mcp-app",
          _meta: { ui: { prefersBorder: false } },
        },
      ],
    },
  }
}

async function handleResourceRead(
  id: number | string,
  params: Record<string, unknown> | undefined,
  env: Record<string, string | undefined>,
): Promise<JsonRpcResponse> {
  const uri = String(params?.uri ?? "")
  if (uri !== DASHBOARD_URI) {
    return { jsonrpc: "2.0", id, error: { code: -32602, message: `Unknown resource URI: ${uri}` } }
  }
  const built = await buildDashboardSnapshot(undefined, env)
  return {
    jsonrpc: "2.0",
    id,
    result: {
      contents: [
        {
          uri: DASHBOARD_URI,
          mimeType: "text/html;profile=mcp-app",
          text: renderDashboardHtml(built.snapshot),
          _meta: { ui: { prefersBorder: false } },
        },
      ],
    },
  }
}

async function handleToolCall(
  id: number | string,
  params: Record<string, unknown> | undefined,
  env: Record<string, string | undefined>,
): Promise<JsonRpcResponse> {
  const name = String(params?.name ?? "")
  const rawArgs = params?.arguments
  const args = rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs) ? (rawArgs as Record<string, unknown>) : {}

  try {
    if (name === "kilo_dashboard") {
      const ws = typeof args.workspace === "string" ? args.workspace : undefined
      const built = await buildDashboardSnapshot(ws, env)
      return {
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: built.text }],
          structuredContent: built.snapshot,
        },
      }
    }
    const text = await runToolText(name, args, env)
    return {
      jsonrpc: "2.0",
      id,
      result: { content: [{ type: "text", text }] },
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return {
      jsonrpc: "2.0",
      id,
      result: { content: [{ type: "text", text: `Error: ${msg}` }], isError: true },
    }
  }
}

async function runToolText(
  name: string,
  args: Record<string, unknown>,
  env: Record<string, string | undefined>,
): Promise<string> {
  if (name === "kilo_repo_overview") {
    return renderOverview({
      path: typeof args.path === "string" ? args.path : undefined,
      depth: typeof args.depth === "number" ? args.depth : undefined,
    })
  }
  if (name === "kilo_code_search") return await searchCodebase(args as SearchCodeInput, env)
  if (name === "kilo_server_status") return await formatServerStatus(args, env)
  if (name === "kilo_memory_save") return saveMemory(args as SaveMemoryInput, env)
  if (name === "kilo_memory_recall") return recallMemory(args as RecallMemoryInput, env)
  if (name === "kilo_read_document") {
    return extractDocument({ path: typeof args.path === "string" ? args.path : undefined })
  }
  throw new Error(`Unknown tool: ${name}`)
}

async function formatServerStatus(
  args: Record<string, unknown>,
  env: Record<string, string | undefined>,
): Promise<string> {
  const ws = typeof args.workspace === "string" ? args.workspace : undefined
  const daemon = await probeKiloServer(env)
  const stats = renderIndexStatus(ws, env)
  return [
    `Workspace: ${stats.workspace}`,
    `Kilo server: ${daemon.note}`,
    `Index cache: ${stats.cacheDir}`,
    `Indexed files: ${stats.files}`,
    `AST/symbol chunks: ${stats.chunks}`,
    `Vector reranking: ${stats.embeddingsAvailable ? "enabled (API key detected)" : "offline AST+BM25 (set GEMINI_API_KEY or OPENAI_API_KEY to enable rerank=true)"}`,
  ].join("\n")
}
