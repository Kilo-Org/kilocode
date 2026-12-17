import { probeKiloServer, type KiloDaemonStatus } from "./backend.ts"
import { listMemories, type MemoryRecord } from "./memory.ts"
import { inspectRepo, type OverviewSummary } from "./overview.ts"
import { renderIndexStatus, type SearchStats } from "./search.ts"

export const DASHBOARD_URI = "ui://kilo/dashboard.html"

export interface DashboardSnapshot {
  generatedAt: string
  overview: OverviewSummary
  index: SearchStats
  daemon: KiloDaemonStatus
  memories: MemoryRecord[]
}

export async function buildDashboardSnapshot(
  workspace: string | undefined,
  env: Record<string, string | undefined>,
): Promise<{ text: string; snapshot: DashboardSnapshot }> {
  const overview = inspectRepo({ path: workspace, depth: 2 })
  const index = renderIndexStatus(overview.root, env)
  const daemon = await probeKiloServer(env)
  const memories = listMemories(env, overview.root, 10)
  const snapshot: DashboardSnapshot = {
    generatedAt: new Date().toISOString(),
    overview,
    index,
    daemon,
    memories,
  }

  const text = [
    `Kilo Code Dashboard — ${overview.root}`,
    `Branch: ${overview.branch ?? "detached"}${overview.head ? ` (${overview.head})` : ""}`,
    `Server: ${daemon.note}`,
    `Index: ${index.files} files / ${index.chunks} AST chunks (${index.embeddingsAvailable ? "hybrid vector+BM25" : "offline AST+BM25"})`,
    `Memories: ${memories.length} stored record(s)`,
  ].join("\n")

  return { text, snapshot }
}

