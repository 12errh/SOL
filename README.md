# Sol

A minimal real-time voice friend and live speech-to-speech translator centered on a reactive WebGL particle bust over a pure black canvas.

## Features

- **Real-Time Voice Friend (`Talk` mode)**
  - **Gemini Live (`gemini-4-live`)** — native low-latency bidirectional voice conversation.
  - **Custom OpenAI-Compatible LLM** — bring your own provider (pre-configured with **Groq · `openai/gpt-oss-120b`**) with live speech-to-text (`gemini-3.5-transcribe-live`), streaming completions, tool calling, and single-stream TTS output (`gemini-3.8-flash-lite-tts`).
  - Built-in live tools: **web search** (with automatic Wikipedia + Google News RSS fallback when Gemini search hits quota limits), **breaking news headlines**, **weather** (Open-Meteo), **current time**, **safe math calculator**, **live currency converter**, **public webpage reader** (SSRF-protected), and **session tasks & notes** (`add`, `list`, `complete`, `remove`, `clear`).
- **Live Speech-to-Speech Translation (`Translate` mode)**
  - Powered by `gemini-4-live-translate` with 20 target languages, optional speaker voice mirroring or preset voices, and optional target-language echo.
- **Voice Demos**
  - Preview all six preset voices (`Zephyr`, `Puck`, `Kore`, `Charon`, `Fenrir`, `Aoede`) directly from the **Voice** tab with client-side caching.
- **Echo-Safe Audio & Human Barge-In**
  - Per-generation `GainNode` audio isolation with smooth fade-outs and a 140ms startup jitter cushion to avoid mid-word cuts or clicks.
  - Peak-hold echo envelope gate tuned to reported hardware `outputLatency`, post-speech acoustic tail guard, candidate-only pre-roll buffer, lower server VAD start sensitivity, and echo-transcript filtering so speaker bleed never interrupts replies while real human speech cuts in cleanly.
- **Minimal Black Canvas UI**
  - Full-viewport reactive `ParticleAgent` WebGL bust with live mic/output reactivity, subtle state labels, toggleable captions, and a compact floating dock.

## Requirements

- **Node.js** 22+ (runs `server.ts` directly via Node's native TypeScript execution)
- A **Gemini API key** (`GEMINI_API_KEY`)
- *(Optional)* A **Groq API key** (`GROQ_API_KEY`) or any public HTTPS OpenAI-compatible provider key

## Quick Start

1. **Install dependencies**

   ```bash
   npm install
   ```

2. **Configure environment variables**

   ```bash
   cp .env.example .env.local
   ```

   Edit `.env.local` and set at least `GEMINI_API_KEY`.

3. **Start the development server**

   ```bash
   npm run dev
   ```

   Open `http://localhost:3000` in a browser with microphone access.

4. **Production build & start**

   ```bash
   npm run build
   npm start
   ```

## Deploy to Vercel

Sol works natively on **Vercel** with no custom WebSocket server required:

- **`/api/live-token`** mints a single-use, short-lived ephemeral token so the browser connects directly to Gemini Live (`gemini-4-live`, `gemini-4-live-translate`, `gemini-3.5-transcribe-live`) without ever exposing `GEMINI_API_KEY`.
- **`/api/tool`** runs all 8 tools (`searchWeb`, `getNewsHeadlines`, `getWeather`, `getCurrentTime`, `calculate`, `convertCurrency`, `readWebPage`, `manageNotes`) on serverless functions.
- **`/api/llm-turn`** streams OpenAI-compatible LLM replies (e.g. Groq `openai/gpt-oss-120b`) and TTS PCM audio over HTTP NDJSON with instant abort on interruption.
- **`/api/voice-preview`** returns cached WAV voice demos.

To deploy: push this repo to GitHub, import it into Vercel, set `GEMINI_API_KEY` (and optionally `GROQ_API_KEY`) in **Project Settings → Environment Variables**, and deploy.

## Environment Variables

| Variable | Required | Description |
| --- | --- | --- |
| `GEMINI_API_KEY` | Yes | Server-side API key used for Gemini Live, Live Translate, Live Transcribe, grounded web search, and TTS previews. |
| `APP_URL` | No | Public base URL where the app is hosted (defaults to `http://localhost:3000`). |
| `GROQ_API_KEY` | No | Optional server-side key for the Groq (`openai/gpt-oss-120b`) preset. You can also enter a key in the **Brain** tab (kept in browser memory for the current tab only). |
| `OPENAI_COMPAT_API_KEY` | No | Optional fallback server-side key for any other public HTTPS OpenAI-compatible endpoint. |

## Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Starts the custom Next.js + WebSocket server on port `3000`. |
| `npm run build` | Builds the Next.js production bundle. |
| `npm start` | Runs the production server on port `3000`. |
| `npm run lint` | Runs ESLint across the repository. |
| `npm test` | Runs unit tests for audio, state, tools, OpenAI-compatible config, and barge-in logic. |
| `npm run clean` | Cleans Next.js build artifacts. |

## Security Notes

- `GEMINI_API_KEY` is read strictly on the server and is never exposed to the browser.
- Any custom provider API key entered in the UI stays in React memory for the current session only and is never written to `localStorage`.
- Custom LLM base URLs are validated on the server to require public `https://` endpoints and block loopback, private, and link-local addresses.
- Voice preview requests accept only supported preset voice names.

## Project Structure

```text
app/
  api/voice-preview/route.ts   # Cached preset voice demo endpoint (WAV 24kHz)
  globals.css                  # Tailwind v4 global styling
  layout.tsx                   # Root layout, font, and metadata
  page.tsx                     # Entry page rendering the live canvas
components/
  live-canvas.tsx              # Minimal HUD, mode/language controls, Voice & Brain popover
  ui/particle-agent.tsx        # Reactive WebGL particle bust component
hooks/
  use-live-agent.ts            # WebSocket client, Web Audio scheduler, and echo-safe barge-in
lib/
  agent-state.ts               # State resolution, voice & language catalogs, config validation
  audio-utils.ts               # PCM16 encode/decode, resampling, RMS loudness
  live-tools.ts                # System persona, weather, time, and citation helpers
  openai-compat.ts             # Groq preset, URL validation, tool schemas, sentence buffer
  server-openai-turn.ts        # OpenAI-compatible SSE streaming + tools + single-stream TTS
  voice-barge.ts               # Peak-hold echo envelope, pre-roll buffer, echo filter
  *.test.ts                    # Unit test suites (node:test)
server.ts                      # Custom HTTP + WebSocket (/api/live) server
```
