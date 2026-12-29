import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const sources = [
  { name: "Lab", tier: "T1", kind: "research", url: "https://example.org/rss" },
  { name: "Forum", tier: "T1.5", kind: "platform", url: "https://example.org/atom" },
  { name: "Bulletin", tier: "T2", kind: "official", url: "https://example.org/news" }
];

const feeds = [
  `<rss><channel>
    <item><title>Atlas model launch</title><link>https://example.org/atlas</link>
      <description><![CDATA[<b>New</b> version]]></description></item>
    <item><title>Notes</title><link>https://example.org/notes</link>
      <pubDate>Mon, 01 Jan 2024 00:00:00 GMT</pubDate></item>
  </channel></rss>`,
  `<feed>
    <entry><title>Weekly brief</title><updated>2026-01-08T00:00:00Z</updated>
      <link rel="self" href="https://example.org/self"/>
      <link rel="alternate" href="https://example.org/weekly"/></entry>
    <entry><title>Old brief</title><updated>2026-01-07T00:00:00Z</updated>
      <link href="https://example.org/old"/></entry>
  </feed>`,
  `<rss><channel>
    <item><title>Launch: Atlas Model</title><link>https://example.org/other</link></item>
    <item><title>Another headline</title><link>https://example.org/atlas</link></item>
    <item><title>First quarterly bulletin</title><link>https://example.org/first</link></item>
    <item><title>Second quarterly bulletin</title><link>https://example.org/second</link>
      <pubDate>Fri, 09 Jan 2026 00:00:00 GMT</pubDate></item>
  </channel></rss>`
];

test("generate the news digest from offline RSS and Atom feeds", async (t) => {
  const cwd = process.cwd();
  const dir = await mkdtemp(join(tmpdir(), "ai-hot-"));
  t.after(async () => {
    process.chdir(cwd);
    await rm(dir, { recursive: true, force: true });
  });
  process.chdir(dir);
  await writeFile("sources.json", JSON.stringify(sources));
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-01-10T00:00:00Z") });
  t.mock.method(globalThis, "fetch", async (url) => {
    const index = sources.findIndex((source) => source.url === url);
    assert.notEqual(index, -1);
    return new Response(feeds[index]);
  });

  await import("../scripts/update-news.mjs");
  const { items, errors, curated, digestSections } = JSON.parse(await readFile("data/news.json", "utf8"));
  assert.deepEqual(errors, []);
  const item = (slug) => items.find(({ url }) => url === `https://example.org/${slug}`);

  await t.test("clean RSS markup and select the alternate Atom link", () => {
    assert.equal(item("atlas").summary, "New version");
    assert.equal(item("weekly").publishedAt, "2026-01-08T00:00:00.000Z");
    assert.equal(item("self"), undefined);
  });

  await t.test("drop duplicate URLs but keep other coverage of the same headline", () => {
    assert.equal(items.length, 6);
    assert.equal(item("atlas").source, "Lab");
    assert.deepEqual(item("atlas").related.map(({ url }) => url), ["https://example.org/other"]);
  });

  await t.test("model takes precedence over product for a model launch", () => {
    assert.equal(item("atlas").category, "model");
    const models = digestSections.find(({ category }) => category === "model");
    assert.deepEqual(models.items, [item("atlas")]);
  });

  await t.test("include the tier thresholds and exclude lower scores", () => {
    for (const [slug, score, included] of [
      ["notes", 63, true],
      ["weekly", 68, true],
      ["old", 65, false],
      ["first", 74, true],
      ["second", 71, false]
    ]) {
      const entry = item(slug);
      assert.equal(entry.score, score, slug);
      assert.equal(curated.some(({ id }) => id === entry.id), included, slug);
    }
  });
});