export function renderDashboardHtml(seed?: DashboardSnapshot): string {
  const initialJson = seed ? JSON.stringify(seed).replace(/</g, "\\u003c") : "null"
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Kilo Code for Antigravity</title>
  <style>
    :root {
      --bg: var(--color-background-primary, #0b1120);
      --panel: var(--color-background-secondary, #111827);
      --card: var(--color-background-tertiary, #1e293b);
      --fg: var(--color-text-primary, #f8fafc);
      --muted: var(--color-text-secondary, #94a3b8);
      --border: var(--color-border-primary, #334155);
      --accent: #f59e0b;
      --accent-soft: rgba(245, 158, 11, 0.14);
      --ok: #10b981;
      --info: #38bdf8;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      background: var(--bg);
      color: var(--fg);
      font-family: var(--font-sans, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif);
      padding: 18px;
      line-height: 1.5;
    }
    .header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 14px 18px;
      background: linear-gradient(135deg, var(--panel), var(--card));
      border: 1px solid var(--border);
      border-radius: 14px;
      margin-bottom: 16px;
    }
    .brand { display: flex; align-items: center; gap: 12px; }
    .logo {
      width: 38px;
      height: 38px;
      border-radius: 10px;
      background: #0f172a;
      border: 2px solid var(--accent);
      display: grid;
      place-items: center;
      font-weight: 800;
      color: var(--accent);
      font-size: 18px;
    }
    .title { font-size: 16px; font-weight: 700; letter-spacing: -0.01em; }
    .subtitle { font-size: 12px; color: var(--muted); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    .badge {
      font-size: 12px;
      font-weight: 600;
      padding: 5px 10px;
      border-radius: 999px;
      background: var(--accent-soft);
      color: var(--accent);
      border: 1px solid rgba(245, 158, 11, 0.35);
    }
    .badge.connected {
      background: rgba(16, 185, 129, 0.15);
      color: var(--ok);
      border-color: rgba(16, 185, 129, 0.35);
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 12px;
      margin-bottom: 16px;
    }
    .stat {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 14px;
    }
    .stat-label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--muted); }
    .stat-value { font-size: 22px; font-weight: 700; margin-top: 4px; color: var(--fg); }
    .stat-note { font-size: 12px; color: var(--info); margin-top: 2px; }
    .columns {
      display: grid;
      grid-template-columns: 1.15fr 0.85fr;
      gap: 14px;
    }
    .section {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 14px 16px;
    }
    .section-title {
      font-size: 13px;
      font-weight: 600;
      color: var(--accent);
      margin-bottom: 10px;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .mem-list { list-style: none; display: flex; flex-direction: column; gap: 8px; }
    .mem-item {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 9px 11px;
      font-size: 12.5px;
    }
    .mem-meta { display: flex; gap: 8px; align-items: center; margin-bottom: 3px; }
    .tag {
      font-size: 10px;
      text-transform: uppercase;
      padding: 1px 6px;
      border-radius: 4px;
      background: rgba(56, 189, 248, 0.16);
      color: var(--info);
      font-weight: 600;
    }
    .key { font-family: ui-monospace, SFMono-Regular, monospace; font-weight: 600; color: var(--fg); }
    .tree {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 12px;
      color: var(--muted);
      background: var(--card);
      border-radius: 8px;
      padding: 10px 12px;
      max-height: 210px;
      overflow: auto;
      white-space: pre;
    }
    .empty { font-size: 12.5px; color: var(--muted); font-style: italic; }
  </style>
</head>
<body>
  <div id="app"></div>
  <script>
    const INITIAL = ${initialJson};

    function esc(str) {
      return String(str ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
    }

    function render(data) {
      const root = document.getElementById("app");
      if (!data) {
        root.innerHTML = '<div class="section"><div class="empty">Waiting for Kilo Code workspace snapshot… Call <code>kilo_dashboard</code> to populate.</div></div>';
        return;
      }
      const ov = data.overview || {};
      const idx = data.index || {};
      const dm = data.daemon || {};
      const mems = Array.isArray(data.memories) ? data.memories : [];
      const badgeClass = dm.connected ? "badge connected" : "badge";
      const badgeLabel = dm.connected ? "Kilo Server Connected" : "Standalone Plugin Mode";
      const eco = (ov.ecosystems && ov.ecosystems.length) ? ov.ecosystems.join(" · ") : "Polyglot Workspace";

      const memHtml = mems.length
        ? '<ul class="mem-list">' + mems.map((m) =>
            '<li class="mem-item">' +
              '<div class="mem-meta"><span class="tag">' + esc(m.category) + '</span><span class="key">' + esc(m.key) + '</span></div>' +
              '<div>' + esc(m.text) + '</div>' +
            '</li>'
          ).join("") + '</ul>'
        : '<div class="empty">No project memories saved yet. Use kilo_memory_save to record architectural decisions.</div>';

      const treeText = Array.isArray(ov.structure) ? ov.structure.slice(0, 18).join("\\n") : "";

      root.innerHTML =
        '<div class="header">' +
          '<div class="brand">' +
            '<div class="logo">K</div>' +
            '<div>' +
              '<div class="title">Kilo Code · Antigravity Bridge</div>' +
              '<div class="subtitle">' + esc(ov.root || "") + (ov.branch ? " (" + esc(ov.branch) + ")" : "") + '</div>' +
            '</div>' +
          '</div>' +
          '<span class="' + badgeClass + '">' + esc(badgeLabel) + '</span>' +
        '</div>' +
        '<div class="grid">' +
          '<div class="stat">' +
            '<div class="stat-label">Indexed Files</div>' +
            '<div class="stat-value">' + esc(idx.files ?? 0) + '</div>' +
            '<div class="stat-note">' + esc(idx.chunks ?? 0) + ' AST/symbol chunks</div>' +
          '</div>' +
          '<div class="stat">' +
            '<div class="stat-label">Search Engine</div>' +
            '<div class="stat-value">' + (idx.embeddingsAvailable ? "Hybrid" : "BM25+AST") + '</div>' +
            '<div class="stat-note">' + esc(ov.manager ? "Package manager: " + ov.manager : eco) + '</div>' +
          '</div>' +
          '<div class="stat">' +
            '<div class="stat-label">Project Memory</div>' +
            '<div class="stat-value">' + esc(mems.length) + '</div>' +
            '<div class="stat-note">Auto-redacted durable records</div>' +
          '</div>' +
        '</div>' +
        '<div class="columns">' +
          '<div class="section">' +
            '<div class="section-title"><span>Durable Project Memory</span><span>' + esc(mems.length) + ' items</span></div>' +
            memHtml +
          '</div>' +
          '<div class="section">' +
            '<div class="section-title"><span>Repository Structure</span><span>' + esc(ov.head || "") + '</span></div>' +
            '<div class="tree">' + esc(treeText) + '</div>' +
          '</div>' +
        '</div>';
    }

    render(INITIAL);

    window.addEventListener("message", (event) => {
      const msg = event.data;
      if (!msg || typeof msg !== "object") return;
      const payload = msg.params?.result?.structuredContent || msg.params?.structuredContent;
      if (payload && payload.overview) render(payload);
    });

    if (window.parent && window.parent !== window) {
      window.parent.postMessage({
        jsonrpc: "2.0",
        id: 1,
        method: "ui/initialize",
        params: {
          protocolVersion: "2025-03-26",
          appInfo: { name: "Kilo Code Dashboard", version: "0.1.0" },
          appCapabilities: {}
        }
      }, "*");
    }
  </script>
</body>
</html>`
}
