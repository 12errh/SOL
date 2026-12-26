"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  GoogleGenAI,
  Modality,
  StartSensitivity,
  Type,
  type FunctionDeclaration,
  type LiveServerMessage,
} from "@google/genai";
import {
  LIVE_INPUT_SAMPLE_RATE,
  LIVE_OUTPUT_SAMPLE_RATE,
  computeAudioLevel,
  float32ToPcm16Base64,
  pcm16Base64ToFloat32,
  resampleLinear,
} from "@/lib/audio-utils";
import {
  DEFAULT_FRIEND_VOICE,
  resolveParticleState,
  type ActiveToolKind,
  type SessionPhase,
  type VisualAgentState,
  type VoiceEngineKind,
} from "@/lib/agent-state";
import { GROQ_PRESET, type OpenAiMessage } from "@/lib/openai-compat";
import {
  BargeInDetector,
  FADE_OUT_SEC,
  PreRollBuffer,
  computeNextStartTime,
  shouldAcceptServerInterrupt,
  shouldAcceptVoiceInterruption,
} from "@/lib/voice-barge";
import {
  NOTES_STORAGE_KEY,
  addLocalNote,
  clearCompletedNotes as clearDoneNotes,
  removeLocalNote,
  sanitizeNotes,
  toggleLocalNote,
} from "@/lib/notes-utils";
import {
  FRIEND_SYSTEM_INSTRUCTION,
  FRIEND_TOOL_DECLARATIONS,
  toolNameToKind,
  type CitationSource,
  type NoteItem,
} from "@/lib/live-tools";

const TURN_SILENCE_MS = 820;
const SERVER_TURN_SAFETY_MS = 12000;
const PREFS_KEY = "sol_voice_prefs_v1";

interface StoredPrefs {
  engine?: VoiceEngineKind;
  customBaseUrl?: string;
  customModel?: string;
  friendVoice?: string;
}

type LiveSession = Awaited<ReturnType<GoogleGenAI["live"]["connect"]>>;

function loadPrefs(): StoredPrefs {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    return raw ? (JSON.parse(raw) as StoredPrefs) : {};
  } catch {
    return {};
  }
}

function mapSchemaType(rawType: string): Type {
  if (rawType === "NUMBER") return Type.NUMBER;
  if (rawType === "OBJECT") return Type.OBJECT;
  return Type.STRING;
}

const GEMINI_TOOL_DECLARATIONS: FunctionDeclaration[] = FRIEND_TOOL_DECLARATIONS.map((decl) => {
  const properties: Record<string, { type: Type; description?: string }> = {};
  for (const [key, prop] of Object.entries(decl.parameters.properties)) {
    properties[key] = {
      type: mapSchemaType(prop.type),
      description: prop.description,
    };
  }
  return {
    name: decl.name,
    description: decl.description,
    parameters: {
      type: Type.OBJECT,
      properties,
      ...(decl.parameters.required ? { required: [...decl.parameters.required] } : {}),
    },
  };
});

function humanizeError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (/API_KEY_INVALID|PERMISSION_DENIED|403|401/i.test(raw)) {
    return "Please check your GEMINI_API_KEY configuration.";
  }
  if (/RESOURCE_EXHAUSTED|429/i.test(raw)) {
    return "Rate limit reached. Please wait a moment and try again.";
  }
  if (/NOT_FOUND|404/i.test(raw)) {
    return "Live voice model is currently unavailable for this key.";
  }
  return raw.slice(0, 180) || "Unable to connect to live voice.";
}

export interface UseLiveAgentResult {
  phase: SessionPhase;
  engine: VoiceEngineKind;
  customBaseUrl: string;
  customModel: string;
  customApiKey: string;
  visualState: VisualAgentState;
  muted: boolean;
  friendVoice: string;
  activeTool: ActiveToolKind;
  inputTranscript: string;
  outputTranscript: string;
  sources: CitationSource[];
  notes: NoteItem[];
  notesUpdatedKey: number;
  errorMessage: string | null;
  rippleKey: number;
  isSendingText: boolean;
  micLevelRef: React.RefObject<number>;
  mouthLevelRef: React.RefObject<number>;
  setEngine: (next: VoiceEngineKind) => void;
  setCustomBaseUrl: (url: string) => void;
  setCustomModel: (model: string) => void;
  setCustomApiKey: (key: string) => void;
  applyGroqPreset: () => void;
  setFriendVoice: (voice: string) => void;
  addNote: (text: string) => void;
  toggleNote: (id: number) => void;
  removeNote: (id: number) => void;
  clearCompletedNotes: () => void;
  toggleMute: () => void;
  sendTextPrompt: (text: string) => Promise<void>;
  start: () => Promise<void>;
  stop: () => void;
  clearError: () => void;
}

