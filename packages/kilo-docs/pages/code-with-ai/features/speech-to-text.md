---
title: Voice Transcription
description: Dictate prompts through your signed-in Kilo account in the VS Code extension and JetBrains plugin.
---

# Voice Transcription

Use voice input in prompt fields instead of typing. Voice input is available in both the VS Code extension and the JetBrains plugin. Transcription uses your Kilo account through Kilo Gateway.

Microphone button visibility differs by client. In VS Code, the microphone appears when the Kilo provider is enabled and you are signed in, or when a custom transcription base URL and model are configured. In JetBrains, the microphone appears in editable prompt fields whenever the prompt is ready; signing in to the Kilo provider is required to transcribe through Kilo Gateway.

---

## Get ready

Voice input needs access to the Kilo provider. Audio capture depends on your client.

### Audio capture

{% tabs %}
{% tab label="VS Code" %}

**macOS:** Records through native AVFoundation capture via `osascript`, so you do not need to install FFmpeg. If you set `KILO_FFMPEG_PATH` or `FFMPEG_PATH`, the extension uses that FFmpeg binary instead.

**Linux and Windows:** Uses the bundled FFmpeg helper included with the extension. If the bundled helper is unavailable, the extension falls back to a system `ffmpeg` binary in standard install locations or on your `PATH`. You only need to install FFmpeg manually if your installation is missing the bundled helper.

{% /tab %}
{% tab label="JetBrains" %}

Records audio through the IDE's Java sound support. The JetBrains plugin does not require FFmpeg.

{% /tab %}
{% /tabs %}

### Sign in

Enable and sign in to the Kilo provider to use voice input in prompt fields. Gateway transcription requests use your Kilo account through Kilo Gateway, so no separate OpenAI provider profile or API key is needed.

---

## Choose a model

{% tabs %}
{% tab label="VS Code" %}

You can optionally choose a transcription model in **Settings** > **Models** > **Speech to Text Model**. Kilo stores this choice as `experimental.speech_to_text_model` in your global Kilo CLI config (`~/.config/kilo/kilo.jsonc`).

The model list is discovered from the Kilo Gateway and reflects the transcription models available to your account or organization, so newly available models appear automatically.

{% /tab %}
{% tab label="JetBrains" %}

The JetBrains plugin selects an available Kilo Gateway transcription model automatically. The plugin has no speech model setting.

{% /tab %}
{% /tabs %}

---

## Use your own transcription service

{% tabs %}
{% tab label="VS Code" %}

By default the model list and the audio itself go through Kilo Gateway. To use another service, set a base URL in **Settings** > **Models** > **Speech to Text Base URL**. Any OpenAI-compatible transcription API works, including OpenAI, Groq, and a self-hosted Whisper server.

```json
{
  "experimental": {
    "speech_to_text_base_url": "https://api.openai.com/v1",
    "speech_to_text_api_key": "sk-...",
    "speech_to_text_model": "whisper-1"
  }
}
```

With a base URL set:

- You must also set an explicit transcription model ID (`experimental.speech_to_text_model`), as in the example above. Without an explicit model ID, the microphone button does not appear, because Kilo does not fall back to a Kilo Gateway model for a custom endpoint
- The model list is read from `{base_url}/models`, and the model field accepts any ID that service exposes
- Audio is uploaded straight to `{base_url}/audio/transcriptions` as a multipart request, so it never passes through Kilo Gateway
- The API key is sent as a bearer token, and voice input works without signing in to Kilo

Leave the base URL empty to go back to Kilo Gateway.

