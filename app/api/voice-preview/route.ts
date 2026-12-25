import { NextRequest, NextResponse } from "next/server";
import { GoogleGenAI } from "@google/genai";
import { PRESET_VOICES } from "@/lib/agent-state";
import { getVoicePreviewLine } from "@/lib/openai-compat";

// Dedicated v1beta client for Gemini 3.8 TTS (v1beta required for audio generation).
const audioAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: "v1beta",
  httpOptions: {
    headers: {
      "User-Agent": "aistudio-build",
    },
  },
});

const ALLOWED_VOICES = new Set(PRESET_VOICES.map((v) => v.id));
const previewCache = new Map<string, string>();

export async function POST(req: NextRequest) {
  let voiceName = "Zephyr";
  try {
    const body = (await req.json()) as { voiceName?: unknown };
    if (typeof body.voiceName === "string" && ALLOWED_VOICES.has(body.voiceName)) {
      voiceName = body.voiceName;
    } else {
      return NextResponse.json({ error: "Unsupported voice name." }, { status: 400 });
    }
  } catch {
    return NextResponse.json({ error: "Invalid request payload." }, { status: 400 });
  }

  if (!process.env.GEMINI_API_KEY) {
    return NextResponse.json(
      { error: "Gemini API key is missing. Add it in Settings > Secrets." },
      { status: 500 },
    );
  }

  const cached = previewCache.get(voiceName);
  if (cached) {
    return NextResponse.json({ audio: cached, mimeType: "audio/wav", voiceName });
  }

  try {
    const text = getVoicePreviewLine(voiceName);
    const interaction = await audioAi.interactions.create({
      model: "gemini-3.8-flash-lite-tts",
      input: [
        {
          type: "text",
          text,
          annotations: [
            {
              type: "speech_metadata",
              style: "Warm, natural, relaxed friend speaking casually",
            },
          ],
        },
      ],
      response_format: { type: "audio" },
      generation_config: {
        speech_config: [
          {
            language: "en-US",
            voice: voiceName,
          },
        ],
      },
      store: false,
    });

    const data = interaction.output_audio?.data;
    if (!data) {
      return NextResponse.json(
        { error: "Voice preview audio was unavailable." },
        { status: 502 },
      );
    }

    previewCache.set(voiceName, data);
    return NextResponse.json({ audio: data, mimeType: "audio/wav", voiceName });
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err);
    const message = /API_KEY_INVALID|PERMISSION_DENIED|403|401/i.test(raw)
      ? "Please check your Gemini API key in Settings > Secrets."
      : /RESOURCE_EXHAUSTED|429/i.test(raw)
        ? "Voice preview rate limit reached. Try again in a moment."
        : "Unable to generate voice preview right now.";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
