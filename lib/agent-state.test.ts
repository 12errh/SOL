import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_FRIEND_VOICE,
  DEFAULT_TARGET_LANGUAGE,
  getLanguageLabel,
  getStateCaption,
  resolveParticleState,
  validateInitConfig,
} from "./agent-state";

test("validateInitConfig defaults invalid inputs safely", () => {
  const cfg = validateInitConfig({});
  assert.equal(cfg.mode, "talk");
  assert.equal(cfg.targetLanguageCode, DEFAULT_TARGET_LANGUAGE);
  assert.equal(cfg.voiceName, DEFAULT_FRIEND_VOICE);
  assert.equal(cfg.echoTargetLanguage, false);
});

test("validateInitConfig accepts translate mode with speaker mirroring (null voice)", () => {
  const cfg = validateInitConfig({
    mode: "translate",
    targetLanguageCode: "JA",
    voiceName: null,
    echoTargetLanguage: true,
  });
  assert.equal(cfg.mode, "translate");
  assert.equal(cfg.targetLanguageCode, "ja");
  assert.equal(cfg.voiceName, null);
  assert.equal(cfg.echoTargetLanguage, true);
});

test("validateInitConfig rejects unknown voices and languages", () => {
  const cfg = validateInitConfig({
    mode: "translate",
    targetLanguageCode: "xx-invalid",
    voiceName: "custom_cloned_voice",
  });
  assert.equal(cfg.targetLanguageCode, DEFAULT_TARGET_LANGUAGE);
  assert.equal(cfg.voiceName, null);
});

test("resolveParticleState prioritizes errors, tools, speaking, and live mic loudness", () => {
  assert.equal(
    resolveParticleState({
      phase: "error",
      mode: "talk",
      muted: false,
      micLevel: 0.9,
      isSpeaking: true,
      isThinking: true,
      activeTool: "search",
    }),
    "error",
  );

  assert.equal(
    resolveParticleState({
      phase: "active",
      mode: "talk",
      muted: false,
      micLevel: 0,
      isSpeaking: false,
      isThinking: false,
      activeTool: "search",
    }),
    "research",
  );

  assert.equal(
    resolveParticleState({
      phase: "active",
      mode: "talk",
      muted: false,
      micLevel: 0,
      isSpeaking: false,
      isThinking: false,
      activeTool: "weather",
    }),
    "analyse",
  );

  assert.equal(
    resolveParticleState({
      phase: "active",
      mode: "translate",
      muted: false,
      micLevel: 0.1,
      isSpeaking: true,
      isThinking: false,
      activeTool: null,
    }),
    "streaming",
  );

  assert.equal(
    resolveParticleState({
      phase: "active",
      mode: "talk",
      muted: false,
      micLevel: 0.45,
      isSpeaking: false,
      isThinking: false,
      activeTool: null,
    }),
    "voice",
  );

  assert.equal(
    resolveParticleState({
      phase: "active",
      mode: "talk",
      muted: true,
      micLevel: 0.8,
      isSpeaking: false,
      isThinking: false,
      activeTool: null,
    }),
    "asleep",
  );
});

test("getStateCaption and getLanguageLabel produce clean human text", () => {
  assert.equal(getLanguageLabel("ja"), "Japanese");
  assert.equal(getStateCaption("streaming", "translate", null, "Japanese"), "Translating to Japanese");
  assert.equal(getStateCaption("research", "talk", "search"), "Searching the web");
  assert.equal(getStateCaption("idle", "talk", null), "");
});