{% callout type="note" %}
A custom transcription base URL is a client-local credential endpoint. When your organization policy sets **Disable client BYOK**, custom transcription requests are blocked, including both the model catalog and audio upload. Enforcement is fail-closed: if the client cannot verify the active policy, custom endpoints remain unavailable. See [Managed permission policies](/docs/collaborate/enterprise/groups#managed-permission-policies).
{% /callout %}

{% callout type="warning" %}
The API key is stored as plain text in your Kilo config file. For a local server that needs no credentials, leave the key empty.
{% /callout %}

{% /tab %}
{% tab label="JetBrains" %}

Custom transcription endpoints are not supported in the JetBrains plugin. Voice input in JetBrains uses Kilo Gateway only.

{% /tab %}
{% /tabs %}

---

## Record prompts

Microphone button visibility differs by client. In VS Code it appears when the Kilo provider is enabled and you are signed in, or when a custom transcription base URL and model are configured. In JetBrains it appears in editable prompt fields whenever the prompt is ready; signing in to the Kilo provider is still required for transcription through Kilo Gateway.

1. Click the microphone button to start recording
2. Speak your message clearly
3. Click again to stop recording
4. Your speech is transcribed into text

Shortcuts differ by client:

{% tabs %}
{% tab label="VS Code" %}

You can also use **Cmd/Ctrl+K** while a Kilo prompt or review comment field is focused. Tap it to start or stop recording, or hold it while speaking and release to transcribe and submit the focused field. Press it during transcription to cancel.

{% /tab %}
{% tab label="JetBrains" %}

Use the **Toggle Voice Input** action to start or stop recording. It defaults to **Ctrl+K** and is configurable in **Settings** > **Keymap**.

{% /tab %}
{% /tabs %}

---

## Review details

{% tabs %}
{% tab label="VS Code" %}

- **Audio capture**: Uses native AVFoundation capture on macOS (unless `KILO_FFMPEG_PATH` or `FFMPEG_PATH` is set) and the bundled FFmpeg helper on Linux and Windows, with fallback to a system `ffmpeg` binary on `PATH`
- **Transcription**: Sends audio through Kilo Gateway with the selected transcription model, or straight to your own base URL when one is set

{% /tab %}
{% tab label="JetBrains" %}

- **Audio capture**: Uses the IDE's Java sound support and requires no FFmpeg installation
- **Transcription**: Sends audio through Kilo Gateway with an automatically selected Gateway transcription model. Custom base URLs are not supported

{% /tab %}
{% /tabs %}

---

## Fix issues

{% tabs %}
{% tab label="VS Code" %}

**Microphone button not appearing:**

- Enable and sign in to the Kilo provider, or set a custom transcription base URL together with an explicit `experimental.speech_to_text_model` value
- Confirm you are in a local VS Code window. Voice input is unavailable in remote windows such as Remote-SSH, WSL, and dev containers, because audio capture runs on the machine that hosts the extension

**Transcription errors:**

- Confirm the Kilo provider remains enabled and signed in, or that your custom base URL and API key are correct
- For a custom base URL, confirm the service exposes `/models` and `/audio/transcriptions`
- On Linux and Windows, verify a working `ffmpeg` binary is available on your PATH if the bundled helper cannot start. On macOS, confirm microphone access is allowed for the editor
- Check your internet connection
- Try speaking more clearly or adjusting your microphone settings

{% /tab %}
{% tab label="JetBrains" %}

**Microphone button not appearing:**

- Confirm you are in an editable prompt and the session prompt is ready
- Confirm the IDE has microphone access and that a microphone is available to Java sound
- Signing in to the Kilo provider is required for transcription, but it does not control whether the microphone button appears

**Transcription errors:**

- Confirm the Kilo provider remains enabled and signed in
- Check your internet connection
- Confirm your microphone is selected and allowed in the IDE and operating system
- Try speaking more clearly or adjusting your microphone settings

{% /tab %}
{% /tabs %}

---

## Know limits

{% tabs %}
{% tab label="VS Code" %}

Voice transcription in the VS Code extension has these requirements:

- Requires an active internet connection, unless your custom base URL points at a local service
- Requires a local VS Code window. In remote windows audio capture runs on the remote machine, which usually has no microphone
- On Linux and Windows, requires the bundled FFmpeg helper or a system `ffmpeg` binary on `PATH`
- Requires Kilo Gateway access through your Kilo account, or a custom OpenAI-compatible base URL with an explicit `experimental.speech_to_text_model` value when organization policy allows client-local credentials
- Transcription accuracy depends on audio quality and speech clarity

{% /tab %}
{% tab label="JetBrains" %}

Voice transcription in the JetBrains plugin has these requirements:

- Requires an active internet connection and Kilo Gateway access through your Kilo account
- Uses the IDE's Java sound support and does not require FFmpeg
- Custom transcription endpoints and speech model settings are not supported; the plugin selects an available Kilo Gateway model automatically
- Transcription accuracy depends on audio quality and speech clarity

{% /tab %}
{% /tabs %}
