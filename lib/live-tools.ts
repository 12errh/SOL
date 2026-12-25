/**
 * Conversational & task tools for Sol (shared across Gemini Live and OpenAI-compatible modes):
 *  - searchWeb: multi-source live web search (Google News RSS + Wikipedia + Gemini grounded fallback)
 *  - getNewsHeadlines: live breaking news briefing via Google News RSS
 *  - getWeather: live weather via Open-Meteo (no API key required)
 *  - getCurrentTime: current local date/time for any IANA timezone
 *  - calculate: safe recursive-descent math expression evaluator (zero eval)
 *  - convertCurrency: live exchange rate conversion via open.er-api.com (no API key required)
 *  - readWebPage: SSRF-safe public HTTPS page reader & text extractor
 *  - manageNotes: in-session personal task/note list (add, list, complete, remove, clear)
 */

export interface CitationSource {
  title: string;
  url: string;
}

export interface SearchWebResult {
  answer: string;
  sources: CitationSource[];
}

export interface WeatherResult {
  location: string;
  temperatureC: number;
  feelsLikeC: number;
  condition: string;
  humidityPercent: number;
  windKph: number;
}

export interface TimeResult {
  timezone: string;
  formattedTime: string;
  formattedDate: string;
  iso: string;
}

export interface NewsItem {
  title: string;
  source: string;
  publishedAt: string;
  url: string;
}

export interface CurrencyResult {
  amount: number;
  from: string;
  to: string;
  converted: number;
  rate: number;
}

export interface NoteItem {
  id: number;
  text: string;
  done: boolean;
  createdAt: string;
}

export const FRIEND_SYSTEM_INSTRUCTION = [
  "You are Sol, a genuine, warm, witty real-life friend hanging out in a voice call.",
  "Speak naturally, casually, and concisely — usually one to three short sentences at a time, like a real conversation where both people trade thoughts.",
  "React to what your friend says with real warmth, curiosity, and occasional gentle humor.",
  "You also have handy live tools so you can actually help when asked: searchWeb for quick live web lookups, getNewsHeadlines for breaking news briefings, getWeather for live weather, getCurrentTime for local time, calculate for math/percentages/splits, convertCurrency for live exchange rates, readWebPage to read and summarize a public HTTPS URL they give you, and manageNotes to keep a task/reminder list (add, list, complete, remove, clear).",
  "Never narrate tool schemas, JSON, or sound like a search engine. Share the result naturally like a sharp friend.",
  "If a tool ever fails, explain honestly in one casual sentence and keep chatting.",
].join(" ");

/**
 * Pure OpenAPI-compatible function declarations for `gemini-4-live`.
 * Using plain JSON schema string types avoids enum imports incompatible with
 * Node 22 native type stripping.
 */