export function useLiveAgent(): UseLiveAgentResult {
  const [phase, setPhase] = useState<SessionPhase>("idle");
  const [engine, setEngineState] = useState<VoiceEngineKind>("gemini-live");
  const [customBaseUrl, setCustomBaseUrl] = useState<string>(GROQ_PRESET.baseUrl);
  const [customModel, setCustomModel] = useState<string>(GROQ_PRESET.model);
  // Custom provider API key stays strictly in memory for the current session.
  const [customApiKey, setCustomApiKey] = useState("");
  const [muted, setMuted] = useState(false);
  const [friendVoice, setFriendVoice] = useState(DEFAULT_FRIEND_VOICE);
  const [activeTool, setActiveTool] = useState<ActiveToolKind>(null);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isThinking, setIsThinking] = useState(false);
  const [isSendingText, setIsSendingText] = useState(false);
  const [micActive, setMicActive] = useState(false);
  const [inputTranscript, setInputTranscript] = useState("");
  const [outputTranscript, setOutputTranscript] = useState("");
  const [sources, setSources] = useState<CitationSource[]>([]);
  const [notes, setNotes] = useState<NoteItem[]>([]);
  const [notesUpdatedKey, setNotesUpdatedKey] = useState(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [rippleKey, setRippleKey] = useState(0);

  const notesRef = useRef<NoteItem[]>([]);
  const notesLoadedRef = useRef(false);
  const prefsLoadedRef = useRef(false);
  useEffect(() => {
    const id = window.setTimeout(() => {
      if (prefsLoadedRef.current) return;
      prefsLoadedRef.current = true;
      const saved = loadPrefs();
      if (saved.engine === "openai-compat" || saved.engine === "gemini-live") {
        setEngineState(saved.engine);
      }
      if (typeof saved.customBaseUrl === "string" && saved.customBaseUrl.trim()) {
        setCustomBaseUrl(saved.customBaseUrl);
      }
      if (typeof saved.customModel === "string" && saved.customModel.trim()) {
        setCustomModel(saved.customModel);
      }
      if (typeof saved.friendVoice === "string" && saved.friendVoice.trim()) {
        setFriendVoice(saved.friendVoice);
      }
      if (!notesLoadedRef.current) {
        notesLoadedRef.current = true;
        try {
          const rawNotes = window.localStorage.getItem(NOTES_STORAGE_KEY);
          if (rawNotes) {
            const parsed = sanitizeNotes(JSON.parse(rawNotes));
            notesRef.current = parsed;
            setNotes(parsed);
          }
        } catch {
          // Ignore corrupted storage entries.
        }
      }
    }, 0);
    return () => window.clearTimeout(id);
  }, []);

  useEffect(() => {
    if (!prefsLoadedRef.current) return;
    try {
      const payload: StoredPrefs = {
        engine,
        customBaseUrl,
        customModel,
        friendVoice,
      };
      window.localStorage.setItem(PREFS_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage errors.
    }
  }, [engine, customBaseUrl, customModel, friendVoice]);

  useEffect(() => {
    if (!notesLoadedRef.current) return;
    try {
      window.localStorage.setItem(NOTES_STORAGE_KEY, JSON.stringify(notes));
    } catch {
      // Ignore storage errors.
    }
  }, [notes]);

  const liveSessionRef = useRef<LiveSession | null>(null);
  const inputCtxRef = useRef<AudioContext | null>(null);
  const outputCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  // Per-generation GainNode so fading out an interrupted reply never slams a new reply.
  const turnGainRef = useRef<GainNode | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const sourceNodeRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const silentSinkRef = useRef<GainNode | null>(null);
  const activeBuffersRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const nextStartTimeRef = useRef(0);
  const mutedRef = useRef(false);
  const engineRef = useRef<VoiceEngineKind>(engine);
  const customBaseUrlRef = useRef(customBaseUrl);
  const customModelRef = useRef(customModel);
  const customApiKeyRef = useRef(customApiKey);
  const friendVoiceRef = useRef(friendVoice);

  const micLevelRef = useRef(0);
  const mouthLevelRef = useRef(-1);
  const meterRafRef = useRef(0);
  const micQuietTimerRef = useRef<number | null>(null);
  const speakingTimerRef = useRef<number | null>(null);
  const serverTurnActiveRef = useRef(false);
  const serverTurnSafetyTimerRef = useRef<number | null>(null);
  const isSpeakingRef = useRef(false);
  const micActiveRef = useRef(false);
  const lastSpokeAtRef = useRef<number | null>(null);
  const flushSentRef = useRef(false);
  const intentionallyStoppedRef = useRef(false);
  const playbackEpochRef = useRef(0);
  const bargeDetectorRef = useRef<BargeInDetector>(new BargeInDetector());
  const preRollRef = useRef<PreRollBuffer>(new PreRollBuffer(3));
  const silentBase64CacheRef = useRef<Map<number, string>>(new Map());

  // OpenAI-compatible turn state + idle Gemini Interactions API chat state.
  const historyRef = useRef<OpenAiMessage[]>([]);
  const previousInteractionIdRef = useRef<string | undefined>(undefined);
  const chatAbortRef = useRef<AbortController | null>(null);
  const pendingTranscriptRef = useRef("");
  const flushTimerRef = useRef<number | null>(null);
  const llmAbortRef = useRef<AbortController | null>(null);
  const assistantSpokenTextRef = useRef("");
  const assistantOutputUntilMsRef = useRef(0);
  const triggerOpenAiTurnRef = useRef<(() => Promise<void>) | null>(null);

  const commitNotes = useCallback((next: NoteItem[], fromVoice = false) => {
    const clean = sanitizeNotes(next);
    notesRef.current = clean;
    setNotes(clean);
    if (fromVoice) {
      setNotesUpdatedKey((k) => k + 1);
    }
  }, []);

  const clearServerTurnActive = useCallback(() => {
    serverTurnActiveRef.current = false;
    if (serverTurnSafetyTimerRef.current !== null) {
      window.clearTimeout(serverTurnSafetyTimerRef.current);
      serverTurnSafetyTimerRef.current = null;
    }
  }, []);

  const markServerTurnActive = useCallback(() => {
    serverTurnActiveRef.current = true;
    if (serverTurnSafetyTimerRef.current !== null) {
      window.clearTimeout(serverTurnSafetyTimerRef.current);
    }
    serverTurnSafetyTimerRef.current = window.setTimeout(() => {
      serverTurnActiveRef.current = false;
      serverTurnSafetyTimerRef.current = null;
    }, SERVER_TURN_SAFETY_MS);
  }, []);

  useEffect(() => {
    engineRef.current = engine;
  }, [engine]);
  useEffect(() => {
    customBaseUrlRef.current = customBaseUrl;
  }, [customBaseUrl]);
  useEffect(() => {
    customModelRef.current = customModel;
  }, [customModel]);
  useEffect(() => {
    customApiKeyRef.current = customApiKey;
  }, [customApiKey]);
  useEffect(() => {
    friendVoiceRef.current = friendVoice;
  }, [friendVoice]);

  const getSilentFrameBase64 = useCallback((sampleCount: number): string => {
    const cache = silentBase64CacheRef.current;
    let cached = cache.get(sampleCount);
    if (!cached) {
      cached = float32ToPcm16Base64(new Float32Array(sampleCount));
      cache.set(sampleCount, cached);
    }
    return cached;
  }, []);

  const clearFlushTimer = useCallback(() => {
    if (flushTimerRef.current !== null) {
      window.clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
  }, []);

  const ensureTurnGain = useCallback((): GainNode | null => {
    const outCtx = outputCtxRef.current;
    const analyser = analyserRef.current;
    if (!outCtx || !analyser) return null;
    if (turnGainRef.current) return turnGainRef.current;
    const gain = outCtx.createGain();
    gain.gain.value = 1.0;
    gain.connect(analyser);
    turnGainRef.current = gain;
    return gain;
  }, []);

  const stopPlayback = useCallback((smoothFade = true) => {
    const outCtx = outputCtxRef.current;
    const detachedGain = turnGainRef.current;
    const buffers = Array.from(activeBuffersRef.current);

    turnGainRef.current = null;
    activeBuffersRef.current.clear();
    playbackEpochRef.current += 1;

    nextStartTimeRef.current = 0;
    isSpeakingRef.current = false;
    assistantOutputUntilMsRef.current = 0;
    assistantSpokenTextRef.current = "";
    clearServerTurnActive();
    mouthLevelRef.current = -1;
    bargeDetectorRef.current.reset();
    preRollRef.current.clear();
    setIsSpeaking(false);

    if (speakingTimerRef.current !== null) {
      window.clearTimeout(speakingTimerRef.current);
      speakingTimerRef.current = null;
    }

    if (buffers.length === 0) {
      if (detachedGain) {
        try {
          detachedGain.disconnect();
        } catch {
          // Ignore disconnect errors.
        }
      }
      return;
    }

    if (smoothFade && outCtx && detachedGain && outCtx.state === "running") {
      const now = outCtx.currentTime;
      try {
        detachedGain.gain.cancelScheduledValues(now);
        detachedGain.gain.setValueAtTime(Math.max(0.0001, detachedGain.gain.value), now);
        detachedGain.gain.linearRampToValueAtTime(0.0001, now + FADE_OUT_SEC);
      } catch {
        // Ignore gain automation issues.
      }
      window.setTimeout(() => {
        for (const node of buffers) {
          try {
            node.stop();
            node.disconnect();
          } catch {
            // Node may have already ended.
          }
        }
        try {
          detachedGain.disconnect();
        } catch {
          // Ignore disconnect errors.
        }
      }, Math.ceil(FADE_OUT_SEC * 1000) + 14);
    } else {
      for (const node of buffers) {
        try {
          node.stop();
          node.disconnect();
        } catch {
          // Node may have already ended.
        }
      }
      if (detachedGain) {
        try {
          detachedGain.disconnect();
        } catch {
          // Ignore disconnect errors.
        }
      }
    }
  }, [clearServerTurnActive]);

  const interruptLlmTurn = useCallback(() => {
    assistantSpokenTextRef.current = "";
    assistantOutputUntilMsRef.current = 0;
    if (chatAbortRef.current) {
      chatAbortRef.current.abort();
      chatAbortRef.current = null;
    }
    if (llmAbortRef.current) {
      llmAbortRef.current.abort();
      llmAbortRef.current = null;
      stopPlayback(true);
    }
    setIsSendingText(false);
  }, [stopPlayback]);

  const teardown = useCallback(
    (nextPhase: SessionPhase = "idle") => {
      clearFlushTimer();
      clearServerTurnActive();
      interruptLlmTurn();
      stopPlayback(false);

      if (meterRafRef.current) {
        cancelAnimationFrame(meterRafRef.current);
        meterRafRef.current = 0;
      }
      if (micQuietTimerRef.current !== null) {
        window.clearTimeout(micQuietTimerRef.current);
        micQuietTimerRef.current = null;
      }

      if (processorRef.current) {
        processorRef.current.onaudioprocess = null;
        try {
          processorRef.current.disconnect();
        } catch {
          // Ignore disconnect errors.
        }
        processorRef.current = null;
      }
      if (silentSinkRef.current) {
        try {
          silentSinkRef.current.disconnect();
        } catch {
          // Ignore disconnect errors.
        }
        silentSinkRef.current = null;
      }
      if (sourceNodeRef.current) {
        try {
          sourceNodeRef.current.disconnect();
        } catch {
          // Ignore disconnect errors.
        }
        sourceNodeRef.current = null;
      }
      if (streamRef.current) {
        for (const track of streamRef.current.getTracks()) track.stop();
        streamRef.current = null;
      }
      if (inputCtxRef.current) {
        void inputCtxRef.current.close().catch(() => {});
        inputCtxRef.current = null;
      }
      if (outputCtxRef.current) {
        void outputCtxRef.current.close().catch(() => {});
        outputCtxRef.current = null;
      }
      analyserRef.current = null;
      turnGainRef.current = null;
      bargeDetectorRef.current.reset();
      preRollRef.current.clear();

      if (liveSessionRef.current) {
        const s = liveSessionRef.current;
        liveSessionRef.current = null;
        try {
          s.close();
        } catch {
          // Ignore close errors.
        }
      }

      micLevelRef.current = 0;
      micActiveRef.current = false;
      lastSpokeAtRef.current = null;
      pendingTranscriptRef.current = "";
      assistantSpokenTextRef.current = "";
      assistantOutputUntilMsRef.current = 0;
      flushSentRef.current = false;
      setMicActive(false);
      setIsThinking(false);
      setActiveTool(null);
      setPhase(nextPhase);
    },
    [clearFlushTimer, clearServerTurnActive, interruptLlmTurn, stopPlayback],
  );

  const scheduleAudioChunk = useCallback(
    (base64Pcm: string) => {
      const outCtx = outputCtxRef.current;
      if (!outCtx) return;

      if (outCtx.state === "suspended") {
        void outCtx.resume().catch(() => {});
      }

      const samples = pcm16Base64ToFloat32(base64Pcm);
      if (samples.length === 0) return;

      const gainNode = ensureTurnGain();
      if (!gainNode) return;

      const buffer = outCtx.createBuffer(1, samples.length, LIVE_OUTPUT_SAMPLE_RATE);
      buffer.getChannelData(0).set(samples);

      const src = outCtx.createBufferSource();
      src.buffer = buffer;
      src.connect(gainNode);

      const now = outCtx.currentTime;
      const { startAt, nextStart } = computeNextStartTime(
        now,
        nextStartTimeRef.current,
        buffer.duration,
      );
      nextStartTimeRef.current = nextStart;

      const myEpoch = playbackEpochRef.current;
      activeBuffersRef.current.add(src);
      if (speakingTimerRef.current !== null) {
        window.clearTimeout(speakingTimerRef.current);
        speakingTimerRef.current = null;
      }
      if (!isSpeakingRef.current) {
        isSpeakingRef.current = true;
        setIsSpeaking(true);
        setIsThinking(false);
      }

      src.onended = () => {
        src.disconnect();
        if (playbackEpochRef.current !== myEpoch) return;
        activeBuffersRef.current.delete(src);
        if (activeBuffersRef.current.size === 0) {
          if (speakingTimerRef.current !== null) window.clearTimeout(speakingTimerRef.current);
          const stillStreaming =
            serverTurnActiveRef.current || llmAbortRef.current !== null;
          const tailDelayMs = stillStreaming ? 850 : 420;
          speakingTimerRef.current = window.setTimeout(() => {
            if (activeBuffersRef.current.size === 0 && playbackEpochRef.current === myEpoch) {
              isSpeakingRef.current = false;
              mouthLevelRef.current = -1;
              // Never wipe echo protection mid-turn while more chunks are still streaming.
              if (!serverTurnActiveRef.current && llmAbortRef.current === null) {
                bargeDetectorRef.current.resetTurnOnly();
              }
              setIsSpeaking(false);
            }
          }, tailDelayMs);
        }
      };

      src.start(startAt);
    },
    [ensureTurnGain],
  );

  const startOutputMeter = useCallback(() => {
    const analyser = analyserRef.current;
    if (!analyser) return;
    const data = new Float32Array(analyser.fftSize);
    const loop = () => {
      if (analyserRef.current && isSpeakingRef.current) {
        analyserRef.current.getFloatTimeDomainData(data);
        mouthLevelRef.current = computeAudioLevel(data, 5.2, 0.008);
      } else {
        mouthLevelRef.current = -1;
      }
      meterRafRef.current = requestAnimationFrame(loop);
    };
    meterRafRef.current = requestAnimationFrame(loop);
  }, []);

  const triggerOpenAiTurn = useCallback(async () => {
    clearFlushTimer();
    const utterance = pendingTranscriptRef.current.trim();
    pendingTranscriptRef.current = "";
    if (!utterance || intentionallyStoppedRef.current) return;

    interruptLlmTurn();

    const controller = new AbortController();
    llmAbortRef.current = controller;
    assistantSpokenTextRef.current = "";
    assistantOutputUntilMsRef.current = Date.now() + 800;
    setIsThinking(true);

    try {
      const res = await fetch("/api/llm-turn", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userText: utterance,
          history: historyRef.current,
          notes: notesRef.current,
          voiceName: friendVoiceRef.current,
          customLlm: {
            baseUrl: customBaseUrlRef.current,
            model: customModelRef.current,
            apiKey: customApiKeyRef.current || undefined,
          },
        }),
        signal: controller.signal,
      });

      if (!res.ok) {
        let msg = `LLM request failed (${res.status})`;
        try {
          const errJson = (await res.json()) as { error?: string };
          if (errJson.error) msg = errJson.error;
        } catch {
          // Ignore parse errors.
        }
        throw new Error(msg);
      }

      if (!res.body) {
        throw new Error("Streaming response body was empty.");
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let remainder = "";

      while (true) {
        if (controller.signal.aborted) {
          await reader.cancel().catch(() => {});
          break;
        }
        const { value, done } = await reader.read();
        if (done) break;

        remainder += decoder.decode(value, { stream: true });
        const lines = remainder.split("\n");
        remainder = lines.pop() ?? "";

        for (const rawLine of lines) {
          const trimmed = rawLine.trim();
          if (!trimmed) continue;
          let evt: Record<string, unknown>;
          try {
            evt = JSON.parse(trimmed) as Record<string, unknown>;
          } catch {
            continue;
          }

          if (evt.type === "outputTranscript" && typeof evt.text === "string") {
            assistantSpokenTextRef.current = evt.text;
            setOutputTranscript(evt.text);
          } else if (evt.type === "audio" && typeof evt.data === "string") {
            const approxBytes = Math.floor((evt.data.length * 3) / 4);
            const chunkMs = (approxBytes / 2 / 24000) * 1000;
            assistantOutputUntilMsRef.current =
              Math.max(Date.now(), assistantOutputUntilMsRef.current) + chunkMs;
            scheduleAudioChunk(evt.data);
          } else if (evt.type === "tool") {
            const kind = evt.tool;
            if (evt.status === "running" && typeof kind === "string") {
              setActiveTool(kind as ActiveToolKind);
              setIsThinking(false);
            } else if (evt.status === "done") {
              setActiveTool(null);
              setRippleKey((k) => k + 1);
            }
          } else if (evt.type === "sources" && Array.isArray(evt.sources)) {
            setSources(evt.sources as CitationSource[]);
          } else if (evt.type === "done") {
            if (Array.isArray(evt.history)) {
              historyRef.current = evt.history as OpenAiMessage[];
            }
            if (Array.isArray(evt.notes)) {
              const incoming = evt.notes as NoteItem[];
              const changed =
                JSON.stringify(incoming) !== JSON.stringify(notesRef.current);
              commitNotes(incoming, changed);
            }
            setIsThinking(false);
          } else if (evt.type === "error" && typeof evt.message === "string") {
            throw new Error(evt.message);
          }
        }
      }
    } catch (err) {
      if (!controller.signal.aborted && !intentionallyStoppedRef.current) {
        setErrorMessage(err instanceof Error ? err.message : "Custom LLM reply failed.");
        setIsThinking(false);
      }
    } finally {
      if (llmAbortRef.current === controller) {
        llmAbortRef.current = null;
      }
      setIsThinking(false);
    }
  }, [clearFlushTimer, commitNotes, interruptLlmTurn, scheduleAudioChunk]);

  useEffect(() => {
    triggerOpenAiTurnRef.current = triggerOpenAiTurn;
  }, [triggerOpenAiTurn]);

  const handleGeminiToolCalls = useCallback(
    async (
      activeSession: LiveSession,
      calls: Array<{ id?: string; name?: string; args?: Record<string, unknown> }>,
    ) => {
      const responses: Array<{ id?: string; name?: string; response: Record<string, unknown> }> = [];
      for (const call of calls) {
        const name = call.name ?? "";
        const kind = toolNameToKind(name);
        setActiveTool(kind);
        setIsThinking(false);

        try {
          const res = await fetch("/api/tool", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              name,
              args: call.args ?? {},
              notes: notesRef.current,
            }),
          });
          const data = (await res.json()) as {
            result?: Record<string, unknown>;
            sources?: CitationSource[];
            notes?: NoteItem[];
            error?: string;
          };
          if (Array.isArray(data.sources) && data.sources.length > 0) {
            setSources(data.sources);
          }
          if (Array.isArray(data.notes)) {
            commitNotes(data.notes as NoteItem[], name === "manageNotes");
          }
          responses.push({
            id: call.id,
            name,
            response: data.result ?? { error: data.error ?? "Tool call failed." },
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

      setActiveTool(null);
      setRippleKey((k) => k + 1);

      if (!intentionallyStoppedRef.current && liveSessionRef.current === activeSession) {
        activeSession.sendToolResponse({ functionResponses: responses });
      }
    },
    [commitNotes],
  );

  const start = useCallback(async () => {
    if (phase === "connecting" || phase === "active") return;
    intentionallyStoppedRef.current = false;
    setErrorMessage(null);
    setInputTranscript("");
    setOutputTranscript("");
    setSources([]);
    setActiveTool(null);
    setIsThinking(false);
    historyRef.current = [];
    setPhase("connecting");

    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error("Microphone access is not available in this browser.");
      }

      const activeEngine: VoiceEngineKind = engine;

      // Mint a single-use ephemeral token via a standard serverless HTTP route (Vercel-native).
      const tokenRes = await fetch("/api/live-token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          engine: activeEngine,
          voiceName: friendVoice,
        }),
      });
      const tokenData = (await tokenRes.json()) as {
        token?: string;
        error?: string;
      };
      if (!tokenRes.ok || !tokenData.token) {
        throw new Error(tokenData.error || "Unable to start live voice session.");
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
      });
      streamRef.current = stream;

      const inputCtx = new AudioContext({ sampleRate: LIVE_INPUT_SAMPLE_RATE });
      const outputCtx = new AudioContext({ sampleRate: LIVE_OUTPUT_SAMPLE_RATE });
      const analyser = outputCtx.createAnalyser();
      analyser.fftSize = 512;
      analyser.connect(outputCtx.destination);

      inputCtxRef.current = inputCtx;
      outputCtxRef.current = outputCtx;
      analyserRef.current = analyser;
      turnGainRef.current = null;
      nextStartTimeRef.current = 0;
      bargeDetectorRef.current.reset();
      preRollRef.current.clear();

      if (inputCtx.state === "suspended") await inputCtx.resume();
      if (outputCtx.state === "suspended") await outputCtx.resume();
      startOutputMeter();

      const browserAi = new GoogleGenAI({
        apiKey: tokenData.token,
        apiVersion: "v1beta",
      });

      const callbacks = {
        onopen: () => {
          setPhase("active");
          setRippleKey((k) => k + 1);
        },
        onmessage: (message: LiveServerMessage) => {
          if (intentionallyStoppedRef.current) return;
          const content = message.serverContent;

          if (activeEngine === "openai-compat") {
            const nowMs = performance.now();
            const assistantBusy =
              llmAbortRef.current !== null ||
              isSpeakingRef.current ||
              Date.now() < assistantOutputUntilMsRef.current + 900;

            if (content?.interimInputTranscription?.text) {
              const interimText = content.interimInputTranscription.text.trim();
              const allowInterrupt = shouldAcceptVoiceInterruption({
                assistantBusy,
                gateOpen: bargeDetectorRef.current.isGateOpen(),
                lastGateOpenAtMs: bargeDetectorRef.current.getLastGateOpenAtMs(),
                nowMs,
                heardText: interimText,
                assistantSpokenText: assistantSpokenTextRef.current,
              });
              if (!allowInterrupt) return;
              if (llmAbortRef.current) interruptLlmTurn();
              const preview = `${pendingTranscriptRef.current} ${interimText}`.trim();
              setInputTranscript(preview);
              setOutputTranscript("");
              setSources([]);
            }

            if (content?.inputTranscription?.text) {
              const chunk = content.inputTranscription.text.trim();
              if (chunk) {
                const allowInterrupt = shouldAcceptVoiceInterruption({
                  assistantBusy,
                  gateOpen: bargeDetectorRef.current.isGateOpen(),
                  lastGateOpenAtMs: bargeDetectorRef.current.getLastGateOpenAtMs(),
                  nowMs,
                  heardText: chunk,
                  assistantSpokenText: assistantSpokenTextRef.current,
                });
                if (!allowInterrupt) return;
                if (llmAbortRef.current) interruptLlmTurn();
                pendingTranscriptRef.current = pendingTranscriptRef.current
                  ? `${pendingTranscriptRef.current} ${chunk}`
                  : chunk;
                setInputTranscript(pendingTranscriptRef.current);
                setOutputTranscript("");
                setSources([]);
                clearFlushTimer();
                flushTimerRef.current = window.setTimeout(() => {
                  void triggerOpenAiTurnRef.current?.();
                }, TURN_SILENCE_MS);
              }
            }
            return;
          }

          if (content?.inputTranscription?.text) {
            const heard = content.inputTranscription.text.trim();
            if (heard) {
              const assistantBusy =
                isSpeakingRef.current ||
                serverTurnActiveRef.current ||
                Date.now() < assistantOutputUntilMsRef.current + 900;
              const allow = shouldAcceptVoiceInterruption({
                assistantBusy,
                gateOpen: bargeDetectorRef.current.isGateOpen(),
                lastGateOpenAtMs: bargeDetectorRef.current.getLastGateOpenAtMs(),
                nowMs: performance.now(),
                heardText: heard,
                assistantSpokenText: assistantSpokenTextRef.current,
              });
              if (!allow) return;
              setInputTranscript(heard);
              setOutputTranscript("");
              setSources([]);
              if (!isSpeakingRef.current) {
                setIsThinking(true);
              }
            }
          }

          if (content?.outputTranscription?.text) {
            const incoming = content.outputTranscription.text;
            markServerTurnActive();
            setOutputTranscript((prev) => {
              const next =
                !prev || incoming.startsWith(prev)
                  ? incoming.trim()
                  : prev.endsWith(incoming)
                    ? prev
                    : `${prev} ${incoming}`.replace(/\s+/g, " ").trim();
              assistantSpokenTextRef.current = next;
              return next;
            });
          }

          for (const part of content?.modelTurn?.parts ?? []) {
            if (part.inlineData?.data) {
              markServerTurnActive();
              const approxBytes = Math.floor((part.inlineData.data.length * 3) / 4);
              const chunkMs = (approxBytes / 2 / LIVE_OUTPUT_SAMPLE_RATE) * 1000;
              assistantOutputUntilMsRef.current =
                Math.max(Date.now(), assistantOutputUntilMsRef.current) + chunkMs;
              scheduleAudioChunk(part.inlineData.data);
            }
          }

          if (content?.interrupted) {
            const accept = shouldAcceptServerInterrupt(
              bargeDetectorRef.current.isGateOpen(),
              bargeDetectorRef.current.getLastGateOpenAtMs(),
              performance.now(),
            );
            if (!accept) return;
            clearServerTurnActive();
            stopPlayback(true);
          }

          if (content?.turnComplete) {
            clearServerTurnActive();
            setIsThinking(false);
          }

          if (
            message.toolCall?.functionCalls &&
            message.toolCall.functionCalls.length > 0 &&
            liveSessionRef.current
          ) {
            markServerTurnActive();
            void handleGeminiToolCalls(liveSessionRef.current, message.toolCall.functionCalls);
          }
        },
        onerror: (event: ErrorEvent) => {
          if (!intentionallyStoppedRef.current) {
            setErrorMessage(humanizeError(event?.message ?? "Live connection error."));
            teardown("error");
          }
        },
        onclose: () => {
          if (!intentionallyStoppedRef.current) {
            teardown("idle");
          }
        },
      };

      const connected =
        activeEngine === "openai-compat"
          ? await browserAi.live.connect({
              model: "gemini-3.5-transcribe-live",
              config: {
                responseModalities: [Modality.TEXT],
                inputAudioTranscription: {
                  languageCodes: [],
                },
              },
              callbacks,
            })
          : await browserAi.live.connect({
              model: "gemini-4-live",
              config: {
                responseModalities: [Modality.AUDIO],
                realtimeInputConfig: {
                  automaticActivityDetection: {
                    startOfSpeechSensitivity: StartSensitivity.START_SENSITIVITY_LOW,
                    prefixPaddingMs: 160,
                    silenceDurationMs: 850,
                  },
                },
                inputAudioTranscription: {},
                outputAudioTranscription: {},
                speechConfig: {
                  voiceConfig: {
                    prebuiltVoiceConfig: {
                      voiceName: friendVoice ?? DEFAULT_FRIEND_VOICE,
                    },
                  },
                },
                systemInstruction: FRIEND_SYSTEM_INSTRUCTION,
                tools: [{ functionDeclarations: GEMINI_TOOL_DECLARATIONS }],
              },
              callbacks,
            });

      if (intentionallyStoppedRef.current) {
        connected.close();
        return;
      }

      liveSessionRef.current = connected;
      setPhase("active");
      setRippleKey((k) => k + 1);

      const sourceNode = inputCtx.createMediaStreamSource(stream);
      const processor = inputCtx.createScriptProcessor(2048, 1, 1);
      // Silent sink guarantees zero mic loopback through output speakers on every browser.
      const silentSink = inputCtx.createGain();
      silentSink.gain.value = 0;

      sourceNodeRef.current = sourceNode;
      processorRef.current = processor;
      silentSinkRef.current = silentSink;

      processor.onaudioprocess = (audioEvent) => {
        const raw = audioEvent.inputBuffer.getChannelData(0);
        if (mutedRef.current) {
          micLevelRef.current = 0;
          preRollRef.current.clear();
          return;
        }

        const pcmSamples =
          inputCtx.sampleRate === LIVE_INPUT_SAMPLE_RATE
            ? raw
            : resampleLinear(raw, inputCtx.sampleRate, LIVE_INPUT_SAMPLE_RATE);

        const level = computeAudioLevel(pcmSamples);
        const nowMs = performance.now();
        const frameBase64 = float32ToPcm16Base64(pcmSamples);
        const activeLive = liveSessionRef.current;

        const assistantBusy =
          isSpeakingRef.current ||
          serverTurnActiveRef.current ||
          llmAbortRef.current !== null ||
          Date.now() < assistantOutputUntilMsRef.current + 350;

        // Guard outbound mic audio with a peak-hold echo envelope gate
        // so laptop/phone/Bluetooth speaker bleed never leaks through or cuts Sol off
        // during long multi-sentence answers or brief network chunk gaps.
        const outCtx = outputCtxRef.current;
        const hwLatencySec =
          (outCtx?.outputLatency ?? 0.14) + (outCtx?.baseLatency ?? 0.025);
        const decision = bargeDetectorRef.current.update({
          nowMs,
          micLevel: level,
          outputLevel: mouthLevelRef.current > 0 ? mouthLevelRef.current : 0,
          assistantSpeaking: assistantBusy,
          extraOutputLatencyMs: Math.round(hwLatencySec * 1000),
        });
        const forwardRealAudio = decision.shouldForward;

        if (!forwardRealAudio) {
          if (decision.shouldBufferPreRoll) {
            preRollRef.current.push(frameBase64);
          } else {
            preRollRef.current.clear();
          }
        } else if (decision.justTriggered) {
          if (engineRef.current === "openai-compat") {
            interruptLlmTurn();
          }
          const preFrames = preRollRef.current.drain();
          if (activeLive) {
            for (const pf of preFrames) {
              activeLive.sendRealtimeInput({
                audio: { data: pf, mimeType: "audio/pcm;rate=16000" },
              });
            }
          }
        }

        micLevelRef.current = forwardRealAudio ? level : 0;

        if (forwardRealAudio && level > 0.08) {
          lastSpokeAtRef.current = nowMs;
          flushSentRef.current = false;
          if (!micActiveRef.current) {
            micActiveRef.current = true;
            setMicActive(true);
          }
          if (micQuietTimerRef.current !== null) window.clearTimeout(micQuietTimerRef.current);
          micQuietTimerRef.current = window.setTimeout(() => {
            micActiveRef.current = false;
            setMicActive(false);
          }, 280);
        }

        // Natural turn endpointing after a brief pause in speech (OpenAI-compatible mode).
        if (
          engineRef.current === "openai-compat" &&
          !assistantBusy &&
          lastSpokeAtRef.current !== null &&
          !flushSentRef.current &&
          pendingTranscriptRef.current.trim().length > 0 &&
          nowMs - lastSpokeAtRef.current >= TURN_SILENCE_MS
        ) {
          flushSentRef.current = true;
          void triggerOpenAiTurnRef.current?.();
        }

        if (activeLive) {
          activeLive.sendRealtimeInput({
            audio: {
              data: forwardRealAudio ? frameBase64 : getSilentFrameBase64(pcmSamples.length),
              mimeType: "audio/pcm;rate=16000",
            },
          });
        }
      };

      sourceNode.connect(processor);
      processor.connect(silentSink);
      silentSink.connect(inputCtx.destination);
    } catch (err) {
      const msg =
        err instanceof DOMException && err.name === "NotAllowedError"
          ? "Microphone permission was denied. Allow mic access to talk."
          : humanizeError(err);
      setErrorMessage(msg);
      teardown("error");
    }
  }, [
    phase,
    engine,
    friendVoice,
    startOutputMeter,
    scheduleAudioChunk,
    stopPlayback,
    clearFlushTimer,
    clearServerTurnActive,
    markServerTurnActive,
    interruptLlmTurn,
    handleGeminiToolCalls,
    getSilentFrameBase64,
    teardown,
  ]);

  const stop = useCallback(() => {
    intentionallyStoppedRef.current = true;
    setErrorMessage(null);
    teardown("idle");
  }, [teardown]);

  const toggleMute = useCallback(() => {
    setMuted((prev) => {
      const next = !prev;
      mutedRef.current = next;
      if (next) {
        micLevelRef.current = 0;
        micActiveRef.current = false;
        bargeDetectorRef.current.reset();
        preRollRef.current.clear();
        setMicActive(false);
      }
      return next;
    });
  }, []);

  const addNote = useCallback(
    (text: string) => {
      commitNotes(addLocalNote(notesRef.current, text), false);
    },
    [commitNotes],
  );

  const toggleNote = useCallback(
    (id: number) => {
      commitNotes(toggleLocalNote(notesRef.current, id), false);
    },
    [commitNotes],
  );

  const removeNote = useCallback(
    (id: number) => {
      commitNotes(removeLocalNote(notesRef.current, id), false);
    },
    [commitNotes],
  );

  const clearCompletedNotes = useCallback(() => {
    commitNotes(clearDoneNotes(notesRef.current), false);
  }, [commitNotes]);

  const sendTextPrompt = useCallback(
    async (rawText: string) => {
      const prompt = rawText.trim();
      if (!prompt) return;

      intentionallyStoppedRef.current = false;
      clearFlushTimer();
      interruptLlmTurn();
      setErrorMessage(null);
      setInputTranscript(prompt);
      setOutputTranscript("");
      setSources([]);
      setRippleKey((k) => k + 1);

      // 1. Live voice session active -> send right into the live conversation.
      if (liveSessionRef.current && phase === "active") {
        if (engineRef.current === "openai-compat") {
          pendingTranscriptRef.current = prompt;
          await triggerOpenAiTurnRef.current?.();
          return;
        }
        try {
          stopPlayback(true);
          setIsThinking(true);
          liveSessionRef.current.sendClientContent({
            turns: [{ role: "user", parts: [{ text: prompt }] }],
            turnComplete: true,
          });
        } catch (err) {
          setIsThinking(false);
          setErrorMessage(humanizeError(err));
        }
        return;
      }

      // 2. Idle -> Custom OpenAI-compatible LLM streams captions via /api/llm-turn.
      if (engineRef.current === "openai-compat") {
        pendingTranscriptRef.current = prompt;
        setIsSendingText(true);
        try {
          await triggerOpenAiTurnRef.current?.();
        } finally {
          setIsSendingText(false);
        }
        return;
      }

      // 3. Idle -> Gemini Interactions API (/api/chat) handles text prompt + tools.
      const controller = new AbortController();
      chatAbortRef.current = controller;
      setIsSendingText(true);
      setIsThinking(true);

      try {
        const res = await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            text: prompt,
            previousInteractionId: previousInteractionIdRef.current,
            notes: notesRef.current,
          }),
          signal: controller.signal,
        });
        const data = (await res.json()) as {
          text?: string;
          interactionId?: string;
          sources?: CitationSource[];
          notes?: NoteItem[];
          notesUpdated?: boolean;
          error?: string;
        };

        if (controller.signal.aborted) return;

        if (!res.ok) {
          throw new Error(data.error || "Unable to get a response right now.");
        }

        if (typeof data.interactionId === "string" && data.interactionId) {
          previousInteractionIdRef.current = data.interactionId;
        }
        if (typeof data.text === "string" && data.text.trim()) {
          setOutputTranscript(data.text.trim());
        }
        if (Array.isArray(data.sources) && data.sources.length > 0) {
          setSources(data.sources);
        }
        if (Array.isArray(data.notes)) {
          commitNotes(data.notes, Boolean(data.notesUpdated));
        }
        setRippleKey((k) => k + 1);
      } catch (err) {
        if (!controller.signal.aborted) {
          setErrorMessage(err instanceof Error ? err.message : "Unable to send prompt.");
        }
      } finally {
        if (chatAbortRef.current === controller) {
          chatAbortRef.current = null;
        }
        setIsThinking(false);
        setIsSendingText(false);
      }
    },
    [clearFlushTimer, commitNotes, interruptLlmTurn, phase, stopPlayback],
  );

  const setEngine = useCallback(
    (next: VoiceEngineKind) => {
      if (next === engine) return;
      if (phase === "active" || phase === "connecting") {
        intentionallyStoppedRef.current = true;
        teardown("idle");
      }
      setErrorMessage(null);
      setEngineState(next);
    },
    [engine, phase, teardown],
  );

  const applyGroqPreset = useCallback(() => {
    setCustomBaseUrl(GROQ_PRESET.baseUrl);
    setCustomModel(GROQ_PRESET.model);
    setEngineState("openai-compat");
  }, []);

  const clearError = useCallback(() => {
    setErrorMessage(null);
    if (phase === "error") setPhase("idle");
  }, [phase]);

  useEffect(() => {
    return () => {
      intentionallyStoppedRef.current = true;
      teardown("idle");
    };
  }, [teardown]);

  const visualState = resolveParticleState({
    phase,
    muted,
    micLevel: micActive ? 0.5 : 0,
    isSpeaking,
    isThinking,
    activeTool,
  });

  return {
    phase,
    engine,
    customBaseUrl,
    customModel,
    customApiKey,
    visualState,
    muted,
    friendVoice,
    activeTool,
    inputTranscript,
    outputTranscript,
    sources,
    notes,
    notesUpdatedKey,
    errorMessage,
    rippleKey,
    isSendingText,
    micLevelRef,
    mouthLevelRef,
    setEngine,
    setCustomBaseUrl,
    setCustomModel,
    setCustomApiKey,
    applyGroqPreset,
    setFriendVoice,
    addNote,
    toggleNote,
    removeNote,
    clearCompletedNotes,
    toggleMute,
    sendTextPrompt,
    start,
    stop,
    clearError,
  };
}
