import test from "node:test";
import assert from "node:assert/strict";
import {
  describeWeatherCode,
  extractUrlCitations,
  formatCurrentTime,
  toolNameToKind,
} from "./live-tools";

test("describeWeatherCode returns readable conditions", () => {
  assert.equal(describeWeatherCode(0), "clear skies");
  assert.equal(describeWeatherCode(63), "rain");
  assert.equal(describeWeatherCode(95), "thunderstorms");
  assert.equal(describeWeatherCode(999), "mixed conditions");
});

test("formatCurrentTime handles valid and invalid timezones safely", () => {
  const fixed = new Date("2026-12-25T15:30:00.000Z");
  const utc = formatCurrentTime("UTC", fixed);
  assert.equal(utc.timezone, "UTC");
  assert.match(utc.formattedTime, /3:30\s*PM/i);

  const fallback = formatCurrentTime("Invalid/Zone", fixed);
  assert.equal(fallback.timezone, "UTC");
});

test("extractUrlCitations deduplicates valid http links and caps at 4", () => {
  const mockSteps = [
    {
      type: "model_output",
      content: [
        {
          type: "text",
          text: "Summary",
          annotations: [
            { type: "url_citation", url: "https://example.com/a", title: "Example A" },
            { type: "url_citation", url: "https://example.com/a", title: "Duplicate A" },
            { type: "url_citation", url: "https://www.news.test/b" },
            { type: "url_citation", url: "javascript:alert(1)", title: "Unsafe" },
            { type: "url_citation", url: "https://c.test/c", title: "C" },
            { type: "url_citation", url: "https://d.test/d", title: "D" },
            { type: "url_citation", url: "https://e.test/e", title: "E" },
          ],
        },
      ],
    },
  ];
  const citations = extractUrlCitations(mockSteps);
  assert.equal(citations.length, 4);
  assert.equal(citations[0].title, "Example A");
  assert.equal(citations[1].title, "news.test");
});

test("toolNameToKind maps known tools", () => {
  assert.equal(toolNameToKind("searchWeb"), "search");
  assert.equal(toolNameToKind("getWeather"), "weather");
  assert.equal(toolNameToKind("getCurrentTime"), "time");
  assert.equal(toolNameToKind("unknown"), null);
});