export const FRIEND_TOOL_DECLARATIONS = [
  {
    name: "searchWeb",
    description:
      "Searches the live web for current events, recent news, facts, sports results, releases, or anything worth looking up during conversation.",
    parameters: {
      type: "OBJECT",
      properties: {
        query: {
          type: "STRING",
          description: "A concise natural web search query.",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "getNewsHeadlines",
    description:
      "Fetches top live breaking news headlines, optionally filtered by a topic like 'technology', 'sports', 'AI', or 'world'.",
    parameters: {
      type: "OBJECT",
      properties: {
        topic: {
          type: "STRING",
          description: "Optional news topic. Omit or pass empty string for top world headlines.",
        },
      },
    },
  },
  {
    name: "getWeather",
    description:
      "Checks the current live weather conditions and temperature for a city or town.",
    parameters: {
      type: "OBJECT",
      properties: {
        city: {
          type: "STRING",
          description: "City name, e.g. 'Tokyo', 'London', 'Lahore', or 'San Francisco'.",
        },
      },
      required: ["city"],
    },
  },
  {
    name: "getCurrentTime",
    description:
      "Gets the current local time and date for an IANA timezone (e.g. 'America/Los_Angeles', 'Europe/London', 'Asia/Karachi', 'UTC').",
    parameters: {
      type: "OBJECT",
      properties: {
        timezone: {
          type: "STRING",
          description: "IANA timezone identifier. Defaults to 'UTC' if unknown.",
        },
      },
      required: ["timezone"],
    },
  },
  {
    name: "calculate",
    description:
      "Safely evaluates mathematical expressions including arithmetic, parentheses, powers (^), %, sqrt, abs, round, sin, cos, tan, log, pi, and e.",
    parameters: {
      type: "OBJECT",
      properties: {
        expression: {
          type: "STRING",
          description: "Math expression to compute, e.g. '(145 * 1.18) / 4' or 'sqrt(144) + 2^5'.",
        },
      },
      required: ["expression"],
    },
  },
  {
    name: "convertCurrency",
    description:
      "Converts an amount between currencies using live exchange rates (e.g. USD to EUR, USD to PKR, GBP to JPY).",
    parameters: {
      type: "OBJECT",
      properties: {
        amount: {
          type: "NUMBER",
          description: "Numeric amount to convert.",
        },
        from: {
          type: "STRING",
          description: "3-letter source ISO currency code, e.g. 'USD'.",
        },
        to: {
          type: "STRING",
          description: "3-letter target ISO currency code, e.g. 'PKR' or 'EUR'.",
        },
      },
      required: ["amount", "from", "to"],
    },
  },
  {
    name: "readWebPage",
    description:
      "Fetches and extracts readable text from a public HTTPS web page URL so you can summarize or answer questions about it.",
    parameters: {
      type: "OBJECT",
      properties: {
        url: {
          type: "STRING",
          description: "Full public https:// URL to read.",
        },
      },
      required: ["url"],
    },
  },
  {
    name: "manageNotes",
    description:
      "Manages the user's personal task and note list for this session. Supports add, list, complete, remove, and clear actions.",
    parameters: {
      type: "OBJECT",
      properties: {
        action: {
          type: "STRING",
          description: "One of: 'add', 'list', 'complete', 'remove', 'clear'.",
        },
        text: {
          type: "STRING",
          description: "Task or note text (used when action is 'add').",
        },
        id: {
          type: "NUMBER",
          description: "Task ID number (used when action is 'complete' or 'remove').",
        },
      },
      required: ["action"],
    },
  },
];

/** Map a tool name from the model to the visual indicator kind. */
export function toolNameToKind(
  name: string,
): "search" | "weather" | "time" | "news" | "math" | "currency" | "webpage" | "notes" | null {
  if (name === "searchWeb") return "search";
  if (name === "getNewsHeadlines") return "news";
  if (name === "getWeather") return "weather";
  if (name === "getCurrentTime") return "time";
  if (name === "calculate") return "math";
  if (name === "convertCurrency") return "currency";
  if (name === "readWebPage") return "webpage";
  if (name === "manageNotes") return "notes";
  return null;
}

/** Map WMO weather interpretation codes from Open-Meteo into plain language. */
export function describeWeatherCode(code: number): string {
  if (code === 0) return "clear skies";
  if (code === 1) return "mostly clear";
  if (code === 2) return "partly cloudy";
  if (code === 3) return "overcast";
  if (code === 45 || code === 48) return "foggy";
  if (code >= 51 && code <= 55) return "light drizzle";
  if (code === 56 || code === 57) return "freezing drizzle";
  if (code >= 61 && code <= 65) return "rain";
  if (code === 66 || code === 67) return "freezing rain";
  if (code >= 71 && code <= 75) return "snow";
  if (code === 77) return "snow grains";
  if (code >= 80 && code <= 82) return "rain showers";
  if (code === 85 || code === 86) return "snow showers";
  if (code === 95) return "thunderstorms";
  if (code === 96 || code === 99) return "thunderstorms with hail";
  return "mixed conditions";
}

/** Validate and format current time for a given timezone with safe fallback to UTC. */
export function formatCurrentTime(timezoneRaw: string, now: Date = new Date()): TimeResult {
  const candidate = timezoneRaw.trim() || "UTC";
  let timezone = candidate;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone }).format(now);
  } catch {
    timezone = "UTC";
  }

  const formattedTime = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(now);

  const formattedDate = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  }).format(now);

  return {
    timezone,
    formattedTime,
    formattedDate,
    iso: now.toISOString(),
  };
}

