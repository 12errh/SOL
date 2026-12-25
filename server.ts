import http from "node:http";
import { parse } from "node:url";
import next from "next";
import { WebSocketServer, WebSocket } from "ws";
import {
  GoogleGenAI,
  Modality,
  StartSensitivity,
  Type,
  type FunctionDeclaration,
  type LiveServerMessage,
} from "@google/genai";
import {
  validateInitConfig,
  DEFAULT_FRIEND_VOICE,
} from "./lib/agent-state.ts";
import {
  FRIEND_SYSTEM_INSTRUCTION,
  NoteManager,
  toolNameToKind,
} from "./lib/live-tools.ts";
import {
  validateCustomLlmConfig,
  type CustomLlmConfig,
  type OpenAiMessage,
} from "./lib/openai-compat.ts";
import { runOpenAiVoiceTurn } from "./lib/server-openai-turn.ts";
import { executeFriendTool } from "./lib/server-tool-runner.ts";
import { isLikelyEchoTranscript } from "./lib/voice-barge.ts";

const dev = process.env.NODE_ENV !== "production";
const hostname = "0.0.0.0";
const port = Number(process.env.PORT) || 3000;

// Shared server-side client for Interactions API (grounded web search tool).
const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: {
      "User-Agent": "aistudio-build",
    },
  },
});

// Dedicated v1beta client for Gemini Live API (BidiGenerateContent requires v1beta).
const liveAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: "v1beta",
  httpOptions: {
    headers: {
      "User-Agent": "aistudio-build",
    },
  },
});

// Dedicated v1beta client for Gemini 3.8 TTS streaming PCM output.
const audioAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: "v1beta",
  httpOptions: {
    headers: {
      "User-Agent": "aistudio-build",
    },
  },
});

const friendToolDeclarations: FunctionDeclaration[] = [
  {
    name: "searchWeb",
    description:
      "Searches the live web for current events, news, sports results, releases, or facts during casual conversation.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: {
          type: Type.STRING,
          description: "A concise natural web search query.",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "getNewsHeadlines",
    description:
      "Fetches top live breaking news headlines, optionally filtered by topic like 'tech', 'sports', 'AI', or 'world'.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        topic: {
          type: Type.STRING,
          description: "Optional topic filter. Omit or leave empty for top world headlines.",
        },
      },
    },
  },
  {
    name: "getWeather",
    description: "Checks the current live weather conditions and temperature for a city.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        city: {
          type: Type.STRING,
          description: "City name, e.g. 'Tokyo', 'London', 'San Francisco', or 'Lahore'.",
        },
      },
      required: ["city"],
    },
  },
  {
    name: "getCurrentTime",
    description:
      "Gets the current local time and date for an IANA timezone (e.g. 'America/Los_Angeles', 'Europe/London', 'UTC').",
    parameters: {
      type: Type.OBJECT,
      properties: {
        timezone: {
          type: Type.STRING,
          description: "IANA timezone identifier. Defaults to 'UTC' if unsure.",
        },
      },
      required: ["timezone"],
    },
  },
  {
    name: "calculate",
    description:
      "Safely evaluates math expressions (+ - * / % ^, parentheses, sqrt, abs, round, sin, cos, tan, log, pi, e).",
    parameters: {
      type: Type.OBJECT,
      properties: {
        expression: {
          type: Type.STRING,
          description: "Math expression to evaluate, e.g. '(145 * 1.18) / 4'.",
        },
      },
      required: ["expression"],
    },
  },
  {
    name: "convertCurrency",
    description: "Converts an amount between currencies using live exchange rates.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        amount: {
          type: Type.NUMBER,
          description: "Numeric amount to convert.",
        },
        from: {
          type: Type.STRING,
          description: "3-letter source currency code, e.g. 'USD'.",
        },
        to: {
          type: Type.STRING,
          description: "3-letter target currency code, e.g. 'PKR' or 'EUR'.",
        },
      },
      required: ["amount", "from", "to"],
    },
  },
  {
    name: "readWebPage",
    description:
      "Fetches and extracts readable text from a public HTTPS webpage URL so you can summarize or answer questions about it.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        url: {
          type: Type.STRING,
          description: "Full public https:// URL to read.",
        },
      },
      required: ["url"],
    },
  },
  {
    name: "manageNotes",
    description:
      "Manages the user's personal task and note list for this session (add, list, complete, remove, clear).",
    parameters: {
      type: Type.OBJECT,
      properties: {
        action: {
          type: Type.STRING,
          description: "One of: 'add', 'list', 'complete', 'remove', 'clear'.",
        },
        text: {
          type: Type.STRING,
          description: "Task or note text (when action is 'add').",
        },
        id: {
          type: Type.NUMBER,
          description: "Task ID number (when action is 'complete' or 'remove').",
        },
      },
      required: ["action"],
    },
  },
];

