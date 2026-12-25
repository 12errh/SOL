import { NextRequest, NextResponse } from "next/server";
import { NoteManager, toolNameToKind, type CitationSource, type NoteItem } from "@/lib/live-tools";
import { ai } from "@/lib/server-clients";
import { executeFriendTool } from "@/lib/server-tool-runner";

export const runtime = "nodejs";
export const maxDuration = 30;

function hydrateNotes(raw: unknown): NoteManager {
  const manager = new NoteManager();
  if (!Array.isArray(raw)) return manager;
  // Replay valid persisted notes so manageNotes stays consistent across serverless calls.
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
 * Serverless tool execution endpoint used by both Gemini Live (browser direct)
 * and OpenAI-compatible modes on Vercel and other stateless deployments.
 */
export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name || !toolNameToKind(name)) {
    return NextResponse.json({ error: "Unsupported tool name." }, { status: 400 });
  }

  const args =
    body.args && typeof body.args === "object" && !Array.isArray(body.args)
      ? (body.args as Record<string, unknown>)
      : {};

  const noteManager = hydrateNotes(body.notes);
  let sources: CitationSource[] = [];

  try {
    const result = await executeFriendTool({
      name,
      args,
      ai,
      noteManager,
      onSources: (found) => {
        sources = found;
      },
    });
    return NextResponse.json({
      result,
      sources,
      notes: name === "manageNotes" ? noteManager.list() : undefined,
    });
  } catch (err) {
    return NextResponse.json(
      {
        error: err instanceof Error ? err.message : "Tool execution failed.",
        result: { error: err instanceof Error ? err.message : "Tool execution failed." },
      },
      { status: 500 },
    );
  }
}
