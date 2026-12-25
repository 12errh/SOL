import { NextRequest, NextResponse } from "next/server";
import { NoteManager, type CitationSource, type NoteItem } from "@/lib/live-tools";
import { validateCustomLlmConfig, type OpenAiMessage } from "@/lib/openai-compat";
import { ai, audioAi } from "@/lib/server-clients";
import { runOpenAiVoiceTurn } from "@/lib/server-openai-turn";
import { executeFriendTool } from "@/lib/server-tool-runner";

export const runtime = "nodejs";
export const maxDuration = 60;

function hydrateNotes(raw: unknown): NoteManager {
  const manager = new NoteManager();
  if (!Array.isArray(raw)) return manager;
  for (const item of raw.slice(0, 50)) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Partial<NoteItem>;
    if (typeof obj.text === "string" && obj.text.trim()) {
      const added = manager.execute("add", obj.text);
      const last = added.notes[added.notes.length - 1];
      if (obj.done && last) {
        manager.execute("complete", undefined, last.id);
      }
    }
  }
  return manager;
}

/**
 * Streaming NDJSON endpoint for OpenAI-compatible LLMs (Groq gpt-oss-120b default)
 * with tool calling and single-stream TTS PCM output. Fully compatible with Vercel
 * serverless functions — no persistent WebSocket server required.
 */
export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const userText = typeof body.userText === "string" ? body.userText.trim() : "";
  if (!userText) {
    return NextResponse.json({ error: "Empty message." }, { status: 400 });
  }

  const config = validateCustomLlmConfig(body.customLlm);
  if (!config) {
    return NextResponse.json(
      { error: "Please enter a valid HTTPS OpenAI-compatible base URL." },
      { status: 400 },
    );
  }

  const hasKey =
    Boolean(config.apiKey) ||
    (config.baseUrl.includes("groq.com") && Boolean(process.env.GROQ_API_KEY)) ||
    Boolean(process.env.OPENAI_COMPAT_API_KEY);
  if (!hasKey) {
    return NextResponse.json(
      {
        error: config.baseUrl.includes("groq.com")
          ? "Add your Groq API key in Voice & Brain settings to use gpt-oss-120b."
          : "Add an API key for your OpenAI-compatible provider in Voice & Brain settings.",
      },
      { status: 400 },
    );
  }

  const voiceName = typeof body.voiceName === "string" && body.voiceName.trim() ? body.voiceName.trim() : "Zephyr";
  const history = Array.isArray(body.history) ? (body.history as OpenAiMessage[]) : [];
  const noteManager = hydrateNotes(body.notes);

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const emit = (payload: Record<string, unknown>) => {
        if (req.signal.aborted) return;
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(payload)}\n`));
        } catch {
          // Client stream already closed.
        }
      };

      try {
        const updatedHistory = await runOpenAiVoiceTurn({
          userText,
          history,
          config,
          voiceName,
          audioAi,
          signal: req.signal,
          callbacks: {
            onTranscriptDelta: (fullText) => emit({ type: "outputTranscript", text: fullText }),
            onAudioChunk: (data) => emit({ type: "audio", data }),
            onToolState: (tool, status) => emit({ type: "tool", tool, status }),
            onSources: (sources: CitationSource[]) => emit({ type: "sources", sources }),
            executeTool: (name, args) =>
              executeFriendTool({
                name,
                args,
                ai,
                noteManager,
                onSources: (sources) => emit({ type: "sources", sources }),
              }),
          },
        });

        emit({
          type: "done",
          history: updatedHistory,
          notes: noteManager.list(),
        });
      } catch (err) {
        if (!req.signal.aborted) {
          emit({
            type: "error",
            message: err instanceof Error ? err.message : "Custom LLM reply failed.",
          });
        }
      } finally {
        try {
          controller.close();
        } catch {
          // Stream already closed.
        }
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store, no-transform",
      Connection: "keep-alive",
    },
  });
}
