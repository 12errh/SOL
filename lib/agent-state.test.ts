import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_FRIEND_VOICE,
  getStateCaption,
  resolveParticleState,
  validateInitConfig,
} from "./agent-state";

test("validateInitConfig defaults invalid inputs safely", () => {
  const cfg = validateInitConfig({});
  assert.equal(cfg.engine, "gemini-live");
  assert.equal(cfg.voiceName, DEFAULT_FRIEND_VOICE);
});

test("validateInitConfig accepts openai-compat engine with valid voice", () => {
  const cfg = validateInitConfig({
    engine: "openai-compat",
    voiceName: "Puck",
  });
  assert.equal(cfg.engine, "openai-compat");
  assert.equal(cfg.voiceName, "Puck");
});

test("validateInitConfig rejects unknown voices", () => {
  const cfg = validateInitConfig({
    engine: "gemini-live",
    voiceName: "custom_cloned_voice",
  });
  assert.equal(cfg.voiceName, DEFAULT_FRIEND_VOICE);
});

test("resolveParticleState prioritizes errors, tools, speaking, thinking, and live mic loudness", () => {
  assert.equal(
    resolveParticleState({
      phase: "error",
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
      phase: "idle",
      muted: false,
      micLevel: 0,
      isSpeaking: false,
      isThinking: true,
      activeTool: null,
    }),
    "thinking",
  );

  assert.equal(
    resolveParticleState({
      phase: "idle",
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
      muted: true,
      micLevel: 0.8,
      isSpeaking: false,
      isThinking: false,
      activeTool: null,
    }),
    "asleep",
  );
});

test("getStateCaption produces clean human text", () => {
  assert.equal(getStateCaption("speaking", null), "Speaking");
  assert.equal(getStateCaption("research", "search"), "Searching the web");
  assert.equal(getStateCaption("analyse", "notes"), "Updating your list");
  assert.equal(getStateCaption("thinking", null), "Thinking");
  assert.equal(getStateCaption("idle", null), "");
});
