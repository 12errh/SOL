import test from "node:test";
import assert from "node:assert/strict";
import {
  GROQ_PRESET,
  OPENAI_FRIEND_TOOLS,
  SentenceStreamBuffer,
  buildChatCompletionsUrl,
  cleanForSpeech,
  getVoicePreviewLine,
  trimConversationHistory,
  validateCustomLlmConfig,
  validateOpenAiBaseUrl,
} from "./openai-compat";

test("validateOpenAiBaseUrl accepts public HTTPS API URLs and strips trailing /chat/completions", () => {
  const groq = validateOpenAiBaseUrl(GROQ_PRESET.baseUrl);
  assert.deepEqual(groq, { ok: true, url: "https://api.groq.com/openai/v1" });

  const full = validateOpenAiBaseUrl("https://api.openai.com/v1/chat/completions/");
  assert.deepEqual(full, { ok: true, url: "https://api.openai.com/v1" });
  assert.equal(buildChatCompletionsUrl("https://api.groq.com/openai/v1"), "https://api.groq.com/openai/v1/chat/completions");
});

test("validateOpenAiBaseUrl blocks non-HTTPS, loopback, metadata, and private IP addresses", () => {
  assert.equal(validateOpenAiBaseUrl("http://api.groq.com/openai/v1").ok, false);
  assert.equal(validateOpenAiBaseUrl("https://localhost:8080/v1").ok, false);
  assert.equal(validateOpenAiBaseUrl("https://127.0.0.1/v1").ok, false);
  assert.equal(validateOpenAiBaseUrl("https://169.254.169.254/latest").ok, false);
  assert.equal(validateOpenAiBaseUrl("https://10.0.0.1/v1").ok, false);
  assert.equal(validateOpenAiBaseUrl("https://192.168.1.5/v1").ok, false);
  assert.equal(validateOpenAiBaseUrl("https://user:pass@api.example.com/v1").ok, false);
});

test("validateCustomLlmConfig normalizes Groq defaults and rejects invalid URLs", () => {
  const valid = validateCustomLlmConfig({
    baseUrl: "https://api.groq.com/openai/v1/",
    model: "openai/gpt-oss-120b",
    apiKey: "  gsk_example  ",
  });
  assert.deepEqual(valid, {
    baseUrl: "https://api.groq.com/openai/v1",
    model: "openai/gpt-oss-120b",
    apiKey: "gsk_example",
  });

  assert.equal(validateCustomLlmConfig({ baseUrl: "https://127.0.0.1/v1" }), null);
});

test("SentenceStreamBuffer yields sentences immediately as tokens stream", () => {
  const buf = new SentenceStreamBuffer(80);
  assert.deepEqual(buf.push("Hey "), []);
  assert.deepEqual(buf.push("there! "), ["Hey there!"]);
  assert.deepEqual(buf.push("How is your day going? Pretty "), ["How is your day going?"]);
  assert.equal(buf.flush(), "Pretty");
  assert.equal(buf.flush(), null);
});

test("cleanForSpeech strips markdown clutter cleanly", () => {
  assert.equal(
    cleanForSpeech("Check **this** out at [Open-Meteo](https://open-meteo.com) — `22°C`!"),
    "Check this out at Open-Meteo — 22°C!",
  );
});

test("trimConversationHistory preserves system prompt and drops orphaned tool results", () => {
  const history = [
    { role: "system" as const, content: "sys" },
    { role: "user" as const, content: "u1" },
    { role: "assistant" as const, content: "a1" },
    { role: "tool" as const, content: "t1", tool_call_id: "1" },
    { role: "assistant" as const, content: "a2" },
    { role: "user" as const, content: "u2" },
  ];
  const trimmed = trimConversationHistory(history, 3);
  assert.equal(trimmed[0].role, "system");
  assert.notEqual(trimmed[1].role, "tool");
});

test("OPENAI_FRIEND_TOOLS includes all 8 friend & task tools", () => {
  const names = OPENAI_FRIEND_TOOLS.map((t) => t.function.name);
  assert.deepEqual(names, [
    "searchWeb",
    "getNewsHeadlines",
    "getWeather",
    "getCurrentTime",
    "calculate",
    "convertCurrency",
    "readWebPage",
    "manageNotes",
  ]);
  assert.ok(getVoicePreviewLine("Zephyr").length > 10);
});
