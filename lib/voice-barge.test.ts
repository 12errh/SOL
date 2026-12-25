import test from "node:test";
import assert from "node:assert/strict";
import {
  BARGE_IN_CLOSE_QUIET_MS,
  BARGE_IN_ECHO_RATIO,
  BARGE_IN_HOLD_MS,
  BARGE_IN_REARM_MS,
  ECHO_GRACE_MS,
  BargeInDetector,
  PreRollBuffer,
  computeNextStartTime,
  isLikelyEchoTranscript,
  shouldAcceptServerInterrupt,
  shouldAcceptVoiceInterruption,
} from "./voice-barge.ts";

test("computeNextStartTime applies jitter lead only on true fresh starts", () => {
  const fresh = computeNextStartTime(10.0, 0, 0.25, 0.16, 0.09);
  assert.equal(fresh.isFreshStart, true);
  assert.ok(Math.abs(fresh.startAt - 10.16) < 1e-6);
  assert.ok(Math.abs(fresh.nextStart - 10.41) < 1e-6);

  // Seamless continuation while buffered ahead
  const cont = computeNextStartTime(10.1, fresh.nextStart, 0.2, 0.16, 0.09);
  assert.equal(cont.isFreshStart, false);
  assert.ok(Math.abs(cont.startAt - 10.41) < 1e-6);
  assert.ok(Math.abs(cont.nextStart - 10.61) < 1e-6);

  // Brief mid-reply stall cushions without marking fresh start (no gain reset)
  const micro = computeNextStartTime(11.1, 10.61, 0.2, 0.16, 0.09);
  assert.equal(micro.isFreshStart, false);
  assert.ok(Math.abs(micro.startAt - 11.19) < 1e-6);

  // Truly idle (> 650ms past) triggers fresh start
  const stale = computeNextStartTime(12.0, 10.61, 0.2, 0.16, 0.09);
  assert.equal(stale.isFreshStart, true);
});

test("PreRollBuffer retains only the latest N frames and drains cleanly", () => {
  const pre = new PreRollBuffer(3);
  pre.push("a");
  pre.push("b");
  pre.push("c");
  pre.push("d");
  assert.equal(pre.size(), 3);
  assert.deepEqual(pre.drain(), ["b", "c", "d"]);
  assert.equal(pre.size(), 0);
});

test("BargeInDetector holds speaker peak envelope across syllable dips and blocks echo", () => {
  const detector = new BargeInDetector();

  detector.update({
    nowMs: 100,
    micLevel: 0.05,
    outputLevel: 0.72,
    assistantSpeaking: true,
  });

  // 180ms later, Sol hits a brief syllable dip (outputLevel = 0.02),
  // while delayed speaker echo reaches mic at 0.42.
  const dip = detector.update({
    nowMs: 100 + ECHO_GRACE_MS + 180,
    micLevel: 0.42,
    outputLevel: 0.02,
    assistantSpeaking: true,
  });
  assert.equal(dip.shouldForward, false);
  assert.equal(dip.shouldBufferPreRoll, false);
  assert.ok(dip.echoEnvelope > 0.1);
});

test("BargeInDetector protects post-speech acoustic tail after playback stops", () => {
  const detector = new BargeInDetector();
  detector.update({
    nowMs: 0,
    micLevel: 0.05,
    outputLevel: 0.6,
    assistantSpeaking: true,
  });
  detector.update({
    nowMs: ECHO_GRACE_MS + 100,
    micLevel: 0.05,
    outputLevel: 0.6,
    assistantSpeaking: true,
  });

  // Playback just finished 100ms ago; echo of final word hits mic at 0.35.
  const tailEcho = detector.update({
    nowMs: ECHO_GRACE_MS + 200,
    micLevel: 0.35,
    outputLevel: 0.0,
    assistantSpeaking: false,
  });
  assert.equal(tailEcho.shouldForward, false);

  // After tail settles well past POST_SPEECH_TAIL_MS, mic opens cleanly.
  const afterTail = detector.update({
    nowMs: ECHO_GRACE_MS + 1800,
    micLevel: 0.05,
    outputLevel: 0.0,
    assistantSpeaking: false,
  });
  assert.equal(afterTail.shouldForward, true);
});

