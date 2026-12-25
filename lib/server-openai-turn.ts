import type { GoogleGenAI } from "@google/genai";
import {
  OPENAI_FRIEND_TOOLS,
  SentenceStreamBuffer,
  buildChatCompletionsUrl,
  trimConversationHistory,
  type CustomLlmConfig,
  type OpenAiMessage,
  type OpenAiToolCall,
} from "./openai-compat.ts";
import {
  FRIEND_SYSTEM_INSTRUCTION,
  fetchWeather,
  formatCurrentTime,
  toolNameToKind,
  type CitationSource,
} from "./live-tools.ts";

const MAX_TOOL_ROUNDS = 4;

export interface RunOpenAiTurnCallbacks {
  onTranscriptDelta: (fullText: string) => void;
  onAudioChunk: (base64Pcm24k: string) => void;
  onToolState: (tool: "search" | "weather" | "time" | null, status: "running" | "done") => void;
  onSources: (sources: CitationSource[]) => void;
  runSearchWeb: (query: string) => Promise<{ answer: string; sources: CitationSource[] }>;
}

export interface RunOpenAiTurnParams {
  userText: string;
  history: OpenAiMessage[];
  config: CustomLlmConfig;
  voiceName: string;
  audioAi: GoogleGenAI;
  signal: AbortSignal;
  callbacks: RunOpenAiTurnCallbacks;
}

/**
 * Prefetching sentence slot so sentence N+1 begins TTS synthesis immediately
 * while sentence N is still streaming audio chunks to the client, removing
 * inter-sentence pauses completely while preserving exact spoken order.
 */
interface PrefetchedSentence {
  chunks: string[];
  done: boolean;
  error: unknown;
  notify: (() => void) | null;
}

function createPrefetchedSentence(
  text: string,
  voiceName: string,
  audioAi: GoogleGenAI,
  signal: AbortSignal,
): PrefetchedSentence {
  const slot: PrefetchedSentence = {
    chunks: [],
    done: false,
    error: null,
    notify: null,
  };

  const wake = () => {
    if (slot.notify) {
      const fn = slot.notify;
      slot.notify = null;
      fn();
    }
  };

  void (async () => {
    try {
      if (!text.trim() || signal.aborted) return;
      const stream = await audioAi.interactions.create({
        model: "gemini-3.8-flash-lite-tts",
        input: [
          {
            type: "text",
            text,
            annotations: [
              {
                type: "speech_metadata",
                style: "Warm, natural, relaxed friend speaking casually at an easy conversational pace",
              },
            ],
          },
        ],
        response_format: { type: "audio" },
        generation_config: {
          speech_config: [{ language: "en-US", voice: voiceName }],
        },
        stream: true,
        store: false,
      });

      for await (const event of stream) {
        if (signal.aborted) break;
        if (event.event_type === "step.delta" && event.delta.type === "audio" && event.delta.data) {
          slot.chunks.push(event.delta.data);
          wake();
        }
      }
    } catch (err) {
      if (!signal.aborted) {
        slot.error = err;
      }
    } finally {
      slot.done = true;
      wake();
    }
  })();

  return slot;
}

async function flushPrefetchedSlot(
  slot: PrefetchedSentence,
  signal: AbortSignal,
  onAudioChunk: (base64Pcm: string) => void,
): Promise<void> {
  while (!signal.aborted) {
    while (slot.chunks.length > 0) {
      if (signal.aborted) return;
      const chunk = slot.chunks.shift();
      if (chunk) onAudioChunk(chunk);
    }
    if (slot.done) break;
    await new Promise<void>((resolve) => {
      slot.notify = resolve;
    });
  }
  if (slot.error && !signal.aborted) {
    throw slot.error;
  }
}

/**
 * Execute one OpenAI-compatible SSE streaming turn (e.g. Groq openai/gpt-oss-120b)
 * with full tool-calling loop and pipelined gapless sentence-by-sentence TTS playback.
 */
