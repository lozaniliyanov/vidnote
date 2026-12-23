import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { look } from "../server/look.js";
import { Failure, failureText } from "../server/failure.js";
import { FILE_URI, INTERACTIONS, KEY, LINK, LOOK_PROMPT, answer, flow } from "./flow.js";

const noop = () => {};
const QUESTION = "What is written on the whiteboard?";
const DESCRIPTION = "0:12 A whiteboard reads: load balancer.";

async function failed(promise) {
  try {
    await promise;
  } catch (error) {
    if (!(error instanceof Failure)) throw error;
    return { step: error.step, detail: error.detail, text: failureText("look", error) };
  }
  assert.fail("the call did not fail");
}

test("a look with a range carries the offsets as strings and no fps, and the question follows the prompt", async () => {
  await flow(async (ctx) => {
    ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-a", DESCRIPTION));
    await look(ctx.config(), { source: LINK, question: QUESTION, from: 60, to: 120 }, noop);
    const [body] = ctx.sent();
    assert.deepEqual(body.input, [
      { type: "text", text: `${LOOK_PROMPT}\n## Question\n\n${QUESTION}\n` },
      { type: "video", uri: LINK, processing: { type: "static", start_offset: "60s", end_offset: "120s" } },
    ]);
    // look needs no title, and a range needs no length.
    assert.equal(ctx.youtube.requests.length, 0);
  });
});

test("with no question the text is the prompt alone", async () => {
  await flow(async (ctx) => {
    ctx.youtube.queue("GET", "/watch", { status: 404, body: "" });
    ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-a", DESCRIPTION));
    await look(ctx.config(), { source: LINK }, noop);
    assert.deepEqual(ctx.sent()[0].input, [
      { type: "text", text: LOOK_PROMPT },
      { type: "video", uri: LINK },
    ]);
  });
});

test("a range on a file is refused at step source with no request", async () => {
  await flow(async (ctx) => {
    const f = await failed(look(ctx.config(), { source: ctx.videoFile(), from: 1, to: 2 }, noop));
    assert.equal(f.step, "source");
    assert.match(f.detail, /a range works on a link only/);
    assert.equal(ctx.gemini.requests.length + ctx.youtube.requests.length, 0);
  });
});

test("a look with no range reads the length from the watch page only, and a link of 600 s carries fps", async () => {
  await flow(async (ctx) => {
    ctx.youtube.queue("GET", "/watch", { body: '<meta itemprop="duration" content="PT10M0S">' });
    ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-a", DESCRIPTION));
    await look(ctx.config(), { source: LINK }, noop);
    assert.deepEqual(ctx.sent()[0].input[1], { type: "video", uri: LINK, processing: { type: "static", fps: 0.25 } });
    assert.deepEqual(
      ctx.youtube.requests.map((q) => q.path),
      ["/watch"],
    );
  });
});

test("a look whose answer counts no video token fails at step check and names the model", async () => {
  await flow(async (ctx) => {
    ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-a", DESCRIPTION, { video: false }));
    const f = await failed(look(ctx.config(), { source: LINK, from: 0, to: 5 }, noop));
    assert.equal(f.step, "check");
    assert.match(f.detail, /gemini-a/);
  });
});

test("look returns description, model and attempts, makes no notes folder, logs no question or description", async () => {
  await flow(async (ctx) => {
    ctx.queueUpload();
    ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-a", DESCRIPTION));
    const r = await look(ctx.config(), { source: ctx.videoFile(), question: QUESTION }, noop);
    assert.deepEqual(r, {
      description: DESCRIPTION,
      model: "gemini-a",
      attempts: [{ model: "gemini-a", result: "answered", seconds: 0 }],
    });
    assert.deepEqual(ctx.sent()[0].input[1], {
      type: "video",
      uri: FILE_URI,
      mime_type: "video/mp4",
      resolution: "high",
    });
    assert.equal(existsSync(ctx.folder), false);
    assert.ok(ctx.logs.length > 0);
    for (const line of ctx.logs) {
      assert.ok(!line.includes(QUESTION) && !line.includes("whiteboard"), line);
      assert.ok(!line.includes(DESCRIPTION) && !line.includes("load balancer"), line);
    }
  });
});

test("the user's key in an answer of look comes back masked", async () => {
  await flow(async (ctx) => {
    ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-a", `You asked about ${KEY}.`));
    const r = await look(ctx.config(), { source: LINK, question: `Is ${KEY} shown?`, from: 0, to: 5 }, noop);
    assert.equal(r.description, "You asked about ***.");
  });
});

test("a look that a later model answers returns the record of each attempt, with no text of the provider's answer; order picks who is asked first", async () => {
  const secret = "the provider says something private";
  await flow(async (ctx) => {
    ctx.gemini.queue("POST", INTERACTIONS, {
      status: 429,
      body: { error: { code: "too_many_requests", message: `${secret} per day` } },
    });
    ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-b", DESCRIPTION));
    const r = await look(ctx.config(), { source: LINK, from: 0, to: 5 }, noop);
    assert.deepEqual(r.attempts, [
      { model: "gemini-a", result: "the daily count is spent", seconds: 0 },
      { model: "gemini-b", result: "answered", seconds: 0 },
    ]);
    assert.equal(r.model, "gemini-b");
    for (const text of [JSON.stringify(r), ...ctx.logs]) assert.ok(!text.includes(secret), text);

    ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-b", DESCRIPTION));
    await look(ctx.config(), { source: LINK, from: 0, to: 5, order: "plenty" }, noop);
    assert.equal(ctx.sent().at(-1).model, "gemini-b");
  });
});

test("look asks in the plenty order when plenty_first is on, and a model past the attempt limit gives way", async () => {
  await flow(async (ctx) => {
    const { limits } = ctx.config();
    ctx.gemini.queue("POST", INTERACTIONS, { delayMs: 60_000, body: "" });
    ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-a", DESCRIPTION));
    const config = ctx.config({ plentyFirst: true, limits: { ...limits, attemptMs: 300 } });
    const r = await look(config, { source: LINK, from: 0, to: 5 }, noop);
    assert.deepEqual(
      r.attempts.map((a) => [a.model, a.result]),
      [
        ["gemini-b", "too slow"],
        ["gemini-a", "answered"],
      ],
    );
  });
});

test("a failed look names models and statuses only, with no text of the provider's answer", async () => {
  const secret = "the provider says something private";
  await flow(async (ctx) => {
    ctx.gemini.queue("POST", INTERACTIONS, {
      status: 429,
      body: { error: { code: "too_many_requests", message: `${secret} per day` } },
    });
    ctx.gemini.queue("POST", INTERACTIONS, {
      status: 503,
      body: { error: { code: "service_unavailable", message: secret } },
    });
    const all = await failed(look(ctx.config(), { source: LINK, from: 0, to: 5 }, noop));
    assert.equal(all.step, "gemini");
    assert.match(all.text, /gemini-a: the daily count is spent; gemini-b: busy/);

    ctx.gemini.queue("POST", INTERACTIONS, {
      status: 400,
      body: { error: { code: "invalid_request", message: secret } },
    });
    const one = await failed(look(ctx.config(), { source: LINK, from: 0, to: 5 }, noop));
    assert.equal(one.step, "gemini");
    assert.match(one.text, /gemini-a: 400 invalid_request/);
    for (const text of [all.text, one.text, ...ctx.logs]) assert.ok(!text.includes(secret), text);
  });
});
