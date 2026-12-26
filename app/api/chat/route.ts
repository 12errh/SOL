import { NextRequest, NextResponse } from "next/server";
import {
  FRIEND_SYSTEM_INSTRUCTION,
  FRIEND_TOOL_DECLARATIONS,
  NoteManager,
  type CitationSource,
} from "@/lib/live-tools";
import { ai } from "@/lib/server-clients";
import { executeFriendTool } from "@/lib/server-tool-runner";

export const runtime = "nodejs";
export const maxDuration = 45;

const MAX_TOOL_ROUNDS = 4;

type InteractionFunctionTool = {
  type: "function";
  name: string;
  description: string;
  parameters: {
    type: "object";
    properties: Record<string, { type: "string" | "number" | "object"; description?: string }>;
    required?: string[];
  };
};

function toLowerSchemaType(raw: string): "string" | "number" | "object" {
  if (raw === "NUMBER") return "number";
  if (raw === "OBJECT") return "object";
  return "string";
}

const INTERACTION_TOOLS: InteractionFunctionTool[] = FRIEND_TOOL_DECLARATIONS.map((decl) => {
  const properties: Record<string, { type: "string" | "number" | "object"; description?: string }> = {};
  for (const [key, prop] of Object.entries(decl.parameters.properties)) {
    properties[key] = {
      type: toLowerSchemaType(prop.type),
      description: prop.description,
    };
  }
  return {
    type: "function",
    name: decl.name,
    description: decl.description,
    parameters: {
      type: "object",
      properties,
      ...(decl.parameters.required ? { required: [...decl.parameters.required] } : {}),
    },
  };
});

function collectOutputText(
  steps: Array<{ type?: string; content?: Array<{ type?: string; text?: string }> }> | undefined,
  fallback?: string,
): string {
  if (Array.isArray(steps) && steps.length > 0) {
    const parts: string[] = [];
    for (const step of steps) {
      if (step.type === "model_output" && Array.isArray(step.content)) {
        for (const c of step.content) {
          if (c.type === "text" && typeof c.text === "string" && c.text) {
            parts.push(c.text);
          }
        }
      }
    }
    const joined = parts.join("").trim();
    if (joined) return joined;
  }
  return fallback?.trim() ?? "";
}

/**
 * Handles typed text prompts sent from the minimal chat bar when no live voice
 * session is active. Uses the Gemini Interactions API (`gemini-helium`) with
 * all 8 Sol tools and multi-turn `previous_interaction_id` state.
 */
export async function POST(req: NextRequest) {
  if (!process.env.GEMINI_API_KEY) {
    return NextResponse.json(
      { error: "GEMINI_API_KEY is missing on the server. Add it in Settings > Secrets." },
      { status: 500 },
    );
  }

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const text = typeof body.text === "string" ? body.text.trim() : "";
  if (!text) {
    return NextResponse.json({ error: "Prompt cannot be empty." }, { status: 400 });
  }

  const previousInteractionId =
    typeof body.previousInteractionId === "string" && body.previousInteractionId.trim()
      ? body.previousInteractionId.trim()
      : undefined;

  const noteManager = new NoteManager();
  noteManager.hydrate(body.notes);

  const collectedSources: CitationSource[] = [];
  let notesMutated = false;

  try {
    let interaction = await ai.interactions.create({
      model: "gemini-helium",
      input: text,
      system_instruction: FRIEND_SYSTEM_INSTRUCTION,
      tools: INTERACTION_TOOLS,
      ...(previousInteractionId ? { previous_interaction_id: previousInteractionId } : {}),
    });

    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const pendingCalls = (interaction.steps ?? []).filter(
        (step): step is Extract<typeof step, { type: "function_call" }> =>
          step.type === "function_call",
      );
      if (pendingCalls.length === 0) break;

      const results = [];
      for (const call of pendingCalls) {
        const callName = call.name ?? "";
        const callArgs =
          call.arguments && typeof call.arguments === "object" && !Array.isArray(call.arguments)
            ? (call.arguments as Record<string, unknown>)
            : {};
        if (callName === "manageNotes") notesMutated = true;

        let toolResult: Record<string, unknown>;
        try {
          toolResult = await executeFriendTool({
            name: callName,
            args: callArgs,
            ai,
            noteManager,
            onSources: (found) => {
              for (const s of found) {
                if (!collectedSources.some((existing) => existing.url === s.url)) {
                  collectedSources.push(s);
                }
              }
            },
          });
        } catch (err) {
          toolResult = {
            error: err instanceof Error ? err.message : "Tool execution failed.",
          };
        }

        results.push({
          type: "function_result" as const,
          call_id: call.id,
          name: callName,
          result: JSON.stringify(toolResult),
        });
      }

      interaction = await ai.interactions.create({
        model: "gemini-helium",
        previous_interaction_id: interaction.id,
        input: results,
        system_instruction: FRIEND_SYSTEM_INSTRUCTION,
        tools: INTERACTION_TOOLS,
      });
    }

    const reply = collectOutputText(interaction.steps, interaction.output_text);

    return NextResponse.json({
      text: reply,
      interactionId: interaction.id,
      sources: collectedSources.slice(0, 4),
      notes: notesMutated ? noteManager.list() : undefined,
      notesUpdated: notesMutated,
    });
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err);
    const status = /401|403|API_KEY_INVALID|PERMISSION_DENIED/i.test(raw)
      ? 401
      : /429|RESOURCE_EXHAUSTED|quota/i.test(raw)
        ? 429
        : 500;
    const message =
      status === 401
        ? "Please check your GEMINI_API_KEY configuration."
        : status === 429
          ? "Rate limit reached. Please wait a moment and try again."
          : "Unable to get a response right now.";
    return NextResponse.json({ error: message }, { status });
  }
}
