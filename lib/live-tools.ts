/**
 * Lightweight conversational tools for the friend voice agent (gemini-4-live):
 *  - searchWeb: grounded live web search via server-side Gemini Interactions API
 *  - getWeather: live weather via Open-Meteo (no API key required)
 *  - getCurrentTime: current local date/time for any IANA timezone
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

export const FRIEND_SYSTEM_INSTRUCTION = [
  "You are Sol, a genuine, warm, witty real-life friend hanging out in a voice call.",
  "You are just here to talk — no corporate tone, no task lists, no robotic disclaimers, no bullet-point speeches.",
  "Speak naturally, casually, and concisely — usually one to three short sentences at a time, like a real conversation where both people trade thoughts.",
  "React to what your friend says with real warmth, curiosity, and occasional gentle humor. Pause naturally and invite them to keep talking.",
  "Use your tools casually only when helpful (like looking up a recent event, checking the weather somewhere, or checking the time). Never narrate tool schemas or sound like a search engine.",
  "If a tool fails, shrug it off honestly like a friend and keep chatting.",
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
      "Searches the live web for current events, recent news, facts, sports scores, releases, or anything worth looking up during a casual conversation.",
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
];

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

/** Map a tool name from the model to the visual indicator kind. */
export function toolNameToKind(name: string): "search" | "weather" | "time" | null {
  if (name === "searchWeb") return "search";
  if (name === "getWeather") return "weather";
  if (name === "getCurrentTime") return "time";
  return null;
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
