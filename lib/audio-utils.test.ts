import test from "node:test";
import assert from "node:assert/strict";
import {
  clampSample,
  computeAudioLevel,
  float32ToPcm16Base64,
  pcm16Base64ToFloat32,
  resampleLinear,
} from "./audio-utils";

test("clampSample bounds values to [-1, 1] and handles NaN", () => {
  assert.equal(clampSample(1.8), 1);
  assert.equal(clampSample(-2.2), -1);
  assert.equal(clampSample(0.25), 0.25);
  assert.equal(clampSample(Number.NaN), 0);
});

test("PCM16 base64 round-trip preserves waveform within quantization tolerance", () => {
  const original = new Float32Array([0, 0.25, -0.25, 0.75, -0.75, 1, -1]);
  const encoded = float32ToPcm16Base64(original);
  const decoded = pcm16Base64ToFloat32(encoded);

  assert.equal(decoded.length, original.length);
  for (let i = 0; i < original.length; i++) {
    assert.ok(Math.abs(decoded[i] - original[i]) < 0.001, `Mismatch at index ${i}: ${decoded[i]} vs ${original[i]}`);
  }
});

test("resampleLinear downsamples 48kHz to 16kHz accurately", () => {
  const src = new Float32Array(480);
  for (let i = 0; i < src.length; i++) src[i] = Math.sin((i / 480) * Math.PI * 2);
  const out = resampleLinear(src, 48000, 16000);
  assert.equal(out.length, 160);
  assert.ok(Math.abs(out[0]) < 0.01);
});

test("computeAudioLevel gates quiet noise and scales active speech", () => {
  const silence = new Float32Array(256).fill(0.002);
  assert.equal(computeAudioLevel(silence), 0);

  const loud = new Float32Array(256).fill(0.2);
  const level = computeAudioLevel(loud);
  assert.ok(level > 0.5 && level <= 1);
});
