"use client";

import { useCallback, useEffect, useRef, useState } from "react";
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
  DEFAULT_TARGET_LANGUAGE,
  resolveParticleState,
  type ActiveToolKind,
  type AgentMode,
  type SessionPhase,
  type VisualAgentState,
  type VoiceEngineKind,
} from "@/lib/agent-state";
import { GROQ_PRESET } from "@/lib/openai-compat";
import {
  BargeInDetector,
  FADE_OUT_SEC,
  PreRollBuffer,
  computeNextStartTime,
  shouldAcceptServerInterrupt,
} from "@/lib/voice-barge";
import type { CitationSource } from "@/lib/live-tools";

const TURN_SILENCE_MS = 780;
const PREFS_KEY = "sol_voice_prefs_v1";

interface StoredPrefs {
  engine?: VoiceEngineKind;
  customBaseUrl?: string;
  customModel?: string;
  friendVoice?: string;
}

function loadPrefs(): StoredPrefs {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    return raw ? (JSON.parse(raw) as StoredPrefs) : {};
  } catch {
    return {};
  }
}

export interface UseLiveAgentResult {
  phase: SessionPhase;
  mode: AgentMode;
  engine: VoiceEngineKind;
  customBaseUrl: string;
  customModel: string;
  customApiKey: string;
  visualState: VisualAgentState;
  muted: boolean;
  targetLanguageCode: string;
  friendVoice: string;
  translateVoice: string | null;
  echoTargetLanguage: boolean;
  activeTool: ActiveToolKind;
  inputTranscript: string;
  outputTranscript: string;
  sources: CitationSource[];
  errorMessage: string | null;
  rippleKey: number;
  micLevelRef: React.RefObject<number>;
  mouthLevelRef: React.RefObject<number>;
  setMode: (next: AgentMode) => void;
  setEngine: (next: VoiceEngineKind) => void;
  setCustomBaseUrl: (url: string) => void;
  setCustomModel: (model: string) => void;
  setCustomApiKey: (key: string) => void;
  applyGroqPreset: () => void;
  setTargetLanguageCode: (code: string) => void;
  setFriendVoice: (voice: string) => void;
  setTranslateVoice: (voice: string | null) => void;
  setEchoTargetLanguage: (echo: boolean) => void;
  toggleMute: () => void;
  start: () => Promise<void>;
  stop: () => void;
  clearError: () => void;
}

