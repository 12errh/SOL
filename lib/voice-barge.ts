/**
 * Pure acoustic double-talk gating, peak-hold echo envelope tracking, adaptive
 * speaker-bleed suppression, pre-roll buffering, playback scheduling, and
 * echo-transcript filtering utilities so speaker bleed never leaks through
 * while genuine human mid-sentence interruptions still cut in cleanly.
 */

export const JITTER_LEAD_SEC = 0.16;
export const UNDERRUN_CUSHION_SEC = 0.09;
export const FADE_OUT_SEC = 0.032;

export const ECHO_GRACE_MS = 380;
export const POST_SPEECH_TAIL_MS = 750;
export const OUTPUT_ENVELOPE_HOLD_MS = 820;
export const BARGE_IN_MIN_LEVEL = 0.52;
export const BARGE_IN_SILENT_LEVEL = 0.28;
export const BARGE_IN_ECHO_RATIO = 1.48;
export const BARGE_IN_HOLD_MS = 440;
export const BARGE_IN_KEEP_OPEN_LEVEL = 0.14;
export const BARGE_IN_CLOSE_QUIET_MS = 460;
export const BARGE_IN_REARM_MS = 420;
export const SERVER_INTERRUPT_WINDOW_MS = 1150;

const INTERRUPT_KEYWORDS = new Set([
  "stop",
  "wait",
  "hold",
  "pause",
  "hey",
  "no",
  "nope",
  "nah",
  "actually",
  "cancel",
  "quiet",
  "shh",
  "excuse",
]);

/**
 * Compute the start time for the next decoded PCM audio chunk without ever
 * slamming gain down during a minor network micro-gap.
 */
export function computeNextStartTime(
  nowSec: number,
  currentNextStartSec: number,
  durationSec: number,
  jitterLeadSec = JITTER_LEAD_SEC,
  underrunCushionSec = UNDERRUN_CUSHION_SEC,
): { startAt: number; nextStart: number; isFreshStart: boolean } {
  const safeDuration = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0;
  // Truly idle: no previous schedule or finished well in the past (> 650ms ago).
  const isFreshStart = currentNextStartSec <= 0 || currentNextStartSec < nowSec - 0.65;
  if (isFreshStart) {
    const startAt = nowSec + jitterLeadSec;
    return { startAt, nextStart: startAt + safeDuration, isFreshStart: true };
  }
  // Minor network stall while a turn is already playing: cushion slightly without resetting gain.
  if (currentNextStartSec < nowSec) {
    const startAt = nowSec + underrunCushionSec;
    return { startAt, nextStart: startAt + safeDuration, isFreshStart: false };
  }
  return {
    startAt: currentNextStartSec,
    nextStart: currentNextStartSec + safeDuration,
    isFreshStart: false,
  };
}

/**
 * Fixed-capacity pre-roll ring buffer storing recent base64 PCM mic frames so
 * the opening syllable of a real interruption is forwarded intact.
 */
export class PreRollBuffer {
  private readonly capacity: number;
  private frames: string[] = [];

  constructor(capacity = 3) {
    this.capacity = Math.max(1, capacity);
  }

  push(frame: string): void {
    if (!frame) return;
    this.frames.push(frame);
    if (this.frames.length > this.capacity) {
      this.frames.shift();
    }
  }

  drain(): string[] {
    const out = this.frames;
    this.frames = [];
    return out;
  }

  clear(): void {
    this.frames = [];
  }

  size(): number {
    return this.frames.length;
  }
}

/**
 * Decide whether a server-emitted `interrupted` event should cut playback.
 * Prevents stray server VAD misfires from killing Sol while the client gate
 * has been closed (meaning no real user interruption was actually forwarded).
 */
export function shouldAcceptServerInterrupt(
  gateOpen: boolean,
  lastGateOpenAtMs: number | null,
  nowMs: number,
): boolean {
  if (gateOpen) return true;
  if (lastGateOpenAtMs === null) return false;
  return nowMs - lastGateOpenAtMs <= SERVER_INTERRUPT_WINDOW_MS;
}

/**
 * Decide whether an incoming STT transcript should interrupt or replace an
 * active assistant turn. Blocks late STT chunks from the user's previous
 * question AND speaker bleed transcripts during long multi-segment replies
 * whenever the acoustic barge-in gate never genuinely opened.
 */
export function shouldAcceptVoiceInterruption(params: {
  assistantBusy: boolean;
  gateOpen: boolean;
  lastGateOpenAtMs: number | null;
  nowMs: number;
  heardText: string;
  assistantSpokenText: string;
}): boolean {
  const {
    assistantBusy,
    gateOpen,
    lastGateOpenAtMs,
    nowMs,
    heardText,
    assistantSpokenText,
  } = params;
  if (!assistantBusy) return true;
  if (!shouldAcceptServerInterrupt(gateOpen, lastGateOpenAtMs, nowMs)) {
    return false;
  }
  return !isLikelyEchoTranscript(heardText, assistantSpokenText);
}