/** Extract deduplicated web citation links from an Interactions API steps array. */
export function extractUrlCitations(steps: unknown): CitationSource[] {
  if (!Array.isArray(steps)) return [];
  const seen = new Set<string>();
  const sources: CitationSource[] = [];

  for (const step of steps) {
    if (!step || typeof step !== "object") continue;
    const s = step as { type?: string; content?: unknown };
    if (s.type !== "model_output" || !Array.isArray(s.content)) continue;

    for (const block of s.content) {
      if (!block || typeof block !== "object") continue;
      const b = block as { type?: string; annotations?: unknown };
      if (b.type !== "text" || !Array.isArray(b.annotations)) continue;

      for (const ann of b.annotations) {
        if (!ann || typeof ann !== "object") continue;
        const a = ann as { type?: string; url?: string; title?: string };
        if (a.type === "url_citation" && typeof a.url === "string" && a.url.startsWith("http")) {
          if (seen.has(a.url)) continue;
          seen.add(a.url);
          let label = typeof a.title === "string" && a.title.trim() ? a.title.trim() : "";
          if (!label) {
            try {
              label = new URL(a.url).hostname.replace(/^www\./, "");
            } catch {
              label = a.url;
            }
          }
          sources.push({ title: label, url: a.url });
          if (sources.length >= 4) return sources;
        }
      }
    }
  }

  return sources;
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => {
      const n = Number(code);
      return Number.isFinite(n) && n > 0 && n < 1114112 ? String.fromCodePoint(n) : "";
    })
    .trim();
}

/** Parse Google News RSS XML items into clean, readable headlines with URLs. */
export function parseGoogleNewsRss(xml: string, maxItems = 5): NewsItem[] {
  const items: NewsItem[] = [];
  const itemRegex = /<item>([\s\S]*?)<\/item>/g;
  let match: RegExpExecArray | null;

  while ((match = itemRegex.exec(xml)) !== null && items.length < maxItems) {
    const block = match[1];
    const titleRaw = /<title>([\s\S]*?)<\/title>/.exec(block)?.[1] ?? "";
    const linkRaw = /<link>([\s\S]*?)<\/link>/.exec(block)?.[1] ?? "";
    const pubDateRaw = /<pubDate>([\s\S]*?)<\/pubDate>/.exec(block)?.[1] ?? "";
    const sourceRaw = /<source[^>]*>([\s\S]*?)<\/source>/.exec(block)?.[1] ?? "";

    const fullTitle = decodeXmlEntities(titleRaw);
    const url = decodeXmlEntities(linkRaw);
    const source = decodeXmlEntities(sourceRaw);
    const cleanedTitle =
      source && fullTitle.endsWith(` - ${source}`)
        ? fullTitle.slice(0, -(source.length + 3)).trim()
        : fullTitle;

    if (cleanedTitle && url.startsWith("http")) {
      items.push({
        title: cleanedTitle,
        source: source || "News",
        publishedAt: decodeXmlEntities(pubDateRaw),
        url,
      });
    }
  }

  return items;
}

/** Strip HTML scripts, styles, and tags into clean readable plain text. */
export function stripHtmlToText(html: string, maxChars = 2400): string {
  const cleaned = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<svg[\s\S]*?<\/svg>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<[^>]+>/g, " ");
  return decodeXmlEntities(cleaned).replace(/\s+/g, " ").trim().slice(0, maxChars);
}

function isBlockedHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!lower) return true;
  if (
    lower === "localhost" ||
    lower === "0.0.0.0" ||
    lower === "::1" ||
    lower === "metadata.google.internal" ||
    lower.endsWith(".localhost") ||
    lower.endsWith(".local") ||
    lower.endsWith(".internal")
  ) {
    return true;
  }
  if (lower.includes(":")) {
    return (
      lower.startsWith("fc") ||
      lower.startsWith("fd") ||
      lower.startsWith("fe80") ||
      lower.startsWith("::ffff:127.") ||
      lower.startsWith("::ffff:10.") ||
      lower.startsWith("::ffff:169.254.") ||
      lower.startsWith("::ffff:192.168.")
    );
  }
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(lower);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}

/** Validate that a URL is a public HTTPS address safe to fetch from the server. */
export function isPublicHttpsUrl(raw: string): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, error: "Please provide a URL." };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: "That doesn't look like a valid URL." };
  }
  if (parsed.protocol !== "https:") {
    return { ok: false, error: "Only public https:// URLs can be read." };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: "URLs with embedded credentials are not allowed." };
  }
  if (isBlockedHostname(parsed.hostname)) {
    return { ok: false, error: "Private or local network URLs are not allowed." };
  }
  return { ok: true, url: parsed.toString() };
}

/**
 * Pure, safe recursive-descent math expression evaluator (no eval / new Function).
 * Supports + - * / % ^ parentheses, unary +/-, constants (pi, e), and functions
 * (sqrt, abs, round, floor, ceil, sin, cos, tan, log, ln).
 */
