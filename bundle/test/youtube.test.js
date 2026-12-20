import { test } from "node:test";
import assert from "node:assert/strict";
import { readLength, readPublished, readOembed, readWatchPage } from "../server/youtube.js";
import { Failure } from "../server/failure.js";
import { ID, LINK, OEMBED, WATCH, flow } from "./flow.js";

const tag = (prop, value) => `<meta itemprop="${prop}" content="${value}">`;

test("absorb-addon-v1 S-16: the length is the duration's hours, minutes and seconds in whole seconds; 0 or unreadable is unknown", () => {
  const rows = [
    [WATCH, 3218],
    [tag("duration", "PT1H2M3S"), 3723],
    [tag("duration", "PT45S"), 45],
    [tag("duration", "PT10M"), 600],
    [tag("duration", "PT2H"), 7200],
    [tag("duration", "PT0S"), null],
    [tag("duration", "PT"), null],
    [tag("duration", "PT1.5S"), null],
    [tag("duration", "P1DT1S"), null],
    [tag("duration", "nonsense"), null],
    ["<html>no tag</html>", null],
  ];
  for (const [page, seconds] of rows) assert.equal(readLength(page), seconds, page);
});

test("absorb-addon-v1 S-16: the date is the first 10 characters of datePublished when they are yyyy-mm-dd, with no time zone applied", () => {
  const rows = [
    [WATCH, "2024-07-25"],
    [tag("datePublished", "2024-12-31T23:59:59-08:00"), "2024-12-31"],
    [tag("datePublished", "2024-07-25"), "2024-07-25"],
    [tag("datePublished", "2024-7-25T00:00:00"), null],
    [tag("datePublished", "July 2024"), null],
    ["<html>no tag</html>", null],
  ];
  for (const [page, date] of rows) assert.equal(readPublished(page), date, page);
});

test("absorb-addon-v1 AC-9: oEmbed gives the title and the author of the live capture; its request names the canonical link", async () => {
  await flow(async (ctx) => {
    ctx.youtube.queue("GET", "/oembed", { body: OEMBED });
    const r = await readOembed(ctx.config(), LINK, "https://youtu.be/" + ID);
    assert.deepEqual(r, { title: "System Design Concepts Course and Interview Prep", author: "freeCodeCamp.org" });
    assert.deepEqual(ctx.youtube.requests[0].query, { url: LINK, format: "json" });
  });
});

test("absorb-addon-v1 S-16: an oEmbed request that gets no answer within its limit fails at step source", async () => {
  await flow(async (ctx) => {
    ctx.youtube.queue("GET", "/oembed", { delayMs: 1500, body: OEMBED });
    await assert.rejects(readOembed(ctx.config(), LINK, LINK), (e) => e instanceof Failure && e.step === "source" && e.detail.includes(LINK));
  });
});

test("absorb-addon-v1 S-16: a watch page that gets no answer within its limit, or loses its connection, leaves length and date unknown", async () => {
  for (const answer of [{ delayMs: 1500, body: WATCH }, { drop: true }]) {
    await flow(async (ctx) => {
      ctx.youtube.queue("GET", "/watch", answer);
      assert.deepEqual(await readWatchPage(ctx.config(), ID), { lengthSeconds: null, published: null });
    });
  }
});
