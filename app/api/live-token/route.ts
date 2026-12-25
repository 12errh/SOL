import { NextRequest, NextResponse } from "next/server";
import { validateInitConfig } from "@/lib/agent-state";
import { liveAi } from "@/lib/server-clients";

export const runtime = "nodejs";
export const maxDuration = 30;

/**
 * Issues a single-use, short-lived ephemeral Gemini Live API token so browsers
 * can connect directly to Gemini Live over WebSocket on serverless hosts like
 * Vercel without ever exposing GEMINI_API_KEY to the client.
 */
export async function POST(req: NextRequest) {
  if (!process.env.GEMINI_API_KEY) {
    return NextResponse.json(
      { error: "GEMINI_API_KEY is missing on the server. Add it in your deployment environment variables." },
      { status: 500 },
    );
  }

  let body: unknown = {};
  try {
    body = await req.json();
  } catch {
    body = {};
  }

  const cfg = validateInitConfig(body);

  try {
    const expireTime = new Date(Date.now() + 30 * 60 * 1000).toISOString();
    const newSessionExpireTime = new Date(Date.now() + 2 * 60 * 1000).toISOString();

    const authToken = await liveAi.authTokens.create({
      config: {
        uses: 1,
        expireTime,
        newSessionExpireTime,
      },
    });

    if (!authToken?.name) {
      throw new Error("Could not mint a live session token.");
    }

    return NextResponse.json({
      token: authToken.name,
      config: cfg,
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
        ? "Invalid GEMINI_API_KEY on the server."
        : status === 429
          ? "Rate limit reached while starting live voice. Please wait a moment."
          : "Unable to create a live voice session token.";
    return NextResponse.json({ error: message }, { status });
  }
}
