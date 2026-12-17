# Kilo Code for Antigravity

When the `kilo-antigravity` plugin is enabled:

- **Workspace dashboard**: Call `kilo_dashboard` (passing `workspace`) when the user asks to inspect Kilo status, index coverage, or stored project memories visually.
- **Unfamiliar repositories**: Call `kilo_repo_overview` (passing `path`) to inspect ecosystems, package manager, entrypoints, and directory layout in one call.
- **Conceptual code lookups**: Call `kilo_code_search` (passing `workspace`) for natural-language or multi-term symbol searches where exact literal strings are unknown.
- **Durable project memory**:
  - Call `kilo_memory_recall` (passing `workspace`) before broad codebase exploration when prior architectural rationale, environment constraints, or corrections may apply.
  - Call `kilo_memory_save` (passing `workspace`) when recording durable repository conventions, architectural decisions, or corrections. Never store personal user preferences.
- **Office documents (`.xlsx`, `.ods`, `.docx`)**: Call `kilo_read_document` to extract text and TSV tables with hidden-sheet filtering.
- **Code review**: Activate the `kilo-code-review` skill when reviewing uncommitted changes, staged diffs, branches, commits, or pull requests.
