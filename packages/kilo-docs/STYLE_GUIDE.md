---
title: "Documentation Style Guide"
description: "Guidelines for writing Kilo Code documentation"
---

# Documentation Style Guide

This guide covers writing, formatting, and structuring documentation for the Kilo Code docs site.

## Voice and Tone

Kilo Code documentation should be:

- **Clear and direct** - Cut unnecessary words. Prefer active voice.
- **Helpful, not salesy** - Focus on what users can do, not just what's possible.
- **Consistent** - Use the same terminology and phrasing across pages.
- **Friendly but professional** - Write as a knowledgeable teammate explaining concepts.

### Do

- Write in the second person ("you")
- Use present tense
- Be specific: "Run `kilo run` to execute a task" not "You can run kilo run"

### Don't

- Use marketing fluff or hype language
- Write in passive voice when active is clearer
- Assume prior knowledge not explicitly stated

## Headings

- Use sentence case for heading text
- Start with the most important word
- One heading per section
- Use heading levels logically (don't skip from H2 to H4)

```markdown
## Installing Kilo Code

### VS Code Extension

### CLI
```

## Procedures

Use numbered lists for step-by-step instructions. Each step should be a complete action.

```markdown
1. Open VS Code
2. Go to Extensions (Ctrl+Shift+X / Cmd+Shift+X)
3. Search for "Kilo Code"
4. Click the dropdown arrow next to **Install** and select **Install Pre-Release Version**
```

### Procedural tips

- Include keyboard shortcuts in parentheses
- Use present tense
- Start each step with a verb
- Don't number sub-steps; use nested lists instead

## Callouts

Use callouts to highlight important information. Choose the right type:

| Type | Use for |
|---|---|
| `note` | General information users should know |
| `tip` | Helpful shortcuts or best practices |
| `info` | Context or background information |
| `warning` | Potential problems or important cautions |
| `danger` | Critical warnings that could cause data loss |
| `generic` | Content without a specific visual treatment |

```markdown
{% callout type="tip" %}
**The easiest way to configure Kilo is to ask the agent.** Just tell the agent what you want.
{% /callout %}
```

## Cross-References

- Use absolute paths starting from `/docs/` for internal links
- Don't include `.md` extensions
- Use descriptive link text, not "click here"

```markdown
Good: [Quickstart Guide](/docs/getting-started/quickstart)

Bad: [Click here](/docs/getting-started/quickstart)
```

## Code Examples

- Use fenced code blocks with language specified
- Include comments in code where helpful
- Show realistic, working examples
- Use `kilo run` for CLI examples, not hypothetical commands

````markdown
```bash
kilo run "create a utils.py file with a function that adds two numbers"
```
````

### Code in prose

Use backticks for inline code, file references, and commands:

- `kilo.jsonc` for configuration files
- `Ctrl+Shift+X` for keyboard shortcuts
- `src/utils.ts` for file paths

## Markdoc Conventions

### Images

Use the Markdoc image tag format:

```markdown
{% image src="/docs/img/screenshot-tests/kilo-vscode/visual-regression/settings/agent-behaviour-workflows-chromium-linux.png" alt="Workflows tab in Kilo Code" width="420" caption="Workflows tab in Kilo Code" /%}
```

**Image path rules:**
- Always include the `/docs` prefix
- Write descriptive alt text for accessibility
- Reference an existing file under `packages/kilo-docs/public/img/`

**Screenshot workflow:**
- Prefer generated screenshot-test assets from `packages/kilo-docs/public/img/screenshot-tests/` and reference them with the `/docs` prefix and `screenshot-tests` path
- Only replace a hand-captured image when the generated screenshot closely matches the documented content
- Do not replace screenshots in legacy VS Code tabs or sections
- When a page references a generated VS Code visual-regression screenshot, add the story ID and page/image reference to the `DOCS` map in `packages/kilo-vscode/tests/visual-regression.spec.ts`
- When no matching screenshot exists, add or update a story under `packages/kilo-vscode/webview-ui/src/stories/` and generate the screenshot on Linux

### Tables

Use compact markdown tables without padding:

```markdown
| Command | Description |
|---|---|
| `kilo serve` | Starts a headless Kilo server. |
```

### Tabs

Use tabs for platform-specific content:

```markdown
{% tabs %}
{% tab label="VS Code" %}

Content for VS Code

{% /tab %}
{% tab label="CLI" %}

Content for CLI

{% /tab %}
{% /tabs %}
```

### Custom Markdoc tags

The site registers the following custom tags in `markdoc/tags/index.ts`.

#### `callout`

Wraps a note, tip, warning, or other highlighted block. Children may be paragraphs, tags, or lists.

| Attribute | Type | Required | Default | Description |
|---|---|---|---|---|
| `type` | String | No | `note` | One of `generic`, `note`, `tip`, `info`, `warning`, `danger` |
| `title` | String | No | - | Optional custom title |
| `collapsed` | Boolean | No | `false` | Starts collapsed and expands on click |

```markdown
{% callout type="warning" title="Before you continue" %}
Save your work first.
{% /callout %}
```

#### `codicon`

Renders a VS Code codicon. Self-closing.

| Attribute | Type | Required | Default | Description |
|---|---|---|---|---|
| `name` | String | Yes | - | Codicon name, e.g. `gear`, `check`, `warning` |
| `size` | String | No | `1em` | CSS font-size value |
| `className` | String | No | `""` | Additional CSS classes |

```markdown
{% codicon name="gear" /%}
```

#### `copyLine`

Displays a single line of text with a copy button. Self-closing.

| Attribute | Type | Required | Default | Description |
|---|---|---|---|---|
| `text` | String | Yes | - | Exact one-line text to display and copy |

```markdown
{% copyLine text="kilo run \"explain this file\"" /%}
```

#### `tabs` and `tab`

Creates tabbed content. `tabs` takes no attributes and may only contain `tab` children. Each `tab` requires a label and may contain paragraphs, tags, lists, fenced code blocks, or headings.

| Tag | Attribute | Type | Required | Description |
|---|---|---|---|---|
| `tabs` | - | - | - | Container for one or more `tab` tags |
| `tab` | `label` | String | Yes | Label shown on the tab button |

```markdown
{% tabs %}
{% tab label="VS Code" %}

Content for VS Code

{% /tab %}
{% tab label="CLI" %}

Content for CLI

{% /tab %}
{% /tabs %}
```

#### `icon`

Renders an icon image with optional dark-mode support. Self-closing.

| Attribute | Type | Required | Default | Description |
|---|---|---|---|---|
| `src` | String | Yes | - | Image source URL |
| `srcDark` | String | No | `src` | Dark-mode image source |
| `alt` | String | No | `icon` | Alternative text |
| `size` | String | No | `1.2em` | Icon size |

```markdown
{% icon src="/docs/img/logo.svg" alt="Kilo Code" /%}
```

#### `svgIcon`

Inlines an SVG icon. Self-closing.

| Attribute | Type | Required | Default | Description |
|---|---|---|---|---|
| `src` | String | Yes | - | Path to the SVG file |
| `size` | String | No | `1em` | CSS width/height value |
| `label` | String | No | - | Accessible label; omit for decorative icons next to text |

```markdown
{% svgIcon src="/docs/img/logo.svg" label="Kilo Code" /%}
```

#### `image`

Renders a responsive image with an optional caption. Self-closing.

| Attribute | Type | Required | Default | Description |
|---|---|---|---|---|
| `src` | String | Yes | - | Image source URL |
| `alt` | String | Yes | - | Alternative text for accessibility |
| `width` | String | No | - | Width such as `500px` or `80%` |
| `height` | String | No | - | Height such as `300px` or `auto` |
| `caption` | String | No | - | Caption displayed below the image |

```markdown
{% image src="/docs/img/custom-rules/custom-rules.png" alt="Kilo Code ignores a request to read a sensitive file" width="600" /%}
```

#### `imageGallery`

Groups multiple `image` tags in a gallery. Accepts only tag children.

| Attribute | Type | Required | Default | Description |
|---|---|---|---|---|
| `columns` | String | No | - | Preferred number of columns on wide screens |
| `width` | String | No | - | Preferred width of each image |

```markdown
{% imageGallery columns="2" width="300px" %}
{% image src="/docs/img/custom-rules/custom-rules.png" alt="First screenshot" /%}
{% image src="/docs/img/custom-rules/custom-rules.png" alt="Second screenshot" /%}
{% /imageGallery %}
```

#### `kiloCodeIcon`

Renders the Kilo Code logo. Self-closing.

| Attribute | Type | Required | Default | Description |
|---|---|---|---|---|
| `size` | String | No | `1.2em` | CSS height value |

```markdown
{% kiloCodeIcon size="1.5em" /%}
```

#### `video` and `youtube`

Both embed a YouTube video in an accessible iframe. Self-closing.

| Attribute | Type | Required | Description |
|---|---|---|---|
| `url` | String | Yes | YouTube video URL |
| `title` | String | No | Accessible title for the iframe |
| `caption` | String | No | Caption displayed below the video |

```markdown
{% youtube url="https://www.youtube.com/watch?v=example" title="Kilo Code demo" /%}
{% video url="https://www.youtube.com/watch?v=example" title="Kilo Code demo" caption="Walkthrough" /%}
```

#### `flowDiagram`

Renders a named diagram. Self-closing.

| Attribute | Type | Required | Default | Description |
|---|---|---|---|---|
| `name` | String | Yes | - | Diagram key in `components/FlowDiagram/diagrams/index.ts` |
| `height` | String | No | `400px` | Height of the diagram container |

```markdown
{% flowDiagram name="bead-lifecycle" height="400px" /%}
```

#### `browserFrame`

Wraps content in a browser-style frame. Children may be paragraphs, tags, or lists.

| Attribute | Type | Required | Description |
|---|---|---|---|
| `url` | String | No | URL shown in the address bar |
| `caption` | String | No | Caption displayed below the frame |

```markdown
{% browserFrame url="https://app.kilo.ai" caption="Kilo dashboard" %}
Dashboard content.
{% /browserFrame %}
```

#### `linebreak`

Renders a line break (`<br>`). Self-closing and takes no attributes.

```markdown
First line{% linebreak /%}Second line
```

### Mermaid Diagrams

Use fenced `mermaid` blocks for architecture diagrams:

````markdown
```mermaid
flowchart LR
  A --> B
```
````

## Frontmatter and Platform Metadata

Pages use YAML frontmatter read by `pages/_app.tsx`:

```markdown
---
title: "Page title"
description: "Short page description for metadata"
platform: new
---
```

- `title` and `description` populate the page `<title>` and metadata tags
- `noindex: true` emits `<meta name="robots" content="noindex, nofollow">`; omit it for indexable pages
- `platform: new` marks a page for the current VS Code extension and CLI and shows the version banner
- Omitting `platform` or setting `platform: all` marks the page as universal and shows no banner
- Do not use the retired legacy platform metadata value

### Navigation platform badges

- Mirror `platform: "new"` on the corresponding link in `lib/nav/*.ts` so `SideNav` shows the **New** badge
- Omit `platform` (or use `all`) on universal links

## LLM-Generated Docs

This documentation site is maintained with AI assistance. When reviewing or editing:

- Verify technical accuracy manually
- Ensure examples actually work
- Check that terminology is consistent
- Explain why a flag or option is needed, not just that it exists
- Link the relevant reference documentation when describing platform-specific actions or shortcuts so the mapping is obvious
- State which plans and billing periods a fee applies to, including whether it covers annual plans, renewals, or only new monthly purchases
- Don't accept generated content without review

## Terminology

Use consistent terms throughout:

| Term | Use for |
|---|---|
| Kilo Code | The product name |
| kilo CLI | The command-line interface |
| VS Code extension | The VS Code extension |
| JetBrains plugin | The JetBrains IDE plugin |
| `kilo serve` | The local HTTP server |
| `kilo run` | The headless execution command |
| agent | The AI assistant |

## Navigation

- Add new pages to the appropriate nav file in `lib/nav/`
- Update `lib/nav/index.ts` to export the new nav section
- Navigation files are organized by section (e.g., `getting-started.ts`, `code-with-ai.ts`)

## Documentation Lifecycle

- Follow the branch naming convention: `docs/description-of-change`
- For documentation-only changes, create branches with the `docs/` prefix
- Update navigation when adding or removing pages
- Add redirects in `previous-docs-redirects.js` when moving or removing pages