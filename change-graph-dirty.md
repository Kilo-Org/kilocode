# ChangeGraph — Current Dirty Working Tree

- **Files:** 8 (excluding `bun.lock`)
- **Hunks:** 16
- **Collapsed Echo Hunks:** 3
- **Components:** 4
- **External Callers:** 6

```mermaid
graph LR
  subgraph G1["G1"]
    H1["H1 package.json:21"]
  end
  subgraph G2["G2: SupportedGrammarExtension, loadRequiredLanguageParsers, ParserMap"]
    H2["H2 languageParser.ts:1"]
    H3["H3 languageParser.ts:135 · SupportedGrammarExtension"]
    H4["H4 languageParser.ts:206 · loadRequiredLanguageParsers"]
    H13["H13 graph-callers.ts:1 · ParserMap"]
    H14["H14 graph-format.ts:1 · escapeMermaid"]
    H15["H15 graph.ts:1 · IndexedHunk"]
    H16["H16 review-graph.test.ts:1"]
  end
  EXT_G2(("6 external callers"))
  G2 -.-> EXT_G2
  subgraph G3["G3"]
    H5["H5 package.json:37"]
  end
  subgraph G4["G4"]
    H6["H6 semantic-change-graph-spec.md:87"]
    H7["H7 semantic-change-graph-spec.md:102"]
    H8["H8 semantic-change-graph-spec.md:116"]
    H9["H9 semantic-change-graph-spec.md:176"]
    H10["H10 semantic-change-graph-spec.md:191"]
    H11["H11 semantic-change-graph-spec.md:201"]
    H12["H12 semantic-change-graph-spec.md:212"]
  end
  H3 -->|"def-use: loadRequiredLanguageParsers"| H13
  H3 -->|"def-use: loadRequiredLanguageParsers"| H15
  H3 -->|"def-use: loadRequiredLanguageParsers"| H16
  H4 -->|"def-use: loadRequiredLanguageParsers"| H13
  H4 -->|"def-use: loadRequiredLanguageParsers"| H15
  H4 -->|"def-use: loadRequiredLanguageParsers"| H16
  H13 -->|"use-use: loadRequiredLanguageParsers"| H15
  H13 -->|"use-use: loadRequiredLanguageParsers"| H16
  H13 -->|"def-use: findExternalCallers"| H15
  H15 -->|"def-use: IndexedHunk"| H13
  H15 -->|"def-use: ExternalCaller"| H13
  H15 -->|"def-use: ChangeGraph"| H14
  H15 -->|"def-use: buildDeterministicGraph"| H16
  H15 -->|"def-use: normalizeLineForShape"| H16
  H3 -->|"same-file"| H2
  H6 -->|"same-file"| H7
  H6 -->|"same-file"| H8
  H6 -->|"same-file"| H9
  H6 -->|"same-file"| H10
  H6 -->|"same-file"| H11
  H6 -->|"same-file"| H12
```

## External Callers

- `packages/kilo-indexing/src/indexing/processors/parser.ts:5` (`loadRequiredLanguageParsers`)
- `packages/kilo-indexing/src/indexing/processors/parser.ts:148` (`loadRequiredLanguageParsers`)
- `packages/kilo-indexing/src/tree-sitter/index.ts:4` (`loadRequiredLanguageParsers`)
- `packages/kilo-indexing/src/tree-sitter/index.ts:138` (`loadRequiredLanguageParsers`)
- `packages/kilo-indexing/test/kilocode/indexing/processors/parser.test.ts:8` (`loadRequiredLanguageParsers`)
- `packages/kilo-indexing/test/kilocode/indexing/processors/parser.test.ts:17` (`loadRequiredLanguageParsers`)