test("BargeInDetector suppresses speaker echo, opens for sustained human voice, and enforces re-arm cooldown", () => {
  const detector = new BargeInDetector();

  const r1 = detector.update({
    nowMs: 100,
    micLevel: 0.55,
    outputLevel: 0.5,
    assistantSpeaking: true,
  });
  assert.equal(r1.shouldForward, false);
  assert.equal(r1.justTriggered, false);
  assert.equal(r1.shouldBufferPreRoll, false);

  const tStart = 100 + ECHO_GRACE_MS + 200;
  const loudLevel = Math.min(0.95, 0.5 * BARGE_IN_ECHO_RATIO + 0.12);
  const a1 = detector.update({
    nowMs: tStart,
    micLevel: loudLevel,
    outputLevel: 0.5,
    assistantSpeaking: true,
  });
  assert.equal(a1.justTriggered, false);
  assert.equal(a1.shouldBufferPreRoll, true);

  const a2 = detector.update({
    nowMs: tStart + BARGE_IN_HOLD_MS + 20,
    micLevel: loudLevel,
    outputLevel: 0.5,
    assistantSpeaking: true,
  });
  assert.equal(a2.justTriggered, true);
  assert.equal(a2.shouldForward, true);

  // Stays open above keep-open threshold while user finishes speaking.
  const a3 = detector.update({
    nowMs: tStart + BARGE_IN_HOLD_MS + 140,
    micLevel: 0.22,
    outputLevel: 0.5,
    assistantSpeaking: true,
  });
  assert.equal(a3.justTriggered, false);
  assert.equal(a3.shouldForward, true);

  // Quiet period closes the gate and engages re-arm cooldown so echo cannot flicker it back open.
  const closeAt = tStart + BARGE_IN_HOLD_MS + 140 + BARGE_IN_CLOSE_QUIET_MS + 20;
  const closed = detector.update({
    nowMs: closeAt,
    micLevel: 0.02,
    outputLevel: 0.5,
    assistantSpeaking: true,
  });
  assert.equal(closed.shouldForward, false);

  const duringRearm = detector.update({
    nowMs: closeAt + Math.floor(BARGE_IN_REARM_MS / 2),
    micLevel: 0.95,
    outputLevel: 0.5,
    assistantSpeaking: true,
  });
  assert.equal(duringRearm.shouldForward, false);
  assert.equal(duringRearm.shouldBufferPreRoll, false);
});

test("shouldAcceptServerInterrupt rejects stray interrupts while client gate is closed", () => {
  assert.equal(shouldAcceptServerInterrupt(false, null, 2000), false);
  assert.equal(shouldAcceptServerInterrupt(false, 500, 2000), false);
  assert.equal(shouldAcceptServerInterrupt(false, 1600, 2000), true);
  assert.equal(shouldAcceptServerInterrupt(true, 100, 2000), true);
});

test("shouldAcceptVoiceInterruption blocks late STT and echo while assistant is busy", () => {
  const spoken = "Sure, let me walk you through the whole history step by step.";

  // Idle: always allow
  assert.equal(
    shouldAcceptVoiceInterruption({
      assistantBusy: false,
      gateOpen: false,
      lastGateOpenAtMs: null,
      nowMs: 3000,
      heardText: "tell me more",
      assistantSpokenText: spoken,
    }),
    true,
  );

  // Busy + gate closed: block even non-matching late STT chunks from the previous question
  assert.equal(
    shouldAcceptVoiceInterruption({
      assistantBusy: true,
      gateOpen: false,
      lastGateOpenAtMs: null,
      nowMs: 3000,
      heardText: "and also give examples",
      assistantSpokenText: spoken,
    }),
    false,
  );

  // Busy + gate open + echo transcript: still block
  assert.equal(
    shouldAcceptVoiceInterruption({
      assistantBusy: true,
      gateOpen: true,
      lastGateOpenAtMs: 2900,
      nowMs: 3000,
      heardText: "walk you through the whole",
      assistantSpokenText: spoken,
    }),
    false,
  );

  // Busy + gate open + genuine user interruption: allow immediately
  assert.equal(
    shouldAcceptVoiceInterruption({
      assistantBusy: true,
      gateOpen: true,
      lastGateOpenAtMs: 2900,
      nowMs: 3000,
      heardText: "wait stop switch topics",
      assistantSpokenText: spoken,
    }),
    true,
  );
});

test("isLikelyEchoTranscript filters assistant bleed but allows real interruptions", () => {
  const spoken = "Oh yeah, that sounds like a really great weekend plan for both of us.";
  assert.equal(isLikelyEchoTranscript("really great weekend", spoken), true);
  assert.equal(isLikelyEchoTranscript("sounds like a", spoken), true);
  assert.equal(isLikelyEchoTranscript("wait", spoken), false);
  assert.equal(isLikelyEchoTranscript("hold on what about Friday", spoken), false);
  assert.equal(isLikelyEchoTranscript("tell me about Tokyo instead", spoken), false);
  assert.equal(isLikelyEchoTranscript("oh", ""), true);
  assert.equal(isLikelyEchoTranscript("quick question", ""), false);
});