export async function runOpenAiVoiceTurn({
  userText,
  history,
  config,
  voiceName,
  audioAi,
  signal,
  callbacks,
}: RunOpenAiTurnParams): Promise<OpenAiMessage[]> {
  const apiKey =
    config.apiKey ||
    (config.baseUrl.includes("groq.com") ? process.env.GROQ_API_KEY : undefined) ||
    process.env.OPENAI_COMPAT_API_KEY;

  if (!apiKey) {
    throw new Error(
      config.baseUrl.includes("groq.com")
        ? "Add your Groq API key in Voice & Brain settings to use gpt-oss-120b."
        : "Add an API key for your OpenAI-compatible endpoint in Voice & Brain settings.",
    );
  }

  const endpoint = buildChatCompletionsUrl(config.baseUrl);
  const working: OpenAiMessage[] =
    history.length > 0 && history[0].role === "system"
      ? [...history]
      : [{ role: "system", content: FRIEND_SYSTEM_INSTRUCTION }, ...history];

  working.push({ role: "user", content: userText });

  const sentenceBuffer = new SentenceStreamBuffer(240);
  let fullAssistantText = "";
  let firstTtsError: unknown = null;

  // Pipelined TTS queue: synthesis starts in parallel, emission stays strictly sequential.
  const ttsQueue: PrefetchedSentence[] = [];
  let queueNotify: (() => void) | null = null;
  let producerDone = false;

  const wakeQueue = () => {
    if (queueNotify) {
      const fn = queueNotify;
      queueNotify = null;
      fn();
    }
  };

  const abortListener = () => wakeQueue();
  signal.addEventListener("abort", abortListener, { once: true });

  // Hold short sentences together so normal 1-3 sentence friend replies synthesize
  // as one continuous, naturally breathed stream with zero inter-sentence cuts.
  let heldSegment = "";
  const MIN_EARLY_FLUSH_CHARS = 280;
  const enqueueSentence = (sentence: string, force = false) => {
    const cleaned = sentence.trim();
    if (!cleaned && !force) return;
    if (signal.aborted) return;

    const combined = [heldSegment, cleaned].filter(Boolean).join(" ").trim();
    if (!combined) return;
    if (!force && combined.length < MIN_EARLY_FLUSH_CHARS) {
      heldSegment = combined;
      return;
    }
    heldSegment = "";

    const slot = createPrefetchedSentence(combined, voiceName, audioAi, signal);
    ttsQueue.push(slot);
    wakeQueue();
  };

  const drainer = (async () => {
    while (!signal.aborted) {
      const next = ttsQueue.shift();
      if (next) {
        try {
          await flushPrefetchedSlot(next, signal, callbacks.onAudioChunk);
        } catch (err) {
          if (!firstTtsError && !signal.aborted) {
            const raw = err instanceof Error ? err.message : String(err);
            firstTtsError = /429|rate limit|too_many_requests/i.test(raw)
              ? new Error("Voice synthesis rate limit reached. Try switching Brain to Gemini Live or wait a bit.")
              : err;
          }
        }
        continue;
      }
      if (producerDone) break;
      await new Promise<void>((resolve) => {
        queueNotify = resolve;
      });
    }
  })();

  const isGptOss = config.model.toLowerCase().includes("gpt-oss");

  try {
    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      if (signal.aborted) break;

      const payloadMessages = trimConversationHistory(working, 22);
      const requestBody: Record<string, unknown> = {
        model: config.model,
        messages: payloadMessages,
        tools: OPENAI_FRIEND_TOOLS,
        tool_choice: "auto",
        stream: true,
        temperature: 0.8,
        max_tokens: 1024,
      };
      if (isGptOss) {
        requestBody.reasoning_effort = "low";
      }

      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(requestBody),
        signal,
      });

      if (!res.ok) {
        let detail = `LLM request failed (${res.status})`;
        try {
          const errBody = (await res.json()) as { error?: { message?: string } };
          if (errBody?.error?.message) {
            detail = errBody.error.message.slice(0, 160);
          }
        } catch {
          // Ignore parse failure.
        }
        if (res.status === 401 || res.status === 403) {
          throw new Error("Invalid API key for your OpenAI-compatible provider.");
        }
        throw new Error(detail);
      }

      if (!res.body) {
        throw new Error("Streaming response body was empty.");
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let sseRemainder = "";
      let roundContent = "";
      const toolCallMap = new Map<number, OpenAiToolCall>();

      while (true) {
        if (signal.aborted) {
          await reader.cancel().catch(() => {});
          break;
        }
        const { value, done } = await reader.read();
        if (done) break;

        sseRemainder += decoder.decode(value, { stream: true });
        const lines = sseRemainder.split("\n");
        sseRemainder = lines.pop() ?? "";

        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line.startsWith("data:")) continue;
          const dataStr = line.slice(5).trim();
          if (!dataStr || dataStr === "[DONE]") continue;

          let chunk: {
            choices?: Array<{
              delta?: {
                content?: string | null;
                tool_calls?: Array<{
                  index: number;
                  id?: string;
                  function?: { name?: string; arguments?: string };
                }>;
              };
            }>;
          };
          try {
            chunk = JSON.parse(dataStr) as typeof chunk;
          } catch {
            continue;
          }

          const delta = chunk.choices?.[0]?.delta;
          if (!delta) continue;

          if (typeof delta.content === "string" && delta.content.length > 0) {
            roundContent += delta.content;
            fullAssistantText = fullAssistantText
              ? `${fullAssistantText}${delta.content}`
              : delta.content;
            callbacks.onTranscriptDelta(fullAssistantText.trim());

            const readySentences = sentenceBuffer.push(delta.content);
            for (const sentence of readySentences) {
              enqueueSentence(sentence);
            }
          }

          if (Array.isArray(delta.tool_calls)) {
            for (const tc of delta.tool_calls) {
              const idx = tc.index ?? 0;
              const existing = toolCallMap.get(idx) ?? {
                id: tc.id || `call_${round}_${idx}`,
                type: "function" as const,
                function: { name: "", arguments: "" },
              };
              if (tc.id) existing.id = tc.id;
              if (tc.function?.name) existing.function.name += tc.function.name;
              if (tc.function?.arguments) existing.function.arguments += tc.function.arguments;
              toolCallMap.set(idx, existing);
            }
          }
        }
      }

      if (signal.aborted) break;

      const toolCalls = Array.from(toolCallMap.values()).filter((tc) => tc.function.name.length > 0);
      if (toolCalls.length === 0) {
        if (roundContent.trim()) {
          working.push({ role: "assistant", content: roundContent.trim() });
        }
        break;
      }

      // Flush any pre-tool sentence before executing tools so the friend sounds responsive.
      const preToolSentence = sentenceBuffer.flush();
      if (preToolSentence) {
        enqueueSentence(preToolSentence, true);
      } else if (heldSegment) {
        enqueueSentence("", true);
      }

      working.push({
        role: "assistant",
        content: roundContent.trim() || null,
        tool_calls: toolCalls,
      });

      for (const tc of toolCalls) {
        if (signal.aborted) break;
        const name = tc.function.name;
        const kind = toolNameToKind(name);
        callbacks.onToolState(kind, "running");

        let args: Record<string, unknown> = {};
        try {
          args = tc.function.arguments
            ? (JSON.parse(tc.function.arguments) as Record<string, unknown>)
            : {};
        } catch {
          args = {};
        }

        let toolOutput: Record<string, unknown>;
        try {
          if (name === "searchWeb") {
            const query = typeof args.query === "string" ? args.query : "";
            const result = await callbacks.runSearchWeb(query);
            if (result.sources.length > 0) callbacks.onSources(result.sources);
            toolOutput = { answer: result.answer, sources: result.sources.map((s) => s.title) };
          } else if (name === "getWeather") {
            const city = typeof args.city === "string" ? args.city : "";
            toolOutput = { ...(await fetchWeather(city)) };
          } else if (name === "getCurrentTime") {
            const timezone = typeof args.timezone === "string" ? args.timezone : "UTC";
            toolOutput = { ...formatCurrentTime(timezone) };
          } else {
            toolOutput = { error: `Unknown tool: ${name}` };
          }
        } catch (err) {
          toolOutput = { error: err instanceof Error ? err.message : "Tool execution failed." };
        }

        working.push({
          role: "tool",
          tool_call_id: tc.id,
          name,
          content: JSON.stringify(toolOutput),
        });
      }

      callbacks.onToolState(null, "done");
    }

    const tail = sentenceBuffer.flush();
    if ((tail || heldSegment) && !signal.aborted) {
      const finalPiece = [heldSegment, tail].filter(Boolean).join(" ").trim();
      heldSegment = "";
      if (finalPiece) {
        const slot = createPrefetchedSentence(finalPiece, voiceName, audioAi, signal);
        ttsQueue.push(slot);
        wakeQueue();
      }
    }
  } finally {
    producerDone = true;
    wakeQueue();
    await drainer;
    signal.removeEventListener("abort", abortListener);
  }

  if (firstTtsError && !signal.aborted) {
    throw firstTtsError;
  }

  return trimConversationHistory(working, 22);
}