export interface BargeInDecision {
  shouldForward: boolean;
  justTriggered: boolean;
  shouldBufferPreRoll: boolean;
  echoEnvelope: number;
  threshold: number;
}

/**
 * Stateful echo-aware barge-in detector with:
 *  - Peak-hold output envelope (covers speaker + Bluetooth + room reverb latency
 *    so syllable dips never expose speaker echo from a loud syllable just before)
 *  - Adaptive speaker-bleed margin learned conservatively while gate is closed
 *  - Post-speech acoustic tail protection after playback ends
 *  - Re-arm cooldown after the gate closes during speech to eliminate flicker/choking
 *  - Candidate-only pre-roll flag so echo frames are never flushed on barge-in
 */
export class BargeInDetector {
  private speechStartedAtMs: number | null = null;
  private lastSpeakingAtMs: number | null = null;
  private aboveSinceMs: number | null = null;
  private lastLoudMs: number | null = null;
  private lastGateOpenAtMs: number | null = null;
  private rearmUntilMs = 0;
  private gateOpen = false;
  private outputEnvelope = 0;
  private lastUpdateMs: number | null = null;
  private learnedBleedMargin = 0;

  reset(): void {
    this.speechStartedAtMs = null;
    this.lastSpeakingAtMs = null;
    this.aboveSinceMs = null;
    this.lastLoudMs = null;
    this.lastGateOpenAtMs = null;
    this.rearmUntilMs = 0;
    this.gateOpen = false;
    this.outputEnvelope = 0;
    this.lastUpdateMs = null;
  }

  resetTurnOnly(): void {
    this.speechStartedAtMs = null;
    this.aboveSinceMs = null;
    this.lastLoudMs = null;
    this.rearmUntilMs = 0;
    this.gateOpen = false;
  }

  isGateOpen(): boolean {
    return this.gateOpen;
  }

  getLastGateOpenAtMs(): number | null {
    return this.lastGateOpenAtMs;
  }

