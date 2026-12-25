/**
 * Pure utilities for OpenAI-compatible LLM integration (Groq openai/gpt-oss-120b default),
 * URL safety validation, tool schema formatting, voice preview lines, and streaming
 * sentence buffering for low-latency TTS synthesis.
 */

export const GROQ_PRESET = {
  id: "groq",
  label: "Groq · gpt-oss-120b",
  baseUrl: "https://api.groq.com/openai/v1",
  model: "openai/gpt-oss-120b",
} as const;

export const VOICE_PREVIEW_LINES: Record<string, string> = {
  Zephyr: "Hey! Good to hear your voice. What's been going on today?",
  Puck: "Yo, what's up! Tell me something fun or totally random.",
  Kore: "Hey there. Take your time — I'm right here whenever you wanna talk.",
  Charon: "Hey. Kick back for a minute and tell me how your day's going.",
  Fenrir: "Hey! Glad you dropped in. What's on your mind right now?",
  Aoede: "Hi! It's really nice to catch up. How are you feeling today?",
};

export interface CustomLlmConfig {
  baseUrl: string;
  model: string;
  apiKey?: string;
}

export interface OpenAiToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

export interface OpenAiMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: OpenAiToolCall[];
  tool_call_id?: string;
  name?: string;
}

/** OpenAI-compatible JSON Schema tool declarations matching our server-side friend tools. */
export const OPENAI_FRIEND_TOOLS = [
  {
    type: "function" as const,
    function: {
      name: "searchWeb",
      description:
        "Searches the live web for current events, recent news, sports results, releases, or facts during casual conversation.",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "A concise natural web search query.",
          },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "getNewsHeadlines",
      description:
        "Fetches top live breaking news headlines, optionally filtered by topic like 'tech', 'sports', 'AI', or 'world'.",
      parameters: {
        type: "object",
        properties: {
          topic: {
            type: "string",
            description: "Optional topic filter. Omit or pass empty string for top world news.",
          },
        },
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "getWeather",
      description: "Checks the current live weather conditions and temperature for a city.",
      parameters: {
        type: "object",
        properties: {
          city: {
            type: "string",
            description: "City name, e.g. 'Tokyo', 'London', 'San Francisco', or 'Lahore'.",
          },
        },
        required: ["city"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "getCurrentTime",
      description:
        "Gets the current local time and date for an IANA timezone (e.g. 'America/Los_Angeles', 'Europe/London', 'UTC').",
      parameters: {
        type: "object",
        properties: {
          timezone: {
            type: "string",
            description: "IANA timezone identifier. Defaults to 'UTC' if unknown.",
          },
        },
        required: ["timezone"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "calculate",
      description:
        "Safely evaluates math expressions (+ - * / % ^, parentheses, sqrt, abs, round, sin, cos, tan, log, pi, e).",
      parameters: {
        type: "object",
        properties: {
          expression: {
            type: "string",
            description: "Math expression to evaluate, e.g. '(145 * 1.18) / 4'.",
          },
        },
        required: ["expression"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "convertCurrency",
      description: "Converts an amount between currencies using live exchange rates.",
      parameters: {
        type: "object",
        properties: {
          amount: {
            type: "number",
            description: "Numeric amount to convert.",
          },
          from: {
            type: "string",
            description: "3-letter source currency code (e.g. 'USD').",
          },
          to: {
            type: "string",
            description: "3-letter target currency code (e.g. 'PKR', 'EUR').",
          },
        },
        required: ["amount", "from", "to"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "readWebPage",
      description:
        "Fetches and extracts readable text from a public HTTPS webpage URL so you can summarize or answer questions about it.",
      parameters: {
        type: "object",
        properties: {
          url: {
            type: "string",
            description: "Full public https:// URL to read.",
          },
        },
        required: ["url"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "manageNotes",
      description:
        "Manages the user's personal task and note list for this session (add, list, complete, remove, clear).",
      parameters: {
        type: "object",
        properties: {
          action: {
            type: "string",
            description: "One of: 'add', 'list', 'complete', 'remove', 'clear'.",
          },
          text: {
            type: "string",
            description: "Task or note text (when action is 'add').",
          },
          id: {
            type: "number",
            description: "Task ID number (when action is 'complete' or 'remove').",
          },
        },
        required: ["action"],
      },
    },
  },
];

function isPrivateOrBlockedHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!lower) return true;
  if (
    lower === "localhost" ||
    lower === "0.0.0.0" ||
    lower === "::1" ||
    lower === "metadata.google.internal" ||
    lower.endsWith(".localhost") ||
    lower.endsWith(".local") ||
    lower.endsWith(".internal")
  ) {
    return true;
  }

  // IPv6 private / link-local ranges
  if (lower.includes(":")) {
    if (
      lower.startsWith("fc") ||
      lower.startsWith("fd") ||
      lower.startsWith("fe80") ||
      lower.startsWith("::ffff:127.") ||
      lower.startsWith("::ffff:10.") ||
      lower.startsWith("::ffff:169.254.") ||
      lower.startsWith("::ffff:192.168.")
    ) {
      return true;
    }
    return false;
  }

  // IPv4 private / loopback / link-local ranges
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(lower);
  if (ipv4Match) {
    const a = Number(ipv4Match[1]);
    const b = Number(ipv4Match[2]);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }

  return false;
}

/**
 * Validate and normalize an OpenAI-compatible API base URL.
 * Enforces HTTPS and blocks loopback, private, and link-local hosts.
 */
export function validateOpenAiBaseUrl(raw: string): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) {
    return { ok: false, error: "Enter an OpenAI-compatible base URL." };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: "Base URL is not a valid web address." };
  }
  if (parsed.protocol !== "https:") {
    return { ok: false, error: "Base URL must use https://." };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: "Do not embed credentials inside the URL." };
  }
  if (isPrivateOrBlockedHost(parsed.hostname)) {
    return { ok: false, error: "Private or local network URLs are not allowed." };
  }
  // Strip any trailing /chat/completions if user pasted the full endpoint.
  const cleanPath = parsed.pathname.replace(/\/chat\/completions\/?$/i, "").replace(/\/+$/, "");
  return { ok: true, url: `${parsed.origin}${cleanPath}` };
}

/** Build the full chat completions endpoint URL from a validated base URL. */
export function buildChatCompletionsUrl(validatedBaseUrl: string): string {
  return `${validatedBaseUrl.replace(/\/+$/, "")}/chat/completions`;
}

/** Validate custom LLM settings sent over the WebSocket init payload. */
export function validateCustomLlmConfig(raw: unknown): CustomLlmConfig | null {
  if (!raw || typeof raw !== "object") return null;
  const input = raw as Record<string, unknown>;
  const rawBase = typeof input.baseUrl === "string" ? input.baseUrl : GROQ_PRESET.baseUrl;
  const checkedUrl = validateOpenAiBaseUrl(rawBase);
  if (!checkedUrl.ok) return null;

  const rawModel = typeof input.model === "string" ? input.model.trim() : "";
  const model = rawModel.slice(0, 120) || GROQ_PRESET.model;

  const apiKey =
    typeof input.apiKey === "string" && input.apiKey.trim().length > 0
      ? input.apiKey.trim().slice(0, 400)
      : undefined;

  return {
    baseUrl: checkedUrl.url,
    model,
    apiKey,
  };
}

/** Strip markdown formatting so TTS reads responses naturally aloud. */
export function cleanForSpeech(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/_([^_]+)_/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*[-*•]\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Incrementally splits streamed LLM text tokens into speakable sentences so TTS
 * starts playing the first phrase quickly without cutting mid-word.
 */
export class SentenceStreamBuffer {
  private buffer = "";
  private readonly minClauseLength: number;

  constructor(minClauseLength = 85) {
    this.minClauseLength = minClauseLength;
  }

  push(delta: string): string[] {
    if (!delta) return [];
    this.buffer += delta;
    const ready: string[] = [];

    while (true) {
      // Primary split on sentence-ending punctuation followed by whitespace or newline.
      const sentenceMatch = /([.!?]+|\n)\s+/.exec(this.buffer);
      if (sentenceMatch && sentenceMatch.index !== undefined) {
        const end = sentenceMatch.index + sentenceMatch[1].length;
        const piece = cleanForSpeech(this.buffer.slice(0, end));
        this.buffer = this.buffer.slice(sentenceMatch.index + sentenceMatch[0].length);
        if (piece) ready.push(piece);
        continue;
      }

      // Secondary split on long clauses so fast replies start speaking quickly.
      if (this.buffer.length >= this.minClauseLength) {
        const clauseMatch = /([,;—:])\s+/.exec(this.buffer.slice(24));
        if (clauseMatch && clauseMatch.index !== undefined) {
          const splitAt = 24 + clauseMatch.index + clauseMatch[1].length;
          const piece = cleanForSpeech(this.buffer.slice(0, splitAt));
          this.buffer = this.buffer.slice(splitAt).trimStart();
          if (piece) ready.push(piece);
          continue;
        }
      }

      break;
    }

    return ready;
  }

  flush(): string | null {
    const piece = cleanForSpeech(this.buffer);
    this.buffer = "";
    return piece || null;
  }
}

/** Trim conversation history safely while keeping the system prompt intact. */
export function trimConversationHistory(
  history: OpenAiMessage[],
  maxNonSystemMessages = 20,
): OpenAiMessage[] {
  const system = history.filter((m) => m.role === "system").slice(0, 1);
  const rest = history.filter((m) => m.role !== "system");
  if (rest.length <= maxNonSystemMessages) return [...system, ...rest];
  let sliceStart = rest.length - maxNonSystemMessages;
  // Never start mid-tool-response sequence.
  while (sliceStart < rest.length && rest[sliceStart].role === "tool") {
    sliceStart++;
  }
  return [...system, ...rest.slice(sliceStart)];
}

/** Get the spoken preview greeting line for a given voice name. */
export function getVoicePreviewLine(voiceName: string): string {
  return VOICE_PREVIEW_LINES[voiceName] ?? VOICE_PREVIEW_LINES.Zephyr;
}
