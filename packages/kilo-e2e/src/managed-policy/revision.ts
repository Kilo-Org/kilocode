export type V1LaterChange = {
  revision: string
  summary: string
  handling: string
}

export type V1SourceRecord = {
  repository: "Kilo-Org/kilocode"
  branch: "main"
  baselineRevision: string
  recordedRevision: string
  files: { scenarios: string; fixture: string; report: string; selector: string }
  laterChanges: V1LaterChange[]
}

export const V1_SOURCE: V1SourceRecord = {
  repository: "Kilo-Org/kilocode",
  branch: "main",
  baselineRevision: "5d383296f28dcd03b3807c8112cd6bc5c9cb5e2d",
  recordedRevision: "da15704fd7be686dc8cbe3dec45951d85ab843f1",
  files: {
    scenarios: "5026283ec980a0ffc8a4d7de83d0d1b4f33e97e9",
    fixture: "5dca0216ad012cfe673c1e761c9cd2f57035221e",
    report: "5d383296f28dcd03b3807c8112cd6bc5c9cb5e2d",
    selector: "5d383296f28dcd03b3807c8112cd6bc5c9cb5e2d",
  },
  laterChanges: [
    {
      revision: "6eb7e8b62a0315546b92b0f802c33caed359b81f",
      summary: "Refresh-token introspection advertises gateway and session-ingest scopes",
      handling: "Ported in the loopback issuer introspection response.",
    },
    {
      revision: "cc8c775d1cf81db099711121f66b5978409b99c6",
      summary: "Default shell policy allows dash, ksh, and sh interpreters",
      handling: "Ported in the shell scenario helper; the M5 customer policy keeps its explicit shell lists.",
    },
    {
      revision: "22373248ae8895b8b66bbf2f30d0e194c6b724d0",
      summary: "Disabled policy mode with optional maxAgeSeconds",
      handling: "Ported as a PolicyMode variant and loopback fixture response.",
    },
    {
      revision: "5026283ec980a0ffc8a4d7de83d0d1b4f33e97e9",
      summary: "Cloud history scenarios HIST-01..03 and Cloud session fixture endpoints",
      handling:
        "Ported as a separate history catalog and fixture endpoints, excluded from the 106-case Bash matrix and 11-case zsh selection.",
    },
    {
      revision: "5dca0216ad012cfe673c1e761c9cd2f57035221e",
      summary: "GPT-family apply-patch model, boundary home isolation, and stdio MCP fixture path",
      handling: "Ported with v2 gateway/config paths, boundary environment isolation, and a package-local stdio MCP fixture.",
    },
  ],
}
