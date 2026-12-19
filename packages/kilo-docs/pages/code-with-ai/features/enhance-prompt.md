---
title: "Enhance Prompt"
description: "Rewrite your draft prompts for clarity before sending them"
---

# Enhance Prompt

The Enhance Prompt feature helps you improve a draft prompt before you send it to the model. Click the {% codicon name="sparkle" /%} icon in the chat input, and Kilo Code sends your draft to the backend `/enhance-prompt` endpoint to rewrite it into a clearer, more specific request.

Enhance Prompt is a standalone rewrite. It does not answer your prompt, execute its instructions, or add workspace context such as file paths or selected code. The model only sees the draft text you enter in the chat input.

## Why use Enhance Prompt?

- **Improved clarity:** Kilo Code rephrases your draft to make it easier for the model to understand.
- **Better instructions:** The rewrite can make instructions more direct and specific about the response you want.
- **Reduced ambiguity:** Kilo Code removes vague wording and keeps the intent of your draft.
- **Consistency:** Kilo Code consistently formats rewritten prompts in a form ready to send.

### Before and after

{% image src="/docs/img/enhance-prompt/before.png" alt="Primitive draft prompt" width="300" /%}
{% image src="/docs/img/enhance-prompt/after.png" alt="Enhanced prompt" width="300" /%}

## How to use Enhance Prompt

1. **Type your draft prompt:** Enter your request in the Kilo Code chat input box as you normally would.
2. **Click the {% codicon name="sparkle" /%} icon:** Click the icon in the chat input instead of pressing Enter.
3. **Review the enhanced prompt:** Kilo Code replaces your draft with the rewritten version. Review it to make sure it matches your intent, and edit it further if needed.
4. **Undo if needed:** Press `Ctrl+Z` (`Cmd+Z` on macOS) to restore your original draft and any collapsed pastes.
5. **Send the enhanced prompt:** Press Enter or click the send icon ({% codicon name="send" /%}).

If the input is empty when you click the {% codicon name="sparkle" /%} icon, Kilo Code does not call the backend. Instead, it fills the input with a short explanation of how Enhance Prompt works so you can try it with a draft prompt.

## Choosing the enhancement model

Enhance Prompt uses your **Small Model** for fast, low-cost rewrites. Configure it in either place:

- In the VS Code extension, go to **Settings → Models → Small Model**.
- In `kilo.jsonc`, set the `small_model` key.

If you leave **Small Model** unset, Kilo Code picks a lightweight model on your current provider or falls back to your main model. See [Model Routing and Configuration](/docs/code-with-ai/agents/model-selection#model-routing-and-configuration) for the full fallback order and examples.

Enhance Prompt has no separate prompt template editor. It always uses the built-in rewrite instruction.

## Limitations and best practices

- **Review carefully:** Always review the rewritten prompt before sending. Enhance Prompt may reword something in a way that changes your intent.
- **Iterative process:** Click the {% codicon name="sparkle" /%} icon multiple times to refine your prompt further.
- **Draft-only rewrites:** Enhance Prompt does not read files, selections, or workspace context. Mention any files or details you want included in the draft itself.
- **Not a replacement for clear instructions:** Enhance Prompt helps, but specific prompts still produce the best results.
