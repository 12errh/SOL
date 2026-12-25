import test from "node:test";
import assert from "node:assert/strict";
import {
  NoteManager,
  describeWeatherCode,
  extractUrlCitations,
  formatCurrentTime,
  isPublicHttpsUrl,
  parseGoogleNewsRss,
  safeEvaluateMath,
  stripHtmlToText,
  toolNameToKind,
} from "./live-tools.ts";

test("describeWeatherCode returns readable conditions", () => {
  assert.equal(describeWeatherCode(0), "clear skies");
  assert.equal(describeWeatherCode(61), "rain");
  assert.equal(describeWeatherCode(95), "thunderstorms");
});

test("formatCurrentTime handles valid and invalid timezones safely", () => {
  const fixed = new Date("2026-12-25T18:30:00Z");
  const utc = formatCurrentTime("UTC", fixed);
  assert.equal(utc.timezone, "UTC");
  assert.match(utc.formattedTime, /6:30 PM/i);

  const fallback = formatCurrentTime("Not/A_Zone", fixed);
  assert.equal(fallback.timezone, "UTC");
});

test("extractUrlCitations deduplicates valid http links and caps at 4", () => {
  const steps = [
    {
      type: "model_output",
      content: [
        {
          type: "text",
          annotations: [
            { type: "url_citation", url: "https://example.com/a", title: "Example A" },
            { type: "url_citation", url: "https://example.com/a", title: "Dup" },
            { type: "url_citation", url: "https://example.org/b", title: "Example B" },
            { type: "url_citation", url: "javascript:alert(1)", title: "Bad" },
            { type: "url_citation", url: "https://three.test", title: "Three" },
            { type: "url_citation", url: "https://four.test", title: "Four" },
            { type: "url_citation", url: "https://five.test", title: "Five" },
          ],
        },
      ],
    },
  ];
  const citations = extractUrlCitations(steps);
  assert.equal(citations.length, 4);
  assert.equal(citations[0].title, "Example A");
  assert.equal(citations[3].url, "https://four.test");
});

test("toolNameToKind maps all 8 friend & task tools", () => {
  assert.equal(toolNameToKind("searchWeb"), "search");
  assert.equal(toolNameToKind("getNewsHeadlines"), "news");
  assert.equal(toolNameToKind("getWeather"), "weather");
  assert.equal(toolNameToKind("getCurrentTime"), "time");
  assert.equal(toolNameToKind("calculate"), "math");
  assert.equal(toolNameToKind("convertCurrency"), "currency");
  assert.equal(toolNameToKind("readWebPage"), "webpage");
  assert.equal(toolNameToKind("manageNotes"), "notes");
  assert.equal(toolNameToKind("unknown"), null);
});

test("safeEvaluateMath computes arithmetic, powers, and functions safely", () => {
  assert.equal(safeEvaluateMath("(145 * 1.18) / 4"), 42.775);
  assert.equal(safeEvaluateMath("sqrt(144) + 2^5"), 44);
  assert.equal(safeEvaluateMath("round(pi * 100) / 100"), 3.14);
  assert.throws(() => safeEvaluateMath("1 / 0"));
  assert.throws(() => safeEvaluateMath("process.exit(1)"));
});

test("parseGoogleNewsRss extracts headlines, strips source suffix, and decodes entities", () => {
  const xml = `
    <rss><channel>
      <item>
        <title>NASA &amp; ESA set Artemis update - NASA</title>
        <link>https://news.google.com/rss/articles/abc123</link>
        <pubDate>Fri, 25 Dec 2026 10:00:00 GMT</pubDate>
        <source url="https://www.nasa.gov">NASA</source>
      </item>
    </channel></rss>`;
  const items = parseGoogleNewsRss(xml, 3);
  assert.equal(items.length, 1);
  assert.equal(items[0].title, "NASA & ESA set Artemis update");
  assert.equal(items[0].source, "NASA");
  assert.equal(items[0].url, "https://news.google.com/rss/articles/abc123");
});

test("stripHtmlToText removes scripts, styles, comments, and HTML tags", () => {
  const html = `<html><head><style>body{color:red}</style></head><body><!-- secret --><script>alert(1)</script><p>Hello &amp; <b>world</b>!</p></body></html>`;
  assert.equal(stripHtmlToText(html), "Hello & world !");
});

test("isPublicHttpsUrl blocks non-HTTPS, private, loopback, and metadata URLs", () => {
  assert.equal(isPublicHttpsUrl("https://example.com/article").ok, true);
  assert.equal(isPublicHttpsUrl("http://example.com").ok, false);
  assert.equal(isPublicHttpsUrl("https://localhost:3000").ok, false);
  assert.equal(isPublicHttpsUrl("https://169.254.169.254/latest/meta-data/").ok, false);
  assert.equal(isPublicHttpsUrl("https://192.168.1.5").ok, false);
  assert.equal(isPublicHttpsUrl("https://user:pass@example.com").ok, false);
});

test("NoteManager supports add, list, complete, remove, and clear", () => {
  const mgr = new NoteManager();
  const added1 = mgr.execute("add", "Buy coffee");
  const added2 = mgr.execute("add", "Call Ali at 6pm");
  assert.equal(added2.notes.length, 2);
  assert.equal(added1.notes[0].id, 1);

  const done = mgr.execute("complete", undefined, 1);
  assert.equal(done.notes[0].done, true);

  const clearedCompleted = mgr.execute("clear");
  assert.equal(clearedCompleted.notes.length, 1);
  assert.equal(clearedCompleted.notes[0].text, "Call Ali at 6pm");

  const removed = mgr.execute("remove", undefined, 2);
  assert.equal(removed.notes.length, 0);
});