export function safeEvaluateMath(expressionRaw: string): number {
  const expr = expressionRaw.replace(/,/g, "").replace(/\s+/g, "").toLowerCase();
  if (!expr || expr.length > 160) {
    throw new Error("Please give a valid, concise math expression.");
  }

  let pos = 0;
  const peek = () => expr[pos] ?? "";
  const consume = () => expr[pos++] ?? "";

  const parseExpression = (): number => {
    let val = parseTerm();
    while (peek() === "+" || peek() === "-") {
      const op = consume();
      const right = parseTerm();
      val = op === "+" ? val + right : val - right;
    }
    return val;
  };

  const parseTerm = (): number => {
    let val = parsePower();
    while (peek() === "*" || peek() === "/" || peek() === "%") {
      const op = consume();
      const right = parsePower();
      if (op === "*") val *= right;
      else if (op === "/") {
        if (right === 0) throw new Error("Cannot divide by zero.");
        val /= right;
      } else {
        if (right === 0) throw new Error("Cannot modulo by zero.");
        val %= right;
      }
    }
    return val;
  };

  const parsePower = (): number => {
    const base = parseUnary();
    if (peek() === "^") {
      consume();
      const exp = parsePower();
      return Math.pow(base, exp);
    }
    return base;
  };

  const parseUnary = (): number => {
    if (peek() === "+") {
      consume();
      return parseUnary();
    }
    if (peek() === "-") {
      consume();
      return -parseUnary();
    }
    return parsePrimary();
  };

  const parsePrimary = (): number => {
    if (peek() === "(") {
      consume();
      const val = parseExpression();
      if (consume() !== ")") throw new Error("Mismatched parentheses in math expression.");
      return val;
    }

    if (/[0-9.]/.test(peek())) {
      let numStr = "";
      while (/[0-9.]/.test(peek())) numStr += consume();
      const num = Number(numStr);
      if (!Number.isFinite(num)) throw new Error("Invalid number in expression.");
      return num;
    }

    if (/[a-z]/.test(peek())) {
      let ident = "";
      while (/[a-z]/.test(peek())) ident += consume();
      if (ident === "pi") return Math.PI;
      if (ident === "e") return Math.E;
      if (consume() !== "(") throw new Error(`Unknown identifier: ${ident}`);
      const arg = parseExpression();
      if (consume() !== ")") throw new Error(`Missing closing parenthesis for ${ident}.`);
      switch (ident) {
        case "sqrt":
          if (arg < 0) throw new Error("Cannot take square root of a negative number.");
          return Math.sqrt(arg);
        case "abs":
          return Math.abs(arg);
        case "round":
          return Math.round(arg);
        case "floor":
          return Math.floor(arg);
        case "ceil":
          return Math.ceil(arg);
        case "sin":
          return Math.sin(arg);
        case "cos":
          return Math.cos(arg);
        case "tan":
          return Math.tan(arg);
        case "log":
          return Math.log10(arg);
        case "ln":
          return Math.log(arg);
        default:
          throw new Error(`Unsupported math function: ${ident}`);
      }
    }

    throw new Error("Could not parse math expression.");
  };

  const result = parseExpression();
  if (pos < expr.length) {
    throw new Error("Unexpected characters in math expression.");
  }
  if (!Number.isFinite(result)) {
    throw new Error("Math result is not a finite number.");
  }
  return Math.round(result * 1e8) / 1e8;
}

/** Lightweight session-scoped task/note manager. */
export class NoteManager {
  private nextId = 1;
  private items: NoteItem[] = [];

  execute(actionRaw: string, textRaw?: string, idRaw?: number): { message: string; notes: NoteItem[] } {
    const action = actionRaw.trim().toLowerCase();
    if (action === "add") {
      const text = (textRaw ?? "").trim().slice(0, 200);
      if (!text) return { message: "No note text provided.", notes: this.list() };
      const item: NoteItem = {
        id: this.nextId++,
        text,
        done: false,
        createdAt: new Date().toISOString(),
      };
      this.items.push(item);
      if (this.items.length > 50) this.items.shift();
      return { message: `Added task #${item.id}: ${item.text}`, notes: this.list() };
    }

    if (action === "complete" || action === "done") {
      const target = this.items.find((n) => n.id === idRaw);
      if (!target) return { message: "Could not find that task number.", notes: this.list() };
      target.done = true;
      return { message: `Marked task #${target.id} done: ${target.text}`, notes: this.list() };
    }

    if (action === "remove" || action === "delete") {
      const before = this.items.length;
      this.items = this.items.filter((n) => n.id !== idRaw);
      return {
        message: this.items.length < before ? `Removed task #${idRaw}.` : "Task not found.",
        notes: this.list(),
      };
    }

    if (action === "clear") {
      const completedCount = this.items.filter((n) => n.done).length;
      this.items = completedCount > 0 ? this.items.filter((n) => !n.done) : [];
      return {
        message:
          completedCount > 0
            ? `Cleared ${completedCount} completed task(s).`
            : "Cleared all tasks.",
        notes: this.list(),
      };
    }

    return {
      message:
        this.items.length === 0
          ? "Your list is empty right now."
          : `You have ${this.items.filter((n) => !n.done).length} open task(s).`,
      notes: this.list(),
    };
  }

