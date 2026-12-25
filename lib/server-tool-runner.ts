import type { GoogleGenAI } from "@google/genai";
import {
  NoteManager,
  convertCurrency,
  extractUrlCitations,
  fetchNewsHeadlines,
  fetchWeather,
  formatCurrentTime,
  readWebPage,
  safeEvaluateMath,
  searchWikipedia,
  type CitationSource,
  type SearchWebResult,
} from "./live-tools.ts";

/**
 * Fast, rate-limit-proof live web search:
 * Runs live Wikipedia intro extracts + Google News RSS headlines in parallel
 * so results return in under a second with zero quota/429 delays.
 * If neither returns useful results and Gemini grounded search isn't in
 * cooldown, tries a bounded Gemini search as a secondary fallback.
 */
const GEMINI_SEARCH_COOLDOWN_MS = 10 * 60 * 1000;
const GEMINI_SEARCH_TIMEOUT_MS = 3500;
let geminiSearchPausedUntilMs = 0;

export async function executeLiveWebSearch(
  ai: GoogleGenAI,
  queryRaw: string,
): Promise<SearchWebResult> {
  const query = queryRaw.trim();
  if (!query) {
    return { answer: "No search query was provided.", sources: [] };
  }

  const [wikiSettled, newsSettled] = await Promise.allSettled([
    searchWikipedia(query),
    fetchNewsHeadlines(query, 4),
  ]);

  const sources: CitationSource[] = [];
  const parts: string[] = [];

  if (wikiSettled.status === "fulfilled" && wikiSettled.value) {
    parts.push(wikiSettled.value.summary);
    sources.push({
      title: `${wikiSettled.value.title} (Wikipedia)`,
      url: wikiSettled.value.url,
    });
  }

  if (newsSettled.status === "fulfilled" && newsSettled.value.length > 0) {
    const topHeadlines = newsSettled.value.slice(0, 3);
    const newsSummary = topHeadlines
      .map((item) => `${item.title} (${item.source})`)
      .join("; ");
    parts.push(`Recent headlines: ${newsSummary}.`);
    for (const item of topHeadlines) {
      sources.push({ title: item.source, url: item.url });
      if (sources.length >= 4) break;
    }
  }

  if (parts.length > 0) {
    return {
      answer: parts.join(" "),
      sources: sources.slice(0, 4),
    };
  }

  // Secondary bounded fallback via Gemini grounded search when public sources are empty.
  if (Date.now() >= geminiSearchPausedUntilMs) {
    try {
      const timeoutPromise = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("Search timeout")), GEMINI_SEARCH_TIMEOUT_MS),
      );
      const interaction = await Promise.race([
        ai.interactions.create({
          model: "gemini-helium",
          input: `Give a crisp, conversational 1-2 sentence factual answer suitable to share aloud with a friend. Query: ${query}`,
          tools: [{ type: "google_search" }],
          store: false,
        }),
        timeoutPromise,
      ]);
      const answer = interaction.output_text?.trim();
      const groundedSources = extractUrlCitations(interaction.steps);
      if (answer) {
        return { answer, sources: groundedSources };
      }
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      if (/429|quota|rate.?limit|RESOURCE_EXHAUSTED|too_many_requests|timeout/i.test(raw)) {
        geminiSearchPausedUntilMs = Date.now() + GEMINI_SEARCH_COOLDOWN_MS;
      }
    }
  }

  return {
    answer: `I looked up "${query}" but didn't find clear live results right now.`,
    sources: [],
  };
}

/**
 * Unified executor for all Sol tools across both Gemini Live and OpenAI-compatible engines.
 */
export async function executeFriendTool(params: {
  name: string;
  args: Record<string, unknown>;
  ai: GoogleGenAI;
  noteManager: NoteManager;
  onSources?: (sources: CitationSource[]) => void;
}): Promise<Record<string, unknown>> {
  const { name, args, ai, noteManager, onSources } = params;

  switch (name) {
    case "searchWeb": {
      const query = typeof args.query === "string" ? args.query : "";
      const result = await executeLiveWebSearch(ai, query);
      if (result.sources.length > 0 && onSources) {
        onSources(result.sources);
      }
      return {
        answer: result.answer,
        sources: result.sources.map((s) => s.title),
      };
    }

    case "getNewsHeadlines": {
      const topic = typeof args.topic === "string" ? args.topic : "";
      const headlines = await fetchNewsHeadlines(topic, 5);
      if (headlines.length > 0 && onSources) {
        onSources(headlines.slice(0, 4).map((h) => ({ title: h.source, url: h.url })));
      }
      return {
        topic: topic || "Top headlines",
        headlines: headlines.map((h) => ({ title: h.title, source: h.source })),
      };
    }

    case "getWeather": {
      const city = typeof args.city === "string" ? args.city : "";
      return { ...(await fetchWeather(city)) };
    }

    case "getCurrentTime": {
      const tz = typeof args.timezone === "string" ? args.timezone : "UTC";
      return { ...formatCurrentTime(tz) };
    }

    case "calculate": {
      const expression = typeof args.expression === "string" ? args.expression : "";
      const result = safeEvaluateMath(expression);
      return { expression, result };
    }

    case "convertCurrency": {
      const amount = typeof args.amount === "number" ? args.amount : Number(args.amount);
      const from = typeof args.from === "string" ? args.from : "USD";
      const to = typeof args.to === "string" ? args.to : "EUR";
      return { ...(await convertCurrency(amount, from, to)) };
    }

    case "readWebPage": {
      const url = typeof args.url === "string" ? args.url : "";
      const page = await readWebPage(url);
      if (onSources) {
        try {
          onSources([{ title: new URL(page.url).hostname.replace(/^www\./, ""), url: page.url }]);
        } catch {
          // Ignore malformed host display.
        }
      }
      return { url: page.url, content: page.content };
    }

    case "manageNotes": {
      const action = typeof args.action === "string" ? args.action : "list";
      const text = typeof args.text === "string" ? args.text : undefined;
      const id =
        typeof args.id === "number"
          ? args.id
          : typeof args.id === "string"
            ? Number(args.id)
            : undefined;
      return { ...noteManager.execute(action, text, Number.isFinite(id) ? id : undefined) };
    }

    default:
      return { error: `Unknown tool: ${name}` };
  }
}