  /**
   * Evaluate one microphone frame.
   * `extraOutputLatencyMs` lets callers stretch the echo-hold window when the
   * device reports higher Bluetooth / hardware audio output latency.
   */
  update(params: {
    nowMs: number;
    micLevel: number;
    outputLevel: number;
    assistantSpeaking: boolean;
    extraOutputLatencyMs?: number;
  }): BargeInDecision {
    const {
      nowMs,
      micLevel,
      outputLevel,
      assistantSpeaking,
      extraOutputLatencyMs = 0,
    } = params;

    const dtMs =
      this.lastUpdateMs !== null ? Math.max(0, Math.min(500, nowMs - this.lastUpdateMs)) : 64;
    this.lastUpdateMs = nowMs;

    const clampedLatency = Math.max(0, Math.min(600, extraOutputLatencyMs));
    const holdWindowMs = OUTPUT_ENVELOPE_HOLD_MS + clampedLatency;
    const tailWindowMs = POST_SPEECH_TAIL_MS + clampedLatency;

    // Update decaying peak-hold envelope of speaker output.
    const safeOut = Math.max(0, outputLevel);
    if (safeOut >= this.outputEnvelope) {
      this.outputEnvelope = safeOut;
    } else {
      const decayFactor = Math.exp((-dtMs * 2.1) / holdWindowMs);
      this.outputEnvelope = this.outputEnvelope * decayFactor;
      if (this.outputEnvelope < 0.01) this.outputEnvelope = 0;
    }

    if (assistantSpeaking) {
      if (this.speechStartedAtMs === null) {
        this.speechStartedAtMs = nowMs;
      }
      this.lastSpeakingAtMs = nowMs;
    }

    const inPostSpeechTail =
      !assistantSpeaking &&
      this.lastSpeakingAtMs !== null &&
      nowMs - this.lastSpeakingAtMs < tailWindowMs &&
      this.outputEnvelope > 0.03;

    // Fully idle and echo tail has settled.
    if (!assistantSpeaking && !inPostSpeechTail) {
      this.resetTurnOnly();
      return {
        shouldForward: true,
        justTriggered: false,
        shouldBufferPreRoll: false,
        echoEnvelope: this.outputEnvelope,
        threshold: 0,
      };
    }

    // Once open, stay open until the user pauses so mid-interrupt speech isn't chopped.
    if (this.gateOpen) {
      if (micLevel >= BARGE_IN_KEEP_OPEN_LEVEL) {
        this.lastLoudMs = nowMs;
        this.lastGateOpenAtMs = nowMs;
      } else if (this.lastLoudMs !== null && nowMs - this.lastLoudMs >= BARGE_IN_CLOSE_QUIET_MS) {
        this.gateOpen = false;
        this.aboveSinceMs = null;
        this.lastLoudMs = null;
        this.rearmUntilMs = nowMs + BARGE_IN_REARM_MS;
        return {
          shouldForward: false,
          justTriggered: false,
          shouldBufferPreRoll: false,
          echoEnvelope: this.outputEnvelope,
          threshold: BARGE_IN_MIN_LEVEL,
        };
      }
      return {
        shouldForward: true,
        justTriggered: false,
        shouldBufferPreRoll: false,
        echoEnvelope: this.outputEnvelope,
        threshold: BARGE_IN_KEEP_OPEN_LEVEL,
      };
    }

    // Hold closed briefly after closing so echo tails never flicker the gate open/closed.
    if (nowMs < this.rearmUntilMs) {
      this.aboveSinceMs = null;
      return {
        shouldForward: false,
        justTriggered: false,
        shouldBufferPreRoll: false,
        echoEnvelope: this.outputEnvelope,
        threshold: 0.99,
      };
    }

    // Give browser hardware AEC a moment to converge when playback starts.
    if (
      assistantSpeaking &&
      this.speechStartedAtMs !== null &&
      nowMs - this.speechStartedAtMs < ECHO_GRACE_MS
    ) {
      this.aboveSinceMs = null;
      return {
        shouldForward: false,
        justTriggered: false,
        shouldBufferPreRoll: false,
        echoEnvelope: this.outputEnvelope,
        threshold: 0.99,
      };
    }

    // Use the peak-hold echo envelope (never instantaneous syllable dips!) plus learned room bleed.
    const baseThreshold =
      this.outputEnvelope > 0.03
        ? Math.max(BARGE_IN_MIN_LEVEL, this.outputEnvelope * BARGE_IN_ECHO_RATIO)
        : BARGE_IN_SILENT_LEVEL;
    const threshold = Math.min(0.92, Math.max(baseThreshold, this.learnedBleedMargin));

    if (micLevel >= threshold) {
      if (this.aboveSinceMs === null) {
        this.aboveSinceMs = nowMs;
      } else if (nowMs - this.aboveSinceMs >= BARGE_IN_HOLD_MS) {
        this.gateOpen = true;
        this.lastLoudMs = nowMs;
        this.lastGateOpenAtMs = nowMs;
        this.aboveSinceMs = null;
        return {
          shouldForward: true,
          justTriggered: true,
          shouldBufferPreRoll: false,
          echoEnvelope: this.outputEnvelope,
          threshold,
        };
      }
      return {
        shouldForward: false,
        justTriggered: false,
        shouldBufferPreRoll: true,
        echoEnvelope: this.outputEnvelope,
        threshold,
      };
    }

    // Short echo bursts that never sustained past BARGE_IN_HOLD_MS teach the room-bleed margin gently.
    if (this.aboveSinceMs === null && assistantSpeaking && this.outputEnvelope > 0.08 && micLevel > 0.1) {
      const candidate = Math.min(0.76, micLevel * 1.42);
      if (candidate > this.learnedBleedMargin) {
        this.learnedBleedMargin = this.learnedBleedMargin * 0.7 + candidate * 0.3;
      }
    }
    this.aboveSinceMs = null;

    return {
      shouldForward: false,
      justTriggered: false,
      shouldBufferPreRoll: false,
      echoEnvelope: this.outputEnvelope,
      threshold,
    };
  }
}

function tokenizeWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s']/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 0);
}

/**
 * Determine whether transcribed audio heard while the assistant is speaking is
 * likely speaker echo of the assistant's own words rather than a real user
 * interruption.
 */
export function isLikelyEchoTranscript(heardText: string, assistantSpokenText: string): boolean {
  const heard = tokenizeWords(heardText);
  if (heard.length === 0) return true;

  // Explicit interruption words always win immediately.
  if (heard.some((w) => INTERRUPT_KEYWORDS.has(w))) {
    return false;
  }

  // If the assistant hasn't produced speech text yet, a single stray syllable
  // is ignored during active output; two or more words are treated as real input.
  const spokenSet = new Set(tokenizeWords(assistantSpokenText));
  if (spokenSet.size === 0) {
    return heard.length < 2;
  }

  let matched = 0;
  let novel = 0;
  for (const word of heard) {
    if (spokenSet.has(word)) {
      matched++;
    } else {
      novel++;
    }
  }

  // Pure subset or majority overlap with what Sol is speaking -> echo.
  if (novel === 0) return true;
  if (matched / heard.length >= 0.5 && novel < 2) return true;

  return false;
}
