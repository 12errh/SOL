"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Image from "next/image";
import { AnimatePresence, motion } from "motion/react";
import {
  AudioLines,
  Captions,
  Check,
  ChevronDown,
  Loader2,
  Mic,
  MicOff,
  PhoneOff,
  Square,
  Volume2,
  X,
} from "lucide-react";
import { ParticleAgent } from "@/components/ui/particle-agent";
import { TasksDrawer } from "@/components/tasks-drawer";
import { useLiveAgent } from "@/hooks/use-live-agent";
import {
  PRESET_VOICES,
  TRANSLATION_LANGUAGES,
  getLanguageLabel,
  getStateCaption,
} from "@/lib/agent-state";
import { GROQ_PRESET } from "@/lib/openai-compat";

type SettingsTab = "voice" | "brain";

export function LiveCanvas() {
  const agent = useLiveAgent();
  const [showCaptions, setShowCaptions] = useState(true);
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("voice");
  const [previewingVoice, setPreviewingVoice] = useState<string | null>(null);
  const [loadingPreview, setLoadingPreview] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const popoverRef = useRef<HTMLDivElement>(null);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);
  const previewCacheRef = useRef<Map<string, string>>(new Map());

  const isLive = agent.phase === "active" || agent.phase === "connecting";
  const targetLabel = getLanguageLabel(agent.targetLanguageCode);
  const stateCaption = getStateCaption(
    agent.visualState,
    agent.mode,
    agent.activeTool,
    targetLabel,
  );

  const stopPreview = useCallback(() => {
    if (previewAudioRef.current) {
      previewAudioRef.current.pause();
      previewAudioRef.current.currentTime = 0;
      previewAudioRef.current = null;
    }
    setPreviewingVoice(null);
    setLoadingPreview(null);
  }, []);

  const playVoicePreview = useCallback(
    async (voiceId: string) => {
      if (previewingVoice === voiceId || loadingPreview === voiceId) {
        stopPreview();
        return;
      }

      stopPreview();
      setPreviewError(null);

      try {
        let objectUrl = previewCacheRef.current.get(voiceId);
        if (!objectUrl) {
          setLoadingPreview(voiceId);
          const res = await fetch("/api/voice-preview", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ voiceName: voiceId }),
          });
          const data = (await res.json()) as { audio?: string; error?: string };
          if (!res.ok || !data.audio) {
            throw new Error(data.error || "Voice preview unavailable.");
          }
          const binary = atob(data.audio);
          const bytes = new Uint8Array(binary.length);
          for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
          const blob = new Blob([bytes], { type: "audio/wav" });
          objectUrl = URL.createObjectURL(blob);
          previewCacheRef.current.set(voiceId, objectUrl);
        }

        const audio = new Audio(objectUrl);
        previewAudioRef.current = audio;
        setLoadingPreview(null);
        setPreviewingVoice(voiceId);

        audio.onended = () => {
          if (previewAudioRef.current === audio) {
            previewAudioRef.current = null;
            setPreviewingVoice(null);
          }
        };
        audio.onerror = () => {
          if (previewAudioRef.current === audio) {
            previewAudioRef.current = null;
            setPreviewingVoice(null);
            setPreviewError("Could not play voice preview.");
          }
        };

        await audio.play();
      } catch (err) {
        setLoadingPreview(null);
        setPreviewingVoice(null);
        setPreviewError(err instanceof Error ? err.message : "Could not play voice preview.");
      }
    },
    [previewingVoice, loadingPreview, stopPreview],
  );

  useEffect(() => {
    const cache = previewCacheRef.current;
    return () => {
      stopPreview();
      for (const url of cache.values()) {
        URL.revokeObjectURL(url);
      }
      cache.clear();
    };
  }, [stopPreview]);

  useEffect(() => {
    if (!popoverOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!popoverRef.current?.contains(event.target as Node)) {
        setPopoverOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPopoverOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [popoverOpen]);

  // Reset to Voice tab when switching into Translate mode.
  const effectiveTab: SettingsTab = agent.mode === "translate" ? "voice" : settingsTab;

  const activeCaption =
    agent.outputTranscript || (agent.phase === "active" ? agent.inputTranscript : "");

  return (
    <main className="relative h-dvh w-screen overflow-hidden bg-black text-white select-none">
      {/* Full-viewport pure black canvas with the reactive particle bust */}
      <ParticleAgent
        state={agent.visualState}
        levelRef={agent.micLevelRef}
        mouthLevelRef={agent.mouthLevelRef}
        rippleKey={agent.rippleKey}
        className="fixed inset-0 h-full w-full"
      />

      {/* Quiet wordmark with particle icon — zero clutter */}
      <div className="pointer-events-none fixed left-6 top-6 z-20 flex items-center gap-2 sm:left-8 sm:top-7">
        <Image
          src="/sol-bust-icon.jpg"
          alt="Sol icon"
          width={24}
          height={24}
          priority
          referrerPolicy="no-referrer"
          className="h-6 w-6 object-contain mix-blend-screen"
        />
        <span className="text-[15px] font-medium tracking-tight text-white/70">
          Sol
        </span>
      </div>

      {/* Minimal sleek tasks drawer synced with Sol's voice tool */}
      <TasksDrawer
        notes={agent.notes}
        notesUpdatedKey={agent.notesUpdatedKey}
        onAdd={agent.addNote}
        onToggle={agent.toggleNote}
        onRemove={agent.removeNote}
        onClearCompleted={agent.clearCompletedNotes}
      />

      {/* Bottom floating HUD: subtle state/caption + ultra-minimal control bar */}
      <div className="pointer-events-none fixed inset-x-0 bottom-0 z-20 flex flex-col items-center gap-3.5 px-4 pb-6 sm:pb-8">
        {/* Error message */}
        <AnimatePresence mode="wait">
          {agent.errorMessage && (
            <motion.div
              key="error-line"
              role="alert"
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 4 }}
              transition={{ duration: 0.18 }}
              className="pointer-events-auto flex max-w-md items-center gap-2.5 rounded-full border border-white/12 bg-black/85 px-4 py-2 text-xs text-white/85 backdrop-blur-md"
            >
              <span className="leading-snug">{agent.errorMessage}</span>
              <button
                type="button"
                onClick={agent.clearError}
                aria-label="Dismiss error"
                className="shrink-0 rounded-full p-0.5 text-white/50 transition-colors hover:text-white focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/60"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Quiet ephemeral transcript caption & grounded search links */}
        <AnimatePresence mode="wait">
          {showCaptions && activeCaption && !agent.errorMessage && (
            <motion.div
              key="caption-line"
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 4 }}
              transition={{ duration: 0.2 }}
              className="pointer-events-auto flex max-w-lg flex-col items-center gap-1.5 text-center"
            >
              <p className="line-clamp-2 text-[14px] leading-relaxed text-white/82 drop-shadow-[0_2px_12px_rgba(0,0,0,0.9)]">
                {activeCaption}
              </p>
              {agent.sources.length > 0 && agent.mode === "talk" && (
                <div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-[11px] text-white/45">
                  {agent.sources.slice(0, 3).map((src, idx) => (
                    <span key={src.url} className="inline-flex items-center gap-2">
                      {idx > 0 && <span aria-hidden="true">·</span>}
                      <a
                        href={src.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="max-w-[160px] truncate underline-offset-2 transition-colors hover:text-white/85 hover:underline"
                      >
                        {src.title}
                      </a>
                    </span>
                  ))}
                </div>
              )}
            </motion.div>
          )}
        </AnimatePresence>

        {/* Whisper-quiet state label */}
        <AnimatePresence mode="wait">
          {stateCaption && !agent.errorMessage && (
            <motion.span
              key={stateCaption}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.18 }}
              aria-live="polite"
              className="text-[12px] tracking-[0.01em] text-white/48"
            >
              {stateCaption}
            </motion.span>
          )}
        </AnimatePresence>

        {/* Mobile-only compact language selector above the dock in Translate mode */}
        {agent.mode === "translate" && (
          <div className="pointer-events-auto relative flex items-center sm:hidden">
            <label htmlFor="target-language-mobile" className="sr-only">
              Target language
            </label>
            <select
              id="target-language-mobile"
              value={agent.targetLanguageCode}
              onChange={(e) => {
                agent.setTargetLanguageCode(e.target.value);
                if (isLive) agent.stop();
              }}
              className="h-9 cursor-pointer appearance-none rounded-full border border-white/12 bg-black/75 pl-3.5 pr-8 text-[13px] text-white/90 backdrop-blur-xl transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/60"
            >
              {TRANSLATION_LANGUAGES.map((lang) => (
                <option key={lang.code} value={lang.code}>
                  {lang.label}
                </option>
              ))}
            </select>
            <ChevronDown
              aria-hidden="true"
              className="pointer-events-none absolute right-2.5 h-3.5 w-3.5 text-white/50"
            />
          </div>
        )}

        {/* Voice & Brain preference popover */}
        <div ref={popoverRef} className="pointer-events-auto relative flex flex-col items-end">
          <AnimatePresence>
            {popoverOpen && (
              <motion.div
                role="dialog"
                aria-label="Voice and Brain settings"
                initial={{ opacity: 0, y: 8, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 6, scale: 0.98 }}
                transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                className="absolute bottom-full right-0 mb-3 w-[300px] max-w-[calc(100vw-32px)] rounded-2xl border border-white/12 bg-black/94 p-2.5 backdrop-blur-xl"
              >
                {/* Voice | Brain tab switch (Talk mode shows both; Translate focuses on Voice) */}
                {agent.mode === "talk" ? (
                  <div
                    role="tablist"
                    aria-label="Settings sections"
                    className="mb-2 grid grid-cols-2 gap-1 rounded-xl bg-white/[0.05] p-0.5"
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={effectiveTab === "voice"}
                      onClick={() => setSettingsTab("voice")}
                      className={`h-8 rounded-[10px] text-[12px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/60 ${
                        effectiveTab === "voice"
                          ? "bg-white/14 text-white"
                          : "text-white/50 hover:text-white/85"
                      }`}
                    >
                      Voice
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={effectiveTab === "brain"}
                      onClick={() => setSettingsTab("brain")}
                      className={`h-8 rounded-[10px] text-[12px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/60 ${
                        effectiveTab === "brain"
                          ? "bg-white/14 text-white"
                          : "text-white/50 hover:text-white/85"
                      }`}
                    >
                      Brain
                    </button>
                  </div>
                ) : (
                  <div className="mb-1 px-2 py-1 text-[11px] font-medium text-white/45">
                    Translation voice
                  </div>
                )}

                {effectiveTab === "voice" ? (
                  <div>
                    {agent.mode === "translate" && (
                      <button
                        type="button"
                        onClick={() => {
                          agent.setTranslateVoice(null);
                          setPopoverOpen(false);
                        }}
                        className="mb-0.5 flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-left text-[13px] transition-colors hover:bg-white/8 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/50"
                      >
                        <span>
                          <span className="block font-medium text-white/90">Mirror speaker</span>
                          <span className="block text-[11px] text-white/45">
                            Keep the original tone
                          </span>
                        </span>
                        {agent.translateVoice === null && (
                          <Check className="h-3.5 w-3.5 shrink-0 text-white/80" />
                        )}
                      </button>
                    )}

                    <div className="flex flex-col gap-0.5">
                      {PRESET_VOICES.map((voice) => {
                        const selected =
                          agent.mode === "talk"
                            ? agent.friendVoice === voice.id
                            : agent.translateVoice === voice.id;
                        const isPlaying = previewingVoice === voice.id;
                        const isLoading = loadingPreview === voice.id;

                        return (
                          <div
                            key={voice.id}
                            className={`flex items-center gap-1 rounded-xl px-1.5 py-1 transition-colors ${
                              selected ? "bg-white/[0.08]" : "hover:bg-white/[0.05]"
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => {
                                if (agent.mode === "talk") {
                                  agent.setFriendVoice(voice.id);
                                } else {
                                  agent.setTranslateVoice(voice.id);
                                }
                                void playVoicePreview(voice.id);
                              }}
                              className="flex flex-1 items-center justify-between rounded-lg px-1.5 py-1 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/50"
                            >
                              <span>
                                <span className="block text-[13px] font-medium text-white/90">
                                  {voice.label}
                                </span>
                                <span className="block text-[11px] text-white/45">
                                  {voice.tone}
                                </span>
                              </span>
                              {selected && (
                                <Check className="h-3.5 w-3.5 shrink-0 text-white/80" />
                              )}
                            </button>

                            <button
                              type="button"
                              onClick={() => void playVoicePreview(voice.id)}
                              aria-label={
                                isPlaying
                                  ? `Stop ${voice.label} preview`
                                  : `Preview ${voice.label} voice`
                              }
                              className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/60 ${
                                isPlaying
                                  ? "bg-white/15 text-white"
                                  : "text-white/50 hover:bg-white/10 hover:text-white"
                              }`}
                            >
                              {isLoading ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : isPlaying ? (
                                <Square className="h-3 w-3 fill-current" />
                              ) : (
                                <Volume2 className="h-3.5 w-3.5" />
                              )}
                            </button>
                          </div>
                        );
                      })}
                    </div>

                    {previewError && (
                      <p role="alert" className="mt-2 px-2 text-[11px] text-white/60">
                        {previewError}
                      </p>
                    )}

                    {agent.mode === "translate" && (
                      <div className="mt-2 border-t border-white/10 pt-1.5">
                        <button
                          type="button"
                          onClick={() => agent.setEchoTargetLanguage(!agent.echoTargetLanguage)}
                          aria-pressed={agent.echoTargetLanguage}
                          className="flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-left text-[12px] text-white/70 transition-colors hover:bg-white/8 hover:text-white focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/50"
                        >
                          <span>Echo target language</span>
                          <span className="text-[11px] text-white/55">
                            {agent.echoTargetLanguage ? "On" : "Off"}
                          </span>
                        </button>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="flex flex-col gap-2.5">
                    <div className="flex flex-col gap-1">
                      <button
                        type="button"
                        onClick={() => agent.setEngine("gemini-live")}
                        aria-pressed={agent.engine === "gemini-live"}
                        className={`flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/50 ${
                          agent.engine === "gemini-live"
                            ? "bg-white/10 text-white"
                            : "text-white/65 hover:bg-white/6 hover:text-white"
                        }`}
                      >
                        <span>
                          <span className="block text-[13px] font-medium">Gemini Live</span>
                          <span className="block text-[11px] text-white/45">
                            Native real-time voice
                          </span>
                        </span>
                        {agent.engine === "gemini-live" && (
                          <Check className="h-3.5 w-3.5 shrink-0 text-white/85" />
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={agent.applyGroqPreset}
                        aria-pressed={agent.engine === "openai-compat"}
                        className={`flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/50 ${
                          agent.engine === "openai-compat"
                            ? "bg-white/10 text-white"
                            : "text-white/65 hover:bg-white/6 hover:text-white"
                        }`}
                      >
                        <span>
                          <span className="block text-[13px] font-medium">Custom LLM</span>
                          <span className="block text-[11px] text-white/45">
                            {GROQ_PRESET.label} or any OpenAI API
                          </span>
                        </span>
                        {agent.engine === "openai-compat" && (
                          <Check className="h-3.5 w-3.5 shrink-0 text-white/85" />
                        )}
                      </button>
                    </div>

                    {agent.engine === "openai-compat" && (
                      <div className="flex flex-col gap-2 border-t border-white/10 pt-2.5">
                        <div className="flex flex-col gap-1">
                          <label
                            htmlFor="llm-base-url"
                            className="px-0.5 text-[11px] text-white/50"
                          >
                            Base URL
                          </label>
                          <input
                            id="llm-base-url"
                            type="url"
                            value={agent.customBaseUrl}
                            onChange={(e) => agent.setCustomBaseUrl(e.target.value)}
                            placeholder={GROQ_PRESET.baseUrl}
                            spellCheck={false}
                            autoComplete="off"
                            className="h-9 rounded-lg border border-white/12 bg-white/[0.04] px-2.5 text-[12px] text-white placeholder:text-white/30 focus-visible:border-white/35 focus-visible:outline-none"
                          />
                        </div>

                        <div className="flex flex-col gap-1">
                          <label
                            htmlFor="llm-model"
                            className="px-0.5 text-[11px] text-white/50"
                          >
                            Model
                          </label>
                          <input
                            id="llm-model"
                            type="text"
                            value={agent.customModel}
                            onChange={(e) => agent.setCustomModel(e.target.value)}
                            placeholder={GROQ_PRESET.model}
                            spellCheck={false}
                            autoComplete="off"
                            className="h-9 rounded-lg border border-white/12 bg-white/[0.04] px-2.5 text-[12px] text-white placeholder:text-white/30 focus-visible:border-white/35 focus-visible:outline-none"
                          />
                        </div>

                        <div className="flex flex-col gap-1">
                          <label
                            htmlFor="llm-api-key"
                            className="px-0.5 text-[11px] text-white/50"
                          >
                            Provider API key
                          </label>
                          <input
                            id="llm-api-key"
                            type="password"
                            value={agent.customApiKey}
                            onChange={(e) => agent.setCustomApiKey(e.target.value)}
                            placeholder="gsk_... (session only)"
                            spellCheck={false}
                            autoComplete="off"
                            className="h-9 rounded-lg border border-white/12 bg-white/[0.04] px-2.5 text-[12px] text-white placeholder:text-white/30 focus-visible:border-white/35 focus-visible:outline-none"
                          />
                        </div>

                        <p className="px-0.5 text-[11px] leading-snug text-white/40">
                          Supports tool calling and mid-sentence interruption. Kept in memory for this session.
                        </p>
                      </div>
                    )}
                  </div>
                )}
              </motion.div>
            )}
          </AnimatePresence>

          {/* Compact floating control dock */}
          <div className="flex max-w-[calc(100vw-24px)] items-center gap-1 rounded-full border border-white/12 bg-black/70 p-1.5 backdrop-blur-xl">
            {/* Mode switch: Talk | Translate */}
            <div
              role="radiogroup"
              aria-label="Conversation mode"
              className="flex items-center rounded-full bg-white/[0.04] p-0.5"
            >
              <button
                type="button"
                role="radio"
                aria-checked={agent.mode === "talk"}
                onClick={() => {
                  agent.setMode("talk");
                  setPopoverOpen(false);
                }}
                className={`h-9 whitespace-nowrap rounded-full px-3.5 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/60 ${
                  agent.mode === "talk"
                    ? "bg-white/14 text-white"
                    : "text-white/50 hover:text-white/85"
                }`}
              >
                Talk
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={agent.mode === "translate"}
                onClick={() => {
                  agent.setMode("translate");
                  setPopoverOpen(false);
                }}
                className={`h-9 whitespace-nowrap rounded-full px-3.5 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/60 ${
                  agent.mode === "translate"
                    ? "bg-white/14 text-white"
                    : "text-white/50 hover:text-white/85"
                }`}
              >
                Translate
              </button>
            </div>

            {/* Desktop inline target language picker — shown only in Live Translate mode */}
            {agent.mode === "translate" && (
              <div className="relative hidden items-center sm:flex">
                <label htmlFor="target-language" className="sr-only">
                  Target language
                </label>
                <select
                  id="target-language"
                  value={agent.targetLanguageCode}
                  onChange={(e) => {
                    const next = e.target.value;
                    agent.setTargetLanguageCode(next);
                    if (isLive) agent.stop();
                  }}
                  className="h-9 max-w-[116px] cursor-pointer appearance-none truncate rounded-full bg-transparent pl-2.5 pr-6 text-[13px] text-white/85 transition-colors hover:bg-white/6 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/60"
                >
                  {TRANSLATION_LANGUAGES.map((lang) => (
                    <option key={lang.code} value={lang.code}>
                      {lang.label}
                    </option>
                  ))}
                </select>
                <ChevronDown
                  aria-hidden="true"
                  className="pointer-events-none absolute right-1.5 h-3.5 w-3.5 text-white/45"
                />
              </div>
            )}

            <span aria-hidden="true" className="mx-0.5 h-4 w-px bg-white/10" />

            {/* Mute toggle (visible when session is live) */}
            {isLive && (
              <button
                type="button"
                onClick={agent.toggleMute}
                aria-label={agent.muted ? "Unmute microphone" : "Mute microphone"}
                aria-pressed={agent.muted}
                className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/60 ${
                  agent.muted
                    ? "bg-white/12 text-white"
                    : "text-white/65 hover:bg-white/8 hover:text-white"
                }`}
              >
                {agent.muted ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
              </button>
            )}

            {/* Primary Call / Hangup button */}
            <button
              type="button"
              onClick={isLive ? agent.stop : () => void agent.start()}
              aria-label={
                isLive
                  ? "End conversation"
                  : agent.mode === "translate"
                    ? `Start translating to ${targetLabel}`
                    : "Start talking"
              }
              className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 ${
                isLive
                  ? "bg-white/14 text-white ring-1 ring-white/25 hover:bg-white/22"
                  : "bg-white text-black hover:bg-white/90"
              }`}
            >
              {isLive ? <PhoneOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
            </button>

            {/* Caption toggle */}
            <button
              type="button"
              onClick={() => setShowCaptions((prev) => !prev)}
              aria-label={showCaptions ? "Hide captions" : "Show captions"}
              aria-pressed={showCaptions}
              className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/60 ${
                showCaptions
                  ? "text-white/85 hover:bg-white/8"
                  : "text-white/35 hover:bg-white/8 hover:text-white/75"
              }`}
            >
              <Captions className="h-4 w-4" />
            </button>

            {/* Voice & Brain settings popover trigger */}
            <button
              type="button"
              onClick={() => setPopoverOpen((prev) => !prev)}
              aria-label="Voice and Brain settings"
              aria-expanded={popoverOpen}
              className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/60 ${
                popoverOpen
                  ? "bg-white/12 text-white"
                  : "text-white/55 hover:bg-white/8 hover:text-white"
              }`}
            >
              <AudioLines className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>
    </main>
  );
}