function sendJson(ws: WebSocket, payload: Record<string, unknown>) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function humanizeLiveError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (/API_KEY_INVALID|PERMISSION_DENIED|403|401/i.test(raw)) {
    return "Please check your Gemini API key in Settings > Secrets.";
  }
  if (/RESOURCE_EXHAUSTED|429/i.test(raw)) {
    return "Rate limit reached. Please wait a moment and try again.";
  }
  if (/NOT_FOUND|404/i.test(raw)) {
    return "Live voice model is currently unavailable for this key.";
  }
  return raw.slice(0, 180) || "Unable to connect to live session.";
}

type LiveSession = Awaited<ReturnType<typeof liveAi.live.connect>>;

const app = next({ dev, hostname, port });
const handle = app.getRequestHandler();

await app.prepare();

const server = http.createServer((req, res) => {
  const parsedUrl = parse(req.url ?? "/", true);
  void handle(req, res, parsedUrl);
});

const wss = new WebSocketServer({ noServer: true });
const nextUpgradeHandler = app.getUpgradeHandler();

server.on("upgrade", (req, socket, head) => {
  const parsedUrl = parse(req.url ?? "/", true);
  if (parsedUrl.pathname === "/api/live") {
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit("connection", ws, req);
    });
    return;
  }
  void nextUpgradeHandler(req, socket, head);
});

