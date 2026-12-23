---
title: Voice Transcription
description: Dictate prompts through your signed-in Kilo account.
---

# Voice Transcription

Use voice input in prompt fields instead of typing. When the Kilo provider is enabled and you are signed in, the microphone appears automatically and transcription uses your account through Kilo Gateway.

---

## Get ready

Voice input needs access to the Kilo provider. Audio capture works out of the box on macOS, and on Linux and Windows it uses the bundled FFmpeg helper.

### Audio capture

**macOS:** Records through native AVFoundation capture via `osascript`, so you do not need to install FFmpeg. If you set `KILO_FFMPEG_PATH` or `FFMPEG_PATH`, the extension uses that FFmpeg binary instead.

**Linux and Windows:** Use the bundled FFmpeg helper included with the extension. If the bundled helper is unavailable, the extension falls back to a system `ffmpeg` binary in standard install locations or on your `PATH`. You only need to install FFmpeg manually if your installation is missing the bundled helper.

### Sign in

Enable and sign in to the Kilo provider to use voice input in prompt fields. Requests use your Kilo account through Kilo Gateway, so no separate OpenAI provider profile or API key is needed.

---

## Choose a model

You can optionally choose a transcription model in **Settings** > **Models** > **Speech to Text Model**. Kilo stores this choice as `experimental.speech_to_text_model` in your global Kilo CLI config (`~/.config/kilo/kilo.jsonc`).

The model list is discovered from the Kilo Gateway and reflects the transcription models available to your account or organization, so newly available models appear automatically.

---

## Use your own transcription service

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

---

## Record prompts

When you are signed in to the enabled Kilo provider, a microphone button appears in prompt fields:

1. Click the microphone button to start recording
2. Speak your message clearly
3. Click again to stop recording
4. Your speech is transcribed into text

You can also use **Cmd/Ctrl+K** while a Kilo prompt or review comment field is focused. Tap it to start or stop recording, or hold it while speaking and release to transcribe and submit the focused field. Press it during transcription to cancel.

---

## Review details

- **Audio capture**: Uses native AVFoundation capture on macOS (unless `KILO_FFMPEG_PATH` or `FFMPEG_PATH` is set) and the bundled FFmpeg helper on Linux and Windows, with fallback to a system `ffmpeg` binary on `PATH`
- **Transcription**: Sends audio through Kilo Gateway with the selected transcription model, or straight to your own base URL when one is set

---

## Fix issues

**Microphone button not appearing:**

- Enable and sign in to the Kilo provider, or set a custom transcription base URL together with an explicit `experimental.speech_to_text_model` value
- Confirm you are in a local VS Code window. Voice input is unavailable in remote windows such as Remote-SSH, WSL, and dev containers, because audio capture runs on the machine that hosts the extension

**Transcription errors:**

- Confirm the Kilo provider remains enabled and signed in, or that your custom base URL and API key are correct
- For a custom base URL, confirm the service exposes `/models` and `/audio/transcriptions`
- On Linux and Windows, verify a working `ffmpeg` binary is available on your PATH if the bundled helper cannot start. On macOS, confirm microphone access is allowed for the editor
- Check your internet connection
- Try speaking more clearly or adjusting your microphone settings

---

## Know limits

Voice transcription has these requirements:

- Requires an active internet connection, unless your custom base URL points at a local service
- Requires a local VS Code window. In remote windows audio capture runs on the remote machine, which usually has no microphone
- On Linux and Windows, requires the bundled FFmpeg helper or a system `ffmpeg` binary on `PATH`
- Requires Kilo Gateway access through your Kilo account, or a custom OpenAI-compatible base URL with an explicit `experimental.speech_to_text_model` value when organization policy allows client-local credentials
- Transcription accuracy depends on audio quality and speech clarity
