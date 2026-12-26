/**
 * Pure session state machine, voice catalog, and protocol validation shared
 * across Sol's browser client and Next.js API routes.
 */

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

export interface PresetVoice {
  id: string;
  label: string;
  tone: string;
}

export const PRESET_VOICES: readonly PresetVoice[] = [
  { id: "Zephyr", label: "Zephyr", tone: "Warm & airy" },
  { id: "Puck", label: "Puck", tone: "Playful & bright" },
  { id: "Kore", label: "Kore", tone: "Calm & grounded" },
  { id: "Charon", label: "Charon", tone: "Low & steady" },
  { id: "Fenrir", label: "Fenrir", tone: "Crisp & expressive" },
  { id: "Aoede", label: "Aoede", tone: "Soft & conversational" },
] as const;

export const DEFAULT_FRIEND_VOICE = "Zephyr";

const ALLOWED_VOICE_IDS = new Set(PRESET_VOICES.map((v) => v.id));

export interface ValidatedInitConfig {
  engine: VoiceEngineKind;
  voiceName: string;
}

/** Validate and normalize a client live voice session init payload. */
export function validateInitConfig(raw: unknown): ValidatedInitConfig {
  const input = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const engine: VoiceEngineKind =
    input.engine === "openai-compat" ? "openai-compat" : "gemini-live";

  const voiceName =
    typeof input.voiceName === "string" && ALLOWED_VOICE_IDS.has(input.voiceName)
      ? input.voiceName
      : DEFAULT_FRIEND_VOICE;

  return {
    engine,
    voiceName,
  };
}

export interface AgentVisualInputs {
  phase: SessionPhase;
  muted: boolean;
  micLevel: number;
  isSpeaking: boolean;
  isThinking: boolean;
  activeTool: ActiveToolKind;
}

/**
 * Derive the ParticleAgent shader state from real conversation signals.
 * Priority: error -> tool visuals -> speaking -> thinking -> idle/connecting -> user voice -> muted/listening.
 */
export function resolveParticleState(input: AgentVisualInputs): VisualAgentState {
  if (input.phase === "error") return "error";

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
    return "speaking";
  }

  if (input.isThinking) return "thinking";

  if (input.phase === "idle") return "idle";
  if (input.phase === "connecting") return "listening";

  if (!input.muted && input.micLevel > 0.08) {
    return "voice";
  }

  if (input.muted) return "asleep";

  return "listening";
}

/** Quiet, human-readable 1-2 word state caption displayed softly below the bust. */
export function getStateCaption(
  state: VisualAgentState,
  activeTool: ActiveToolKind,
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
    case "speaking":
    case "streaming":
      return "Speaking";
    case "thinking":
      return "Thinking";
    case "voice":
      return "Listening";
    case "asleep":
      return "Muted";
    case "listening":
      return "Listening";
    case "idle":
    default:
      return "";
  }
}
