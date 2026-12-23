---
title: "Code Actions"
description: "Quick code actions and refactoring with Kilo Code"
---

# Code Actions

Code Actions are a powerful feature of VS Code that provide quick fixes, refactorings, and other code-related suggestions directly within the editor. Kilo Code integrates with this system to offer AI-powered assistance for common coding tasks.

{% callout type="info" %}
Code Actions are a **VS Code extension feature** and are not available in the CLI/TUI.
{% /callout %}

## Available Code Actions

The extension provides code actions via the editor context menu and lightbulb:

- **Add to Context:** Adds selected code (with file path and line numbers) to the active chat session. The selection appears in the chat input as a collapsible context card. Expand a card to review the code, open the file, or remove it. Keyboard shortcut: `Cmd+K Cmd+A` (Mac) or `Ctrl+K Ctrl+A` (Windows/Linux).
- **Explain Code:** Asks Kilo to explain the selected code.
- **Fix Code:** Asks Kilo to fix problems in the selected code.
- **Improve Code:** Asks Kilo to suggest improvements to the selected code.

### Agent Manager Integration

**Add to Context** routes to the last focused chat, including the current **Agent Manager** session or an editor-tab chat, and falls back to the sidebar chat if no other chat has focus.

**Explain Code**, **Fix Code**, and **Improve Code** always open the sidebar chat and send their prompt there, even when the Agent Manager is active. To work on selected code in an Agent Manager session, add it to context or paste it into the session.

### Terminal Context Menu

The extension also adds code actions to the **terminal context menu**:

- **Add Terminal Content:** Adds selected terminal output to the chat context.
- **Fix Command:** Asks Kilo to fix a failed terminal command.
- **Explain Command:** Asks Kilo to explain a terminal command or its output.

By using Kilo Code's Code Actions, you can quickly get AI-powered assistance directly within your coding workflow. This can save you time and help you write better code.
