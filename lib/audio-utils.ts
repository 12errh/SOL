/**
 * Pure PCM16 audio encoding, decoding, resampling, and loudness utilities
 * for Gemini Live API (16kHz PCM input, 24kHz PCM output).
 */

export const LIVE_INPUT_SAMPLE_RATE = 16000;
export const LIVE_OUTPUT_SAMPLE_RATE = 24000;

/** Clamp a normalized audio sample to [-1, 1]. */
export function clampSample(sample: number): number {
  if (!Number.isFinite(sample)) return 0;
  return Math.max(-1, Math.min(1, sample));
}

/** Convert Float32 [-1, 1] mono samples to signed 16-bit little-endian PCM bytes. */
export function float32ToPcm16Bytes(samples: Float32Array): Uint8Array {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < samples.length; i++) {
    const s = clampSample(samples[i]);
    const int16 = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
    view.setInt16(i * 2, int16, true);
  }
  return bytes;
}

/** Convert signed 16-bit little-endian PCM bytes to Float32 [-1, 1] mono samples. */
export function pcm16BytesToFloat32(bytes: Uint8Array): Float32Array {
  const sampleCount = Math.floor(bytes.byteLength / 2);
  const view = new DataView(bytes.buffer, bytes.byteOffset, sampleCount * 2);
  const out = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    const int16 = view.getInt16(i * 2, true);
    out[i] = int16 < 0 ? int16 / 0x8000 : int16 / 0x7fff;
  }
  return out;
}

/** Encode arbitrary bytes into base64 safely in both browser and Node. */
export function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
  }
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

/** Decode base64 into Uint8Array safely in both browser and Node. */
export function base64ToBytes(base64: string): Uint8Array {
  if (typeof Buffer !== "undefined") {
    const buf = Buffer.from(base64, "base64");
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/** Convert Float32 mic samples directly to base64 PCM16. */
export function float32ToPcm16Base64(samples: Float32Array): string {
  return bytesToBase64(float32ToPcm16Bytes(samples));
}

/** Convert base64 PCM16 output directly to Float32 playback samples. */
export function pcm16Base64ToFloat32(base64: string): Float32Array {
  return pcm16BytesToFloat32(base64ToBytes(base64));
}

/**
 * Downsample a Float32 buffer from `fromRate` to `toRate` using box averaging.
 * Returns the original array if rates match.
 */
export function resampleLinear(
  samples: Float32Array,
  fromRate: number,
  toRate: number,
): Float32Array {
  if (fromRate === toRate || samples.length === 0) return samples;
  if (fromRate <= 0 || toRate <= 0) return samples;
  const ratio = fromRate / toRate;
  const outLength = Math.max(1, Math.floor(samples.length / ratio));
  const out = new Float32Array(outLength);
  for (let i = 0; i < outLength; i++) {
    const srcIdx = i * ratio;
    const lo = Math.floor(srcIdx);
    const hi = Math.min(samples.length - 1, lo + 1);
    const frac = srcIdx - lo;
    out[i] = samples[lo] * (1 - frac) + samples[hi] * frac;
  }
  return out;
}

/**
 * Compute normalized RMS loudness [0, 1] with gentle perceptual gain and
 * noise-floor gating for reactive particle visuals.
 */
export function computeAudioLevel(samples: Float32Array, gain = 4.2, noiseFloor = 0.012): number {
  if (samples.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = clampSample(samples[i]);
    sumSq += s * s;
  }
  const rms = Math.sqrt(sumSq / samples.length);
  if (rms <= noiseFloor) return 0;
  return Math.min(1, Math.max(0, (rms - noiseFloor) * gain));
}