export function useLiveAgent(): UseLiveAgentResult {
  const [phase, setPhase] = useState<SessionPhase>("idle");
  const [mode, setModeState] = useState<AgentMode>("talk");
  const [engine, setEngineState] = useState<VoiceEngineKind>("gemini-live");
  const [customBaseUrl, setCustomBaseUrl] = useState<string>(GROQ_PRESET.baseUrl);
  const [customModel, setCustomModel] = useState<string>(GROQ_PRESET.model);
  // Custom provider API key stays strictly in memory for the current session.
  const [customApiKey, setCustomApiKey] = useState("");
  const [muted, setMuted] = useState(false);
  const [targetLanguageCode, setTargetLanguageCode] = useState(DEFAULT_TARGET_LANGUAGE);
  const [friendVoice, setFriendVoice] = useState(DEFAULT_FRIEND_VOICE);
  const [translateVoice, setTranslateVoice] = useState<string | null>(null);
  const [echoTargetLanguage, setEchoTargetLanguage] = useState(false);
  const [activeTool, setActiveTool] = useState<ActiveToolKind>(null);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isThinking, setIsThinking] = useState(false);
  const [micActive, setMicActive] = useState(false);
  const [inputTranscript, setInputTranscript] = useState("");
  const [outputTranscript, setOutputTranscript] = useState("");
  const [sources, setSources] = useState<CitationSource[]>([]);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [rippleKey, setRippleKey] = useState(0);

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

  const wsRef = useRef<WebSocket | null>(null);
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
  const modeRef = useRef<AgentMode>(mode);
  const micLevelRef = useRef(0);
  const mouthLevelRef = useRef(-1);
  const meterRafRef = useRef(0);
  const micQuietTimerRef = useRef<number | null>(null);
  const speakingTimerRef = useRef<number | null>(null);
  const isSpeakingRef = useRef(false);
  const lastSpokeAtRef = useRef<number | null>(null);
  const flushSentRef = useRef(false);
  const intentionallyStoppedRef = useRef(false);
  const playbackEpochRef = useRef(0);
  const bargeDetectorRef = useRef<BargeInDetector>(new BargeInDetector());
  const preRollRef = useRef<PreRollBuffer>(new PreRollBuffer(3));
  const silentBase64CacheRef = useRef<Map<number, string>>(new Map());

  useEffect(() => {
    engineRef.current = engine;
  }, [engine]);

  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);

  const getSilentFrameBase64 = useCallback((sampleCount: number): string => {
    const cache = silentBase64CacheRef.current;
    let cached = cache.get(sampleCount);
    if (!cached) {
      cached = float32ToPcm16Base64(new Float32Array(sampleCount));
      cache.set(sampleCount, cached);
    }
    return cached;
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

    // Detach current generation immediately so any arriving chunk gets a clean GainNode at 1.0.
    turnGainRef.current = null;
    activeBuffersRef.current.clear();
    playbackEpochRef.current += 1;

    nextStartTimeRef.current = 0;
    isSpeakingRef.current = false;
    mouthLevelRef.current = -1;
    bargeDetectorRef.current.reset();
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
  }, []);

  const teardown = useCallback(
    (nextPhase: SessionPhase = "idle") => {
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

      if (wsRef.current) {
        const socket = wsRef.current;
        wsRef.current = null;
        try {
          if (socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ type: "stop" }));
          }
          socket.close();
        } catch {
          // Ignore close errors.
        }
      }

      micLevelRef.current = 0;
      lastSpokeAtRef.current = null;
      flushSentRef.current = false;
      setMicActive(false);
      setIsThinking(false);
      setActiveTool(null);
      setPhase(nextPhase);
    },
    [stopPlayback],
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
          speakingTimerRef.current = window.setTimeout(() => {
            if (activeBuffersRef.current.size === 0 && playbackEpochRef.current === myEpoch) {
              isSpeakingRef.current = false;
              mouthLevelRef.current = -1;
              // Preserve outputEnvelope + lastSpeakingAtMs for the post-speech echo tail.
              bargeDetectorRef.current.resetTurnOnly();
              setIsSpeaking(false);
            }
          }, 280);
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

  const start = useCallback(async () => {
    if (phase === "connecting" || phase === "active") return;
    intentionallyStoppedRef.current = false;
    setErrorMessage(null);
    setInputTranscript("");
    setOutputTranscript("");
    setSources([]);
    setActiveTool(null);
    setIsThinking(false);
    setPhase("connecting");

    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error("Microphone access is not available in this browser.");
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

      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(`${protocol}//${window.location.host}/api/live`);
      wsRef.current = ws;

      ws.onopen = () => {
        ws.send(
          JSON.stringify({
            type: "init",
            mode,
            engine: mode === "talk" ? engine : "gemini-live",
            targetLanguageCode,
            voiceName: mode === "talk" ? friendVoice : translateVoice,
            echoTargetLanguage,
            ...(mode === "talk" && engine === "openai-compat"
              ? {
                  customLlm: {
                    baseUrl: customBaseUrl,
                    model: customModel,
                    apiKey: customApiKey || undefined,
                  },
                }
              : {}),
          }),
        );
      };

      ws.onmessage = (event) => {
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(String(event.data)) as Record<string, unknown>;
        } catch {
          return;
        }

        if (msg.type === "connected" || msg.type === "ready") {
          setPhase("active");
          setRippleKey((k) => k + 1);
          return;
        }

        if (msg.type === "audio" && typeof msg.data === "string") {
          scheduleAudioChunk(msg.data);
          return;
        }

        if (msg.type === "thinking") {
          setIsThinking(Boolean(msg.active));
          return;
        }

        if (msg.type === "inputTranscript" && typeof msg.text === "string") {
          setInputTranscript(msg.text.trim());
          setOutputTranscript("");
          setSources([]);
          if (!isSpeakingRef.current && engineRef.current === "gemini-live") {
            setIsThinking(true);
          }
          return;
        }

        if (msg.type === "outputTranscript" && typeof msg.text === "string") {
          setOutputTranscript((prev) => {
            const incoming = msg.text as string;
            if (!prev || incoming.startsWith(prev)) return incoming.trim();
            if (prev.endsWith(incoming)) return prev;
            return `${prev} ${incoming}`.replace(/\s+/g, " ").trim();
          });
          return;
        }

        if (msg.type === "tool") {
          const kind = msg.tool;
          const validKinds = new Set([
            "search",
            "weather",
            "time",
            "news",
            "math",
            "currency",
            "webpage",
            "notes",
          ]);
          if (msg.status === "running" && typeof kind === "string" && validKinds.has(kind)) {
            setActiveTool(kind as ActiveToolKind);
            setIsThinking(false);
          } else if (msg.status === "done") {
            setActiveTool(null);
            setRippleKey((k) => k + 1);
          }
          return;
        }

        if (msg.type === "sources" && Array.isArray(msg.sources)) {
          setSources(msg.sources as CitationSource[]);
          return;
        }

        if (msg.type === "interrupted") {
          if (modeRef.current === "talk" && engineRef.current === "gemini-live") {
            const accept = shouldAcceptServerInterrupt(
              bargeDetectorRef.current.isGateOpen(),
              bargeDetectorRef.current.getLastGateOpenAtMs(),
              performance.now(),
            );
            if (!accept) return;
          }
          stopPlayback(true);
          return;
        }

        if (msg.type === "turnComplete") {
          setIsThinking(false);
          return;
        }

        if (msg.type === "error") {
          setErrorMessage(
            typeof msg.message === "string"
              ? msg.message
              : "Something went wrong with the live connection.",
          );
          teardown("error");
          return;
        }

        if (msg.type === "closed" && !intentionallyStoppedRef.current) {
          teardown("idle");
        }
      };

      ws.onerror = () => {
        if (!intentionallyStoppedRef.current) {
          setErrorMessage("Could not reach the live voice server.");
          teardown("error");
        }
      };

      ws.onclose = () => {
        if (!intentionallyStoppedRef.current && wsRef.current === ws) {
          teardown("idle");
        }
      };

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
        const socket = wsRef.current;

        // In Talk mode, guard outbound mic audio with a peak-hold echo envelope gate
        // so laptop/phone/Bluetooth speaker bleed never leaks through or cuts Sol off.
        // Only elevated candidate speech frames enter the pre-roll buffer.
        let forwardRealAudio = true;
        if (modeRef.current === "talk") {
          const outCtx = outputCtxRef.current;
          const hwLatencySec =
            (outCtx?.outputLatency ?? 0.12) + (outCtx?.baseLatency ?? 0.02);
          const decision = bargeDetectorRef.current.update({
            nowMs,
            micLevel: level,
            outputLevel: mouthLevelRef.current > 0 ? mouthLevelRef.current : 0,
            assistantSpeaking: isSpeakingRef.current,
            extraOutputLatencyMs: Math.round(hwLatencySec * 1000),
          });
          forwardRealAudio = decision.shouldForward;

          if (!forwardRealAudio) {
            if (decision.shouldBufferPreRoll) {
              preRollRef.current.push(frameBase64);
            } else {
              preRollRef.current.clear();
            }
          } else if (decision.justTriggered) {
            // Human clearly interrupted mid-sentence!
            if (engineRef.current === "openai-compat") {
              stopPlayback(true);
              if (socket && socket.readyState === WebSocket.OPEN) {
                socket.send(JSON.stringify({ type: "interrupt" }));
              }
            }
            const preFrames = preRollRef.current.drain();
            if (socket && socket.readyState === WebSocket.OPEN) {
              for (const pf of preFrames) {
                socket.send(JSON.stringify({ type: "audio", data: pf }));
              }
            }
          }
        }

        // Reflect effective user mic level on particles (ignoring gated speaker echo).
        micLevelRef.current = forwardRealAudio ? level : 0;

        if (forwardRealAudio && level > 0.08) {
          lastSpokeAtRef.current = nowMs;
          flushSentRef.current = false;
          setMicActive(true);
          if (micQuietTimerRef.current !== null) window.clearTimeout(micQuietTimerRef.current);
          micQuietTimerRef.current = window.setTimeout(() => {
            setMicActive(false);
          }, 260);
        }

        // Natural turn endpointing after a brief pause in speech (OpenAI-compatible mode).
        if (
          engineRef.current === "openai-compat" &&
          modeRef.current === "talk" &&
          !isSpeakingRef.current &&
          lastSpokeAtRef.current !== null &&
          !flushSentRef.current &&
          nowMs - lastSpokeAtRef.current >= TURN_SILENCE_MS
        ) {
          flushSentRef.current = true;
          if (socket && socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ type: "flushTurn" }));
          }
        }

        if (socket && socket.readyState === WebSocket.OPEN) {
          socket.send(
            JSON.stringify({
              type: "audio",
              data: forwardRealAudio ? frameBase64 : getSilentFrameBase64(pcmSamples.length),
            }),
          );
        }
      };

      sourceNode.connect(processor);
      processor.connect(silentSink);
      silentSink.connect(inputCtx.destination);
    } catch (err) {
      const msg =
        err instanceof DOMException && err.name === "NotAllowedError"
          ? "Microphone permission was denied. Allow mic access to talk."
          : err instanceof Error
            ? err.message
            : "Unable to start voice session.";
      setErrorMessage(msg);
      teardown("error");
    }
  }, [
    phase,
    mode,
    engine,
    customBaseUrl,
    customModel,
    customApiKey,
    targetLanguageCode,
    friendVoice,
    translateVoice,
    echoTargetLanguage,
    startOutputMeter,
    scheduleAudioChunk,
    stopPlayback,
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
        bargeDetectorRef.current.reset();
        preRollRef.current.clear();
        setMicActive(false);
      }
      return next;
    });
  }, []);

  const setMode = useCallback(
    (next: AgentMode) => {
      if (next === mode) return;
      if (phase === "active" || phase === "connecting") {
        intentionallyStoppedRef.current = true;
        teardown("idle");
      }
      setErrorMessage(null);
      setInputTranscript("");
      setOutputTranscript("");
      setSources([]);
      setModeState(next);
    },
    [mode, phase, teardown],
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
    mode,
    muted,
    micLevel: micActive ? 0.5 : 0,
    isSpeaking,
    isThinking,
    activeTool,
  });

  return {
    phase,
    mode,
    engine,
    customBaseUrl,
    customModel,
    customApiKey,
    visualState,
    muted,
    targetLanguageCode,
    friendVoice,
    translateVoice,
    echoTargetLanguage,
    activeTool,
    inputTranscript,
    outputTranscript,
    sources,
    errorMessage,
    rippleKey,
    micLevelRef,
    mouthLevelRef,
    setMode,
    setEngine,
    setCustomBaseUrl,
    setCustomModel,
    setCustomApiKey,
    applyGroqPreset,
    setTargetLanguageCode,
    setFriendVoice,
    setTranslateVoice,
    setEchoTargetLanguage,
    toggleMute,
    start,
    stop,
    clearError,
  };
}