wss.on("connection", (clientWs) => {
  let session: LiveSession | null = null;
  let sessionMode: "talk" | "translate" = "talk";
  let sessionEngine: "gemini-live" | "openai-compat" = "gemini-live";
  let voiceName = DEFAULT_FRIEND_VOICE;
  let customLlmConfig: CustomLlmConfig | null = null;
  let history: OpenAiMessage[] = [];
  let pendingTranscript = "";
  let assistantSpokenText = "";
  let assistantOutputUntilMs = 0;
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let activeTurnAbort: AbortController | null = null;
  let closing = false;
  let initializing = false;
  const noteManager = new NoteManager();
  const pendingAudio: string[] = [];

  const clearFlushTimer = () => {
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
  };

  const interruptActiveTurn = () => {
    assistantSpokenText = "";
    assistantOutputUntilMs = 0;
    if (activeTurnAbort) {
      activeTurnAbort.abort();
      activeTurnAbort = null;
      sendJson(clientWs, { type: "interrupted" });
    }
  };

  const cleanup = () => {
    if (closing) return;
    closing = true;
    clearFlushTimer();
    interruptActiveTurn();
    pendingAudio.length = 0;
    if (session) {
      try {
        session.close();
      } catch {
        // Ignore close errors during teardown.
      }
      session = null;
    }
  };

  const triggerOpenAiTurn = async () => {
    clearFlushTimer();
    const utterance = pendingTranscript.trim();
    pendingTranscript = "";
    if (!utterance || !customLlmConfig || closing) return;

    // Cancel any in-flight reply so the latest human utterance always wins cleanly.
    interruptActiveTurn();

    const controller = new AbortController();
    activeTurnAbort = controller;
    assistantSpokenText = "";
    assistantOutputUntilMs = Date.now() + 800;

    sendJson(clientWs, { type: "thinking", active: true });
    try {
      const updatedHistory = await runOpenAiVoiceTurn({
        userText: utterance,
        history,
        config: customLlmConfig,
        voiceName,
        audioAi,
        signal: controller.signal,
        callbacks: {
          onTranscriptDelta: (fullText) => {
            if (!controller.signal.aborted) {
              assistantSpokenText = fullText;
              sendJson(clientWs, { type: "outputTranscript", text: fullText });
            }
          },
          onAudioChunk: (data) => {
            if (!controller.signal.aborted) {
              const approxBytes = Math.floor((data.length * 3) / 4);
              const chunkMs = (approxBytes / 2 / 24000) * 1000;
              const base = Math.max(Date.now(), assistantOutputUntilMs);
              assistantOutputUntilMs = base + chunkMs;
              sendJson(clientWs, { type: "audio", data });
            }
          },
          onToolState: (tool, status) => {
            if (!controller.signal.aborted) {
              sendJson(clientWs, { type: "tool", tool, status });
            }
          },
          onSources: (sources) => {
            if (!controller.signal.aborted) {
              sendJson(clientWs, { type: "sources", sources });
            }
          },
          executeTool: (name, args) =>
            executeFriendTool({
              name,
              args,
              ai,
              noteManager,
              onSources: (sources) => {
                if (!controller.signal.aborted) {
                  sendJson(clientWs, { type: "sources", sources });
                }
              },
            }),
        },
      });
      if (!controller.signal.aborted) {
        history = updatedHistory;
        sendJson(clientWs, { type: "turnComplete" });
      }
    } catch (err) {
      if (!controller.signal.aborted && !closing) {
        sendJson(clientWs, {
          type: "error",
          message: err instanceof Error ? err.message : "Custom LLM reply failed.",
        });
      }
    } finally {
      if (activeTurnAbort === controller) {
        activeTurnAbort = null;
      }
      sendJson(clientWs, { type: "thinking", active: false });
    }
  };

  const handleToolCalls = async (
    activeSession: LiveSession,
    calls: Array<{ id?: string; name?: string; args?: Record<string, unknown> }>,
  ) => {
    const responses: Array<{ id?: string; name?: string; response: Record<string, unknown> }> = [];
    for (const call of calls) {
      const name = call.name ?? "";
      const kind = toolNameToKind(name);
      sendJson(clientWs, { type: "tool", tool: kind, status: "running" });
      try {
        const result = await executeFriendTool({
          name,
          args: (call.args ?? {}) as Record<string, unknown>,
          ai,
          noteManager,
          onSources: (sources) => {
            sendJson(clientWs, { type: "sources", sources });
          },
        });
        responses.push({
          id: call.id,
          name,
          response: result,
        });
      } catch (err) {
        responses.push({
          id: call.id,
          name,
          response: {
            error: err instanceof Error ? err.message : "Tool execution failed.",
          },
        });
      }
    }

    if (!closing && session === activeSession) {
      activeSession.sendToolResponse({ functionResponses: responses });
      sendJson(clientWs, { type: "tool", tool: null, status: "done" });
    }
  };

  const openLiveSession = async (rawConfig: unknown) => {
    if (initializing || session || closing) return;
    initializing = true;

    if (!process.env.GEMINI_API_KEY) {
      sendJson(clientWs, {
        type: "error",
        message: "Gemini API key is missing. Add it in Settings > Secrets.",
      });
      clientWs.close();
      return;
    }

    const cfg = validateInitConfig(rawConfig);
    sessionMode = cfg.mode;
    sessionEngine = cfg.engine;
    voiceName = cfg.voiceName ?? DEFAULT_FRIEND_VOICE;

    if (sessionEngine === "openai-compat") {
      const rawObj = (rawConfig && typeof rawConfig === "object" ? rawConfig : {}) as Record<string, unknown>;
      const validatedCustom = validateCustomLlmConfig(rawObj.customLlm);
      if (!validatedCustom) {
        sendJson(clientWs, {
          type: "error",
          message: "Please enter a valid HTTPS OpenAI-compatible base URL.",
        });
        clientWs.close();
        return;
      }
      const hasKey =
        Boolean(validatedCustom.apiKey) ||
        (validatedCustom.baseUrl.includes("groq.com") && Boolean(process.env.GROQ_API_KEY)) ||
        Boolean(process.env.OPENAI_COMPAT_API_KEY);
      if (!hasKey) {
        sendJson(clientWs, {
          type: "error",
          message: validatedCustom.baseUrl.includes("groq.com")
            ? "Add your Groq API key in Voice & Brain settings to use gpt-oss-120b."
            : "Add an API key for your OpenAI-compatible provider in Voice & Brain settings.",
        });
        clientWs.close();
        return;
      }
      customLlmConfig = validatedCustom;
      history = [];
    }

    try {
      const callbacks = {
        onopen: () => {
          sendJson(clientWs, { type: "ready", mode: sessionMode, engine: sessionEngine });
        },
        onmessage: (message: LiveServerMessage) => {
          if (closing) return;
          const content = message.serverContent;

          if (sessionEngine === "openai-compat") {
            const assistantActive =
              activeTurnAbort !== null || Date.now() < assistantOutputUntilMs + 750;

            if (content?.interimInputTranscription?.text) {
              const interimText = content.interimInputTranscription.text.trim();
              if (assistantActive && isLikelyEchoTranscript(interimText, assistantSpokenText)) {
                return;
              }
              if (activeTurnAbort) interruptActiveTurn();
              const preview = `${pendingTranscript} ${interimText}`.trim();
              sendJson(clientWs, { type: "inputTranscript", text: preview });
            }
            if (content?.inputTranscription?.text) {
              const chunk = content.inputTranscription.text.trim();
              if (chunk) {
                if (assistantActive && isLikelyEchoTranscript(chunk, assistantSpokenText)) {
                  return;
                }
                if (activeTurnAbort) interruptActiveTurn();
                pendingTranscript = pendingTranscript ? `${pendingTranscript} ${chunk}` : chunk;
                sendJson(clientWs, { type: "inputTranscript", text: pendingTranscript });
                clearFlushTimer();
                flushTimer = setTimeout(() => {
                  void triggerOpenAiTurn();
                }, 760);
              }
            }
            return;
          }

          if (content?.inputTranscription?.text) {
            sendJson(clientWs, {
              type: "inputTranscript",
              text: content.inputTranscription.text,
            });
          }

          if (content?.outputTranscription?.text) {
            sendJson(clientWs, {
              type: "outputTranscript",
              text: content.outputTranscription.text,
            });
          }

          for (const part of content?.modelTurn?.parts ?? []) {
            if (part.inlineData?.data) {
              sendJson(clientWs, {
                type: "audio",
                data: part.inlineData.data,
              });
            }
          }

          if (content?.interrupted) {
            sendJson(clientWs, { type: "interrupted" });
          }

          if (content?.turnComplete) {
            sendJson(clientWs, { type: "turnComplete" });
          }

          if (
            sessionMode === "talk" &&
            message.toolCall?.functionCalls &&
            message.toolCall.functionCalls.length > 0 &&
            session
          ) {
            void handleToolCalls(session, message.toolCall.functionCalls);
          }
        },
        onerror: (event: ErrorEvent) => {
          sendJson(clientWs, {
            type: "error",
            message: humanizeLiveError(event?.message ?? "Live connection error."),
          });
        },
        onclose: () => {
          if (!closing) {
            sendJson(clientWs, { type: "closed" });
            closing = true;
            session = null;
          }
        },
      };

      const connected =
        cfg.mode === "translate"
          ? await liveAi.live.connect({
              model: "gemini-4-live-translate",
              config: {
                responseModalities: [Modality.AUDIO],
                inputAudioTranscription: {},
                outputAudioTranscription: {},
                translationConfig: {
                  targetLanguageCode: cfg.targetLanguageCode,
                  echoTargetLanguage: cfg.echoTargetLanguage,
                },
                ...(cfg.voiceName
                  ? {
                      speechConfig: {
                        voiceConfig: {
                          prebuiltVoiceConfig: { voiceName: cfg.voiceName },
                        },
                      },
                    }
                  : {}),
              },
              callbacks,
            })
          : sessionEngine === "openai-compat"
            ? await liveAi.live.connect({
                model: "gemini-3.5-transcribe-live",
                config: {
                  responseModalities: [Modality.TEXT],
                  inputAudioTranscription: {
                    languageCodes: [],
                  },
                },
                callbacks,
              })
            : await liveAi.live.connect({
                model: "gemini-4-live",
                config: {
                  responseModalities: [Modality.AUDIO],
                  realtimeInputConfig: {
                    automaticActivityDetection: {
                      startOfSpeechSensitivity: StartSensitivity.START_SENSITIVITY_LOW,
                      prefixPaddingMs: 140,
                      silenceDurationMs: 650,
                    },
                  },
                  inputAudioTranscription: {},
                  outputAudioTranscription: {},
                  speechConfig: {
                    voiceConfig: {
                      prebuiltVoiceConfig: {
                        voiceName: cfg.voiceName ?? DEFAULT_FRIEND_VOICE,
                      },
                    },
                  },
                  systemInstruction: FRIEND_SYSTEM_INSTRUCTION,
                  tools: [{ functionDeclarations: friendToolDeclarations }],
                },
                callbacks,
              });

      if (closing) {
        connected.close();
        return;
      }

      session = connected;
      sendJson(clientWs, { type: "connected", mode: sessionMode, engine: sessionEngine });

      while (pendingAudio.length > 0 && session && !closing) {
        const chunk = pendingAudio.shift();
        if (chunk) {
          session.sendRealtimeInput({
            audio: { data: chunk, mimeType: "audio/pcm;rate=16000" },
          });
        }
      }
    } catch (err) {
      sendJson(clientWs, {
        type: "error",
        message: humanizeLiveError(err),
      });
      clientWs.close();
    } finally {
      initializing = false;
    }
  };

  clientWs.on("message", (data) => {
    if (closing) return;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(data.toString()) as Record<string, unknown>;
    } catch {
      return;
    }

    if (parsed.type === "init") {
      void openLiveSession(parsed);
      return;
    }

    if (parsed.type === "audio" && typeof parsed.data === "string" && parsed.data.length > 0) {
      if (session) {
        session.sendRealtimeInput({
          audio: { data: parsed.data, mimeType: "audio/pcm;rate=16000" },
        });
      } else if (initializing && pendingAudio.length < 32) {
        pendingAudio.push(parsed.data);
      }
      return;
    }

    if (parsed.type === "interrupt") {
      interruptActiveTurn();
      return;
    }

    if (parsed.type === "flushTurn" && sessionEngine === "openai-compat" && pendingTranscript.trim()) {
      void triggerOpenAiTurn();
      return;
    }

    if (parsed.type === "stop") {
      cleanup();
      clientWs.close();
    }
  });

  clientWs.on("close", cleanup);
  clientWs.on("error", cleanup);
});

server.listen(port, hostname, () => {
  console.log(`> Ready on http://localhost:${port}`);
});