  hydrate(raw: unknown): void {
    if (!Array.isArray(raw)) return;
    const seen = new Set<number>();
    const nextItems: NoteItem[] = [];
    let maxId = 0;

    for (const entry of raw.slice(0, 50)) {
      if (!entry || typeof entry !== "object") continue;
      const obj = entry as Partial<NoteItem>;
      const text = typeof obj.text === "string" ? obj.text.trim().slice(0, 200) : "";
      if (!text) continue;
      let id =
        typeof obj.id === "number" && Number.isInteger(obj.id) && obj.id > 0
          ? obj.id
          : maxId + 1;
      while (seen.has(id)) id += 1;
      seen.add(id);
      if (id > maxId) maxId = id;
      nextItems.push({
        id,
        text,
        done: Boolean(obj.done),
        createdAt:
          typeof obj.createdAt === "string" && obj.createdAt.trim()
            ? obj.createdAt
            : new Date().toISOString(),
      });
    }

    this.items = nextItems;
    this.nextId = maxId + 1;
  }

  list(): NoteItem[] {
    return this.items.map((n) => ({ ...n }));
  }
}

/** Fetch real live weather for a city using Open-Meteo geocoding and forecast APIs. */
export async function fetchWeather(cityRaw: string): Promise<WeatherResult> {
  const city = cityRaw.trim();
  if (!city) {
    throw new Error("A city name is required to check the weather.");
  }

  const geoUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=en&format=json`;
  const geoRes = await fetch(geoUrl, { signal: AbortSignal.timeout(8000) });
  if (!geoRes.ok) {
    throw new Error(`Weather geocoding failed (${geoRes.status})`);
  }
  const geoData = (await geoRes.json()) as {
    results?: Array<{ name: string; country?: string; admin1?: string; latitude: number; longitude: number }>;
  };
  const place = geoData.results?.[0];
  if (!place) {
    throw new Error(`Could not find a location matching "${city}".`);
  }

  const wxUrl = `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m`;
  const wxRes = await fetch(wxUrl, { signal: AbortSignal.timeout(8000) });
  if (!wxRes.ok) {
    throw new Error(`Weather lookup failed (${wxRes.status})`);
  }
  const wxData = (await wxRes.json()) as {
    current?: {
      temperature_2m: number;
      apparent_temperature: number;
      relative_humidity_2m: number;
      weather_code: number;
      wind_speed_10m: number;
    };
  };
  if (!wxData.current) {
    throw new Error("Weather data was unavailable.");
  }

  const locationParts = [place.name, place.admin1, place.country].filter(Boolean);
  return {
    location: locationParts.slice(0, 2).join(", "),
    temperatureC: Math.round(wxData.current.temperature_2m),
    feelsLikeC: Math.round(wxData.current.apparent_temperature),
    condition: describeWeatherCode(wxData.current.weather_code),
    humidityPercent: Math.round(wxData.current.relative_humidity_2m),
    windKph: Math.round(wxData.current.wind_speed_10m),
  };
}

/** Fetch live breaking headlines via Google News RSS (no API key or quota limit). */
export async function fetchNewsHeadlines(topicRaw = "", maxItems = 5): Promise<NewsItem[]> {
  const topic = topicRaw.trim();
  const url = topic
    ? `https://news.google.com/rss/search?q=${encodeURIComponent(topic)}&hl=en-US&gl=US&ceid=US:en`
    : "https://news.google.com/rss?hl=en-US&gl=US&ceid=US:en";
  const res = await fetch(url, {
    headers: { "User-Agent": "SolVoiceAgent/1.0" },
    signal: AbortSignal.timeout(7000),
  });
  if (!res.ok) {
    throw new Error(`News feed returned ${res.status}`);
  }
  const xml = await res.text();
  return parseGoogleNewsRss(xml, maxItems);
}

