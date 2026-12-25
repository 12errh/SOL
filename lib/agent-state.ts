/**
 * Pure session state machine, catalogs, and protocol validation shared
 * between the browser client and the Live API WebSocket server.
 */

export type AgentMode = "talk" | "translate";

export type VoiceEngineKind = "gemini-live" | "openai-compat";

export type SessionPhase =
  | "idle"
  | "connecting"
  | "active"
  | "error";

export type ActiveToolKind =
  | "search"
  | "weather"
  | "time"
  | "news"
  | "math"
  | "currency"
  | "webpage"
  | "notes"
  | null;

export type VisualAgentState =
  | "idle"
  | "listening"
  | "thinking"
  | "voice"
  | "research"
  | "analyse"
  | "speaking"
  | "streaming"
  | "error"
  | "asleep";

export interface TranslationLanguage {
  code: string;
  label: string;
}

export interface PresetVoice {
  id: string;
  label: string;
  tone: string;
}

export const TRANSLATION_LANGUAGES: readonly TranslationLanguage[] = [
  { code: "es", label: "Spanish" },
  { code: "fr", label: "French" },
  { code: "de", label: "German" },
  { code: "ja", label: "Japanese" },
  { code: "ko", label: "Korean" },
  { code: "zh", label: "Chinese" },
  { code: "ar", label: "Arabic" },
  { code: "hi", label: "Hindi" },
  { code: "ur", label: "Urdu" },
  { code: "pt", label: "Portuguese" },
  { code: "it", label: "Italian" },
  { code: "ru", label: "Russian" },
  { code: "tr", label: "Turkish" },
  { code: "nl", label: "Dutch" },
  { code: "pl", label: "Polish" },
  { code: "sv", label: "Swedish" },
  { code: "vi", label: "Vietnamese" },
  { code: "th", label: "Thai" },
  { code: "id", label: "Indonesian" },
  { code: "en", label: "English" },
] as const;

export const PRESET_VOICES: readonly PresetVoice[] = [
  { id: "Zephyr", label: "Zephyr", tone: "Warm & airy" },
  { id: "Puck", label: "Puck", tone: "Playful & bright" },
  { id: "Kore", label: "Kore", tone: "Calm & grounded" },
  { id: "Charon", label: "Charon", tone: "Low & steady" },
  { id: "Fenrir", label: "Fenrir", tone: "Crisp & expressive" },
  { id: "Aoede", label: "Aoede", tone: "Soft & conversational" },
] as const;

export const DEFAULT_FRIEND_VOICE = "Zephyr";
export const DEFAULT_TARGET_LANGUAGE = "es";

const ALLOWED_LANGUAGE_CODES = new Set(TRANSLATION_LANGUAGES.map((l) => l.code));
const ALLOWED_VOICE_IDS = new Set(PRESET_VOICES.map((v) => v.id));

export interface ValidatedInitConfig {
  mode: AgentMode;
  engine: VoiceEngineKind;
  targetLanguageCode: string;
  voiceName: string | null;
  echoTargetLanguage: boolean;
}

/** Validate and normalize a client WebSocket session init message. */
export function validateInitConfig(raw: unknown): ValidatedInitConfig {
  const input = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const mode: AgentMode = input.mode === "translate" ? "translate" : "talk";
  const engine: VoiceEngineKind =
    mode === "talk" && input.engine === "openai-compat" ? "openai-compat" : "gemini-live";

  const rawLang = typeof input.targetLanguageCode === "string"
    ? input.targetLanguageCode.trim().toLowerCase()
    : DEFAULT_TARGET_LANGUAGE;
  const targetLanguageCode = ALLOWED_LANGUAGE_CODES.has(rawLang)
    ? rawLang
    : DEFAULT_TARGET_LANGUAGE;

  let voiceName: string | null = null;
  if (typeof input.voiceName === "string" && ALLOWED_VOICE_IDS.has(input.voiceName)) {
    voiceName = input.voiceName;
  } else if (mode === "talk") {
    voiceName = DEFAULT_FRIEND_VOICE;
  }

  const echoTargetLanguage = Boolean(input.echoTargetLanguage);

  return {
    mode,
    engine,
    targetLanguageCode,
    voiceName,
    echoTargetLanguage,
  };
}

export interface AgentVisualInputs {
  phase: SessionPhase;
  mode: AgentMode;
  muted: boolean;
  micLevel: number;
  isSpeaking: boolean;
  isThinking: boolean;
  activeTool: ActiveToolKind;
}

/**
 * Derive the ParticleAgent shader state from real conversation signals.
 * Priority: error -> tool visuals -> speaking/streaming -> thinking -> user voice -> listening/idle.
 */
export function resolveParticleState(input: AgentVisualInputs): VisualAgentState {
  if (input.phase === "error") return "error";
  if (input.phase === "idle") return "idle";
  if (input.phase === "connecting") return "listening";

  if (input.activeTool === "search" || input.activeTool === "news" || input.activeTool === "webpage") {
    return "research";
  }
  if (
    input.activeTool === "weather" ||
    input.activeTool === "time" ||
    input.activeTool === "math" ||
    input.activeTool === "currency" ||
    input.activeTool === "notes"
  ) {
    return "analyse";
  }

  if (input.isSpeaking) {
    return input.mode === "translate" ? "streaming" : "speaking";
  }

  if (input.isThinking) return "thinking";

  if (!input.muted && input.micLevel > 0.08) {
    return "voice";
  }

  if (input.muted) return "asleep";

  return "listening";
}

/** Quiet, human-readable 1-2 word state caption displayed softly below the bust. */
export function getStateCaption(
  state: VisualAgentState,
  mode: AgentMode,
  activeTool: ActiveToolKind,
  targetLanguageLabel?: string,
): string {
  switch (state) {
    case "error":
      return "Connection lost";
    case "research":
      if (activeTool === "news") return "Checking headlines";
      if (activeTool === "webpage") return "Reading page";
      return "Searching the web";
    case "analyse":
      if (activeTool === "weather") return "Checking weather";
      if (activeTool === "math") return "Doing the math";
      if (activeTool === "currency") return "Checking exchange rates";
      if (activeTool === "notes") return "Updating your list";
      return "Checking the time";
    case "streaming":
      return targetLanguageLabel ? `Translating to ${targetLanguageLabel}` : "Translating";
    case "speaking":
      return "Speaking";
    case "thinking":
      return "Thinking";
    case "voice":
      return mode === "translate" ? "Hearing you" : "Listening";
    case "asleep":
      return "Muted";
    case "listening":
      return mode === "translate"
        ? `Ready · ${targetLanguageLabel ?? "Spanish"}`
        : "Listening";
    case "idle":
    default:
      return "";
  }
}

/** Look up a display label for a supported language code. */
export function getLanguageLabel(code: string): string {
  return TRANSLATION_LANGUAGES.find((l) => l.code === code)?.label ?? code.toUpperCase();
}