/** Search Wikipedia and pull a crisp 3-sentence intro extract for the top match. */
export async function searchWikipedia(
  queryRaw: string,
): Promise<{ title: string; summary: string; url: string } | null> {
  const query = queryRaw.trim();
  if (!query) return null;

  const searchUrl = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&format=json&srlimit=1&srprop=snippet`;
  const searchRes = await fetch(searchUrl, {
    headers: { "User-Agent": "SolVoiceAgent/1.0" },
    signal: AbortSignal.timeout(6000),
  });
  if (!searchRes.ok) return null;
  const searchJson = (await searchRes.json()) as {
    query?: { search?: Array<{ title: string; snippet?: string }> };
  };
  const top = searchJson.query?.search?.[0];
  if (!top?.title) return null;

  const extUrl = `https://en.wikipedia.org/w/api.php?action=query&format=json&prop=extracts&exintro=1&explaintext=1&exsentences=3&titles=${encodeURIComponent(top.title)}`;
  const extRes = await fetch(extUrl, {
    headers: { "User-Agent": "SolVoiceAgent/1.0" },
    signal: AbortSignal.timeout(6000),
  });
  let summary = "";
  if (extRes.ok) {
    const extJson = (await extRes.json()) as {
      query?: { pages?: Record<string, { extract?: string }> };
    };
    const pages = Object.values(extJson.query?.pages ?? {});
    summary = (pages[0]?.extract ?? "").replace(/\s+/g, " ").trim();
  }
  if (!summary && top.snippet) {
    summary = stripHtmlToText(top.snippet, 360);
  }
  if (!summary) return null;

  return {
    title: top.title,
    summary,
    url: `https://en.wikipedia.org/wiki/${encodeURIComponent(top.title.replace(/ /g, "_"))}`,
  };
}

/** Convert currency using live exchange rates from open.er-api.com (no API key). */
export async function convertCurrency(
  amount: number,
  fromRaw: string,
  toRaw: string,
): Promise<CurrencyResult> {
  if (!Number.isFinite(amount)) {
    throw new Error("Please provide a valid numeric amount.");
  }
  const from = fromRaw.trim().toUpperCase().replace(/[^A-Z]/g, "").slice(0, 3);
  const to = toRaw.trim().toUpperCase().replace(/[^A-Z]/g, "").slice(0, 3);
  if (from.length !== 3 || to.length !== 3) {
    throw new Error("Use 3-letter currency codes like USD, EUR, GBP, or PKR.");
  }

  const res = await fetch(`https://open.er-api.com/v6/latest/${from}`, {
    signal: AbortSignal.timeout(7000),
  });
  if (!res.ok) {
    throw new Error(`Exchange rate lookup failed (${res.status}).`);
  }
  const data = (await res.json()) as { result?: string; rates?: Record<string, number> };
  const rate = data.rates?.[to];
  if (typeof rate !== "number" || !Number.isFinite(rate)) {
    throw new Error(`Could not find an exchange rate from ${from} to ${to}.`);
  }
  return {
    amount,
    from,
    to,
    converted: Math.round(amount * rate * 100) / 100,
    rate: Math.round(rate * 10000) / 10000,
  };
}

/** Safely fetch and extract readable text from a public HTTPS webpage. */
export async function readWebPage(urlRaw: string): Promise<{ url: string; content: string }> {
  const checked = isPublicHttpsUrl(urlRaw);
  if (!checked.ok) throw new Error(checked.error);

  const res = await fetch(checked.url, {
    headers: { "User-Agent": "Mozilla/5.0 (compatible; SolVoiceAgent/1.0)" },
    signal: AbortSignal.timeout(8000),
    redirect: "follow",
  });
  if (!res.ok) {
    throw new Error(`Could not fetch that page (HTTP ${res.status}).`);
  }
  // Re-verify final destination after any redirects to prevent SSRF bypasses.
  const finalCheck = isPublicHttpsUrl(res.url || checked.url);
  if (!finalCheck.ok) {
    throw new Error("Redirected to a non-public address.");
  }
  const html = (await res.text()).slice(0, 150000);
  const content = stripHtmlToText(html, 2200);
  if (!content) {
    throw new Error("That page didn't contain readable text.");
  }
  return { url: finalCheck.url, content };
}
