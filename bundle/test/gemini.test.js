import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { startFakeServer } from "./fake-server.js";
import {
  attemptRecords,
  callModels,
  listModels,
  failureText,
  nextPacificMidnight,
  noticeText,
  localTime,
} from "../server/gemini.js";

const KEY = "AIzaFakeKeyForTheTests0123456789";
const NOW = new Date("2026-12-20T10:00:00.000Z");
// The next midnight Pacific after NOW (PST, UTC-8).
const MIDNIGHT = new Date("2026-12-21T08:00:00.000Z");
const PARTS = [
  { type: "text", text: "Describe it." },
  { type: "video", uri: "https://www.youtube.com/watch?v=abcDEF_-123" },
];
const PATH = "/v1beta/interactions";

// Some fixtures hold a body only, others also the status and the headers.
function fixture(name) {
  const json = JSON.parse(readFileSync(new URL(`./fixtures/gemini/${name}`, import.meta.url), "utf8"));
  return "recorded" in json ? { status: json.status, headers: json.headers, body: json.body } : { body: json };
}

const answer = (model, text = "Ok.") => ({
  status: "completed",
  model,
  steps: [{ type: "model_output", content: [{ type: "text", text }] }],
  usage: { total_input_tokens: 1, total_output_tokens: 2, total_thought_tokens: 3 },
});
const error = (code, message) => ({ error: { code, message } });

function config(fake, logs = []) {
  return {
    key: KEY,
    geminiBaseUrl: fake.baseUrl,
    limits: { listPageMs: 1000 },
    now: () => NOW,
    log: (t) => logs.push(t),
  };
}

async function withServer(fn) {
  const fake = await startFakeServer();
  try {
    await fn(fake);
  } finally {
    await fake.close();
  }
}

function call(fake, order, { keepProviderText = true, limitMs = 1000, onAttempt = () => {}, logs } = {}) {
  return callModels(config(fake, logs), { order, parts: PARTS, limitMs, keepProviderText, onAttempt });
}

test("a completed answer gives its text, model and usage; the request carries the key in its header only", async () => {
  await withServer(async (fake) => {
    fake.queue("POST", PATH, fixture("gemini-200.json"));
    const r = await call(fake, ["gemini-a"]);
    assert.equal(r.ok, true);
    assert.equal(r.text, "Ok.");
    assert.equal(r.model, "gemini-3.5-flash-lite");
    assert.equal(r.usage.total_thought_tokens, 93);
    assert.deepEqual(r.usage.input_tokens_by_modality, [{ modality: "text", tokens: 3 }]);
    assert.deepEqual(r.attempts, []);
    const [req] = fake.requests;
    assert.equal(req.method, "POST");
    assert.equal(req.path, PATH);
    assert.deepEqual(req.query, {});
    assert.equal(req.headers["x-goog-api-key"], KEY);
    assert.match(req.headers["content-type"], /application\/json/);
    const body = JSON.parse(req.body);
    assert.deepEqual(body, { model: "gemini-a", input: PARTS, generation_config: { thinking_level: "high" } });
    // The server never changes Google's safety settings.
    assert.doesNotMatch(req.body, /safety/i);
    assert.ok(!JSON.stringify(req.query).includes(KEY));
  });
});

test("the next model is taken after each failure that moves on", async () => {
  const rows = [
    ["503", fixture("gemini-503-busy.json"), "busy"],
    ["500", { status: 500, body: error("internal", "x") }, "busy"],
    ["502", { status: 502, body: "<html>bad gateway" }, "busy"],
    ["504", { status: 504, body: "gateway" }, "busy"],
    ["a 5xx that no list names", { status: 529, body: "" }, "busy"],
    ["408", { status: 408, body: "" }, "busy"],
    ["a lost connection", { drop: true }, "busy"],
    ["404", { status: 404, ...fixture("gemini-404.json") }, "gone"],
    ["429", { status: 429, ...fixture("gemini-429-rate-limit.json") }, "limit"],
    [
      "400 recitation: Google blocked this model's answer",
      { status: 400, ...fixture("gemini-400-recitation.json") },
      "recitation",
    ],
    // One model refuses a video that the next one takes: gemma-4-31b-it on 28/12/2026.
    ["400 invalid_request", { status: 400, ...fixture("gemini-400.json") }, "rejected"],
    ["400 with no body", { status: 400, body: "" }, "rejected"],
    ["a 200 with no text", { body: { ...answer("gemini-a", "  ") } }, "item"],
    ["a 200 that is not JSON", { body: "<html>" }, "item"],
    ["a 200 with a blank model name", { body: answer(" ") }, "item"],
    ["a 200 not completed with no code", { body: { status: "incomplete", model: "gemini-a" } }, "item"],
  ];
  for (const [what, first, kind] of rows) {
    await withServer(async (fake) => {
      fake.queue("POST", PATH, first);
      fake.queue("POST", PATH, { body: answer("gemini-b") });
      const r = await call(fake, ["gemini-a", "gemini-b"], { limitMs: 5000 });
      assert.equal(r.ok, true, what);
      assert.equal(r.model, "gemini-b", what);
      assert.equal(r.attempts.length, 1, what);
      assert.equal(r.attempts[0].model, "gemini-a", what);
      assert.equal(r.attempts[0].kind, kind, what);
      assert.deepEqual(
        fake.requestsFor("POST", PATH).map((q) => JSON.parse(q.body).model),
        ["gemini-a", "gemini-b"],
        what,
      );
    });
  }
});

test("a 200 that did not complete is read by its error code, like the matching HTTP status", async () => {
  await withServer(async (fake) => {
    fake.queue("POST", PATH, {
      headers: { "retry-after": "30" },
      body: { status: "failed", error: { code: "service_unavailable", message: "busy" } },
    });
    fake.queue("POST", PATH, { body: { status: "failed", errors: [{ code: "quota_exceeded", message: "spent" }] } });
    fake.queue("POST", PATH, { body: { status: "failed", errors: [{ code: "not_found", message: "gone" }] } });
    fake.queue("POST", PATH, { body: { status: "failed", errors: [{ code: "too_many_requests", message: "wait" }] } });
    fake.queue("POST", PATH, { body: { status: "failed", errors: [{ code: "recitation", message: "blocked" }] } });
    fake.queue("POST", PATH, { body: answer("f") });
    const r = await call(fake, ["a", "b", "c", "d", "e", "f"]);
    assert.equal(r.model, "f");
    assert.deepEqual(
      r.attempts.map((a) => [a.kind, a.status]),
      [
        ["busy", "200 service_unavailable"],
        ["limit", "200 quota_exceeded"],
        ["gone", "200 not_found"],
        ["limit", "200 too_many_requests"],
        ["recitation", "200 recitation"],
      ],
    );
    assert.deepEqual(r.attempts[0].retryAfter, new Date(NOW.getTime() + 30_000));
    assert.deepEqual(r.attempts[1].reset, MIDNIGHT);
  });
});

test("the call ends with no other model after an unknown status, or a 403 whose key check answers 200", async () => {
  const rows = [
    ["418", { status: 418, body: "teapot" }, null, /gemini-a: 418/],
    [
      "a redirect",
      { status: 302, headers: { location: "http://127.0.0.1:1/elsewhere" }, body: "" },
      null,
      /gemini-a: 302/,
    ],
    [
      "403, key good",
      { status: 403, ...fixture("gemini-403.json") },
      { body: { models: [] } },
      /Google cannot open the video/,
    ],
    [
      "401, key good",
      { status: 401, body: error("authentication", "no") },
      { body: { models: [] } },
      /Google cannot open the video/,
    ],
    [
      "403, the key check answers 500",
      { status: 403, body: error("permission_denied", "no") },
      { status: 500, body: "" },
      /gemini-a: 403 refused, the key check answered 500/,
      "busy",
    ],
  ];
  for (const [what, first, probe, detail, kind = "item"] of rows) {
    await withServer(async (fake) => {
      fake.queue("POST", PATH, first);
      fake.queue("POST", PATH, { body: answer("gemini-b") });
      if (probe) fake.queue("GET", "/v1beta/models", probe);
      const r = await call(fake, ["gemini-a", "gemini-b"]);
      assert.equal(r.ok, false, what);
      assert.equal(r.step, "gemini", what);
      assert.match(r.detail, detail, what);
      assert.equal(fake.requestsFor("POST", PATH).length, 1, what);
      assert.deepEqual(
        r.attempts.map((a) => [a.model, a.kind]),
        [["gemini-a", kind]],
        what,
      );
      if (probe) assert.equal(fake.requestsFor("GET", "/v1beta/models")[0].headers["x-goog-api-key"], KEY, what);
    });
  }
});

test("when every model refuses the request, the failure names each status, with Google's words only when they are kept", async () => {
  const badRequest = { status: 400, ...fixture("gemini-400.json") };
  for (const [keepProviderText, words] of [
    [true, " (Google: Unknown parameter 'zzz'.)"],
    [false, ""],
  ]) {
    await withServer(async (fake) => {
      fake.queue("POST", PATH, badRequest);
      fake.queue("POST", PATH, { status: 503, body: error("service_unavailable", "x") });
      fake.queue("POST", PATH, badRequest);
      const r = await call(fake, ["a", "b", "c"], { keepProviderText });
      assert.equal(r.ok, false);
      assert.equal(r.step, "gemini");
      assert.equal(
        r.detail,
        `every model failed: a: 400 invalid_request${words}; b: busy; c: 400 invalid_request${words}. Google gave no time to try again.`,
      );
    });
  }
});

test("an attempt that ends the call names the failed attempts before it, each with its reason", async () => {
  const daily = { status: 429, ...fixture("gemini-429-daily.json") };
  const busy = { status: 503, body: error("service_unavailable", "x") };
  const teapot = { status: 418, body: "" };
  const refused = { status: 403, ...fixture("gemini-403.json") };
  const rows = [
    [
      "an item after two failed attempts",
      [daily, busy, teapot],
      null,
      "gemini",
      "c: 418. Tried before it: a: the daily count is spent; b: busy.",
    ],
    [
      "an item after a blocked answer and a refused request",
      [
        { status: 400, ...fixture("gemini-400-recitation.json") },
        { status: 400, ...fixture("gemini-400.json") },
        teapot,
      ],
      null,
      "gemini",
      "c: 418. Tried before it: a: Google blocked its answer (recitation); b: refused the request.",
    ],
    [
      "the video refused with the key good, after a busy attempt",
      [busy, refused],
      { body: { models: [] } },
      "gemini",
      "Google cannot open the video: b answered 403 permission_denied, and the key is good. Tried before it: a: busy.",
    ],
    [
      "a refused key after a busy attempt",
      [busy, refused],
      { status: 403, body: "" },
      "key",
      "Google refused the key: change the setting gemini_api_key in the plugin's settings (b: 403 permission_denied: Your API key lacks permission for this resource). Tried before it: a: busy.",
    ],
    ["an ending first attempt", [teapot], null, "gemini", "a: 418"],
  ];
  for (const [what, answers, probe, step, detail] of rows) {
    await withServer(async (fake) => {
      for (const one of answers) fake.queue("POST", PATH, one);
      fake.queue("POST", PATH, { body: answer("gemini-z") });
      if (probe) fake.queue("GET", "/v1beta/models", probe);
      const r = await call(fake, ["a", "b", "c", "d"]);
      assert.equal(r.ok, false, what);
      assert.equal(r.step, step, what);
      assert.equal(r.detail, detail, what);
      assert.equal(fake.requestsFor("POST", PATH).length, answers.length, what);
    });
  }
});

test("a 429 is not_free, a daily limit until midnight Pacific, or a limit until Retry-After or for a minute", async () => {
  const rows = [
    [
      "limit: 0 on Free Tier, read before per day",
      error("too_many_requests", "Quota exceeded (limit: 0 requests per day on Free Tier)"),
      { "retry-after": "5" },
      "not_free",
      null,
    ],
    [
      "limit: 0 without Free Tier is a limit",
      error("too_many_requests", "limit: 0 requests per minute"),
      { "retry-after": "5" },
      "limit",
      new Date(NOW.getTime() + 5_000),
    ],
    ["the code quota_exceeded", error("quota_exceeded", "spent"), { "retry-after": "5" }, "limit", MIDNIGHT],
    [
      "per day in another letter case",
      error("too_many_requests", "limit: 20 requests PER DAY"),
      { "retry-after": "5" },
      "limit",
      MIDNIGHT,
    ],
    [
      "the recorded daily answer, Retry-After not read",
      fixture("gemini-429-daily.json").body,
      fixture("gemini-429-daily.json").headers,
      "limit",
      MIDNIGHT,
    ],
    [
      "Retry-After in whole seconds",
      error("too_many_requests", "limit: 15 requests per minute"),
      { "retry-after": "44" },
      "limit",
      new Date(NOW.getTime() + 44_000),
    ],
    ["no Retry-After", error("rate_limit_exceeded", "x"), {}, "limit", new Date(NOW.getTime() + 60_000)],
    [
      "Retry-After not in seconds",
      error("rate_limit_exceeded", "x"),
      { "retry-after": "Sun, 06 Dec 2026 21:09:14 GMT" },
      "limit",
      new Date(NOW.getTime() + 60_000),
    ],
  ];
  for (const [what, body, headers, kind, reset] of rows) {
    await withServer(async (fake) => {
      fake.queue("POST", PATH, { status: 429, headers, body });
      const r = await call(fake, ["gemini-a"]);
      assert.equal(r.ok, false, what);
      assert.equal(r.attempts[0].kind, kind, what);
      assert.deepEqual(r.attempts[0].reset, reset, what);
      assert.equal(r.attempts[0].daily, reset === MIDNIGHT, what);
    });
  }
});

test("the next midnight Pacific holds on both sides of a daylight-saving change", () => {
  const rows = [
    ["before the spring change, PST", "2026-03-08T07:30:00Z", "2026-03-08T08:00:00Z"],
    ["after the spring change, PDT", "2026-03-08T12:00:00Z", "2026-03-09T07:00:00Z"],
    ["before the autumn change, PDT", "2026-10-31T12:00:00Z", "2026-11-01T07:00:00Z"],
    ["after the autumn change, PST", "2026-11-01T12:00:00Z", "2026-11-02T08:00:00Z"],
    ["at midnight Pacific itself", "2026-12-21T08:00:00Z", "2026-12-22T08:00:00Z"],
    ["one millisecond before it", "2026-12-21T07:59:59.999Z", "2026-12-21T08:00:00Z"],
  ];
  for (const [what, now, next] of rows) {
    assert.equal(nextPacificMidnight(new Date(now)).toISOString(), new Date(next).toISOString(), what);
  }
});

test("a refused key whose key check is refused too ends the call at step key, naming the setting, with no other model", async () => {
  const badKey = fixture("gemini-400-badkey.json").body;
  const rows = [
    ["401", { status: 401, body: error("authentication", "no") }, { status: 401, body: error("authentication", "no") }],
    ["403", { status: 403, ...fixture("gemini-403.json") }, { status: 403, body: "" }],
    ["400 API_KEY_INVALID", { status: 400, body: badKey }, { status: 400, body: badKey }],
  ];
  for (const [what, first, probe] of rows) {
    await withServer(async (fake) => {
      fake.queue("POST", PATH, first);
      fake.queue("GET", "/v1beta/models", probe);
      const r = await call(fake, ["gemini-a", "gemini-b"]);
      assert.equal(r.ok, false, what);
      assert.equal(r.step, "key", what);
      assert.match(r.detail, /gemini_api_key/, what);
      assert.equal(fake.requestsFor("POST", PATH).length, 1, what);
      assert.deepEqual(r.attempts, [], what);
    });
  }
});

test("an attempt ends at its limit and the next model is taken; onAttempt is called once per attempt with the model", async () => {
  await withServer(async (fake) => {
    fake.queue("POST", PATH, { delayMs: 60_000, body: answer("gemini-a") });
    fake.queue("POST", PATH, { status: 503, body: error("service_unavailable", "x") });
    fake.queue("POST", PATH, { body: answer("gemini-c") });
    const seen = [];
    const t0 = Date.now();
    const r = await call(fake, ["gemini-a", "gemini-b", "gemini-c"], { limitMs: 1000, onAttempt: (a) => seen.push(a) });
    assert.ok(Date.now() - t0 < 4000, `took ${Date.now() - t0} ms`);
    assert.equal(r.model, "gemini-c");
    assert.deepEqual(
      r.attempts.map((a) => [a.kind, a.status]),
      [
        ["timeout", "timeout"],
        ["busy", "503 service_unavailable"],
      ],
    );
    assert.deepEqual(seen, [
      { model: "gemini-a", number: 1, total: 3 },
      { model: "gemini-b", number: 2, total: 3 },
      { model: "gemini-c", number: 3, total: 3 },
    ]);
  });
});

test("attemptRecords gives each attempt in the order made: the model asked, the result, the whole seconds", async () => {
  await withServer(async (fake) => {
    // The clock moves only while a request is with the fake server, so each attempt has a known length.
    let clock = NOW.getTime();
    const after = (ms, answerOf) => () => {
      clock += ms;
      return answerOf;
    };
    fake.queue("POST", PATH, after(4_400, { status: 503, body: error("service_unavailable", "x") }));
    fake.queue("POST", PATH, after(12_600, { status: 429, body: error("too_many_requests", "100 per day") }));
    // Google's answer names another model than the one asked. The record holds the one asked.
    fake.queue("POST", PATH, after(131_000, { body: answer("gemini-c-001") }));
    const r = await callModels(
      { ...config(fake), now: () => new Date(clock) },
      {
        order: ["gemini-a", "gemini-b", "gemini-c"],
        parts: PARTS,
        limitMs: 1000,
        keepProviderText: true,
        onAttempt: () => {},
      },
    );
    assert.equal(r.ok, true);
    assert.equal(r.model, "gemini-c-001");
    assert.deepEqual(
      r.attempts.map((a) => a.seconds),
      [4, 13],
    );
    assert.deepEqual(attemptRecords(r), [
      { model: "gemini-a", result: "busy", seconds: 4 },
      { model: "gemini-b", result: "the daily count is spent", seconds: 13 },
      { model: "gemini-c", result: "answered", seconds: 131 },
    ]);
  });
});

test("without keepProviderText, a failed attempt gives its model and status only", async () => {
  await withServer(async (fake) => {
    const logs = [];
    fake.queue("POST", PATH, { status: 429, body: error("too_many_requests", "secret words per day") });
    fake.queue("POST", PATH, {
      status: 503,
      headers: { "retry-after": "30" },
      body: error("service_unavailable", "secret words"),
    });
    fake.queue("POST", PATH, { drop: true });
    fake.queue("POST", PATH, { status: 400, body: error("invalid_request", "secret words") });
    const r = await call(fake, ["a", "b", "c", "d"], { keepProviderText: false, logs });
    assert.equal(r.ok, false);
    assert.deepEqual(
      r.attempts.map((a) => [a.model, a.status, a.text]),
      [
        ["a", "429 too_many_requests", ""],
        ["b", "503 service_unavailable", ""],
        ["c", "connection failed", ""],
        ["d", "400 invalid_request", ""],
      ],
    );
    assert.match(
      r.detail,
      /^every model failed: a: the daily count is spent; b: busy; c: busy; d: 400 invalid_request\. Try again after /,
    );
    for (const line of [r.detail, ...logs]) assert.doesNotMatch(line, /secret/);
    assert.equal(logs.length, 4);
    assert.match(logs[0], /a: 429 too_many_requests/);
  });
});

// Google's other form gives the HTTP status again as a number: {"error": {"code": 429, ...}}. The checker of 20/12/2026
// saw "429 429" in a failure text.
test("a code that is the HTTP status again is written once", async () => {
  await withServer(async (fake) => {
    fake.queue("POST", PATH, {
      status: 429,
      body: { error: { code: 429, message: "spent", status: "RESOURCE_EXHAUSTED" } },
    });
    fake.queue("POST", PATH, { status: 400, body: [{ error: { code: 400, message: "bad" } }] });
    const r = await call(fake, ["a", "b"]);
    assert.deepEqual(
      r.attempts.map((a) => a.status),
      ["429", "400"],
    );
    assert.doesNotMatch(r.detail, /429 429|400 400/);
  });
  await withServer(async (fake) => {
    fake.queue("GET", "/v1beta/models", { status: 429, body: { error: { code: 429, message: "spent" } } });
    assert.match((await listModels(config(fake))).detail, /answered 429: spent/);
  });
});

test("a provider's message that holds the key comes back masked", async () => {
  await withServer(async (fake) => {
    const logs = [];
    fake.queue("POST", PATH, { status: 429, body: error("too_many_requests", `key ${KEY} per day`) });
    fake.queue("POST", PATH, { status: 400, body: error("invalid_request", `bad key ${KEY} and AIzaOther`) });
    const r = await call(fake, ["a", "b"], { logs });
    assert.match(r.attempts[0].text, /key \*\*\* per day/);
    assert.match(r.detail, /bad key \*\*\* and AIza\*\*\*/);
    for (const text of [r.detail, ...logs, JSON.stringify(r)]) assert.ok(!text.includes(KEY), text);
  });
});

test("when every model failed, the detail names each model with its reason and the earliest time to retry", async () => {
  await withServer(async (fake) => {
    fake.queue("POST", PATH, { status: 429, ...fixture("gemini-429-daily.json") });
    fake.queue("POST", PATH, {
      status: 503,
      headers: { "retry-after": "30" },
      body: error("service_unavailable", "x"),
    });
    const r = await call(fake, ["a", "b"]);
    assert.equal(r.ok, false);
    assert.equal(r.step, "gemini");
    assert.equal(r.detail, failureText(r.attempts, true));
    assert.match(r.detail, /a: the daily count is spent/);
    assert.match(r.detail, new RegExp(`${localTime(new Date(NOW.getTime() + 30_000))} local time`));
  });
});

const attempt = (model, kind, extra = {}) => ({
  model,
  kind,
  daily: false,
  status: "x",
  reset: null,
  retryAfter: null,
  text: "",
  ...extra,
});

test("each kind of failure has its own words, the same in the failure text and in the record of the attempt", () => {
  const rows = [
    [attempt("m", "busy"), "busy"],
    [attempt("m", "limit", { daily: true, reset: MIDNIGHT }), "the daily count is spent"],
    [attempt("m", "limit", { reset: MIDNIGHT }), "a count is spent for now"],
    [attempt("m", "gone"), "no longer offered"],
    [attempt("m", "not_free"), "not on the free tier"],
    [attempt("m", "timeout"), "too slow"],
    [attempt("m", "item"), "gave no answer"],
    [attempt("m", "recitation"), "Google blocked its answer (recitation)"],
  ];
  for (const [a, words] of rows) {
    assert.ok(failureText([a], true).startsWith(`every model failed: m: ${words}. `), a.kind);
    const records = attemptRecords({ ok: false, attempts: [{ ...a, seconds: 2 }] });
    assert.deepEqual(records, [{ model: "m", result: words, seconds: 2 }], a.kind);
  }
});

test("the notice names the better models that failed and may answer later, in the order tried; else it is null", () => {
  const BEST = ["gemini-a", "gemini-b", "gemini-c"];
  const line = (model, names, time) =>
    `${model} wrote this note. Did not answer: ${names}. ${
      time === undefined
        ? "To ask again later, call absorb with again: true."
        : `To ask again, call absorb with again: true after ${localTime(time)} local time.`
    }`;
  const SOON = new Date(NOW.getTime() + 300_000);
  // `asked` is the model asked, `model` the name in Google's answer.
  const answered = (asked, attempts, model = asked) => ({
    ok: true,
    text: "Ok.",
    model,
    usage: {},
    asked,
    seconds: 1,
    attempts,
  });
  const rows = [
    [
      "two busy names above",
      answered("gemini-c", [attempt("gemini-a", "busy"), attempt("gemini-b", "busy")]),
      line("gemini-c", "gemini-a (busy), gemini-b (busy)"),
    ],
    [
      "a spent daily count and a slow name above",
      answered("gemini-c", [
        attempt("gemini-a", "limit", { daily: true, reset: MIDNIGHT }),
        attempt("gemini-b", "timeout"),
      ]),
      line("gemini-c", "gemini-a (the daily count is spent), gemini-b (too slow)", MIDNIGHT),
    ],
    [
      "a count spent for now above",
      answered("gemini-b", [attempt("gemini-a", "limit", { reset: MIDNIGHT })]),
      line("gemini-b", "gemini-a (a count is spent for now)", MIDNIGHT),
    ],
    [
      "the earliest time of two names above",
      answered("gemini-c", [
        attempt("gemini-a", "limit", { daily: true, reset: MIDNIGHT }),
        attempt("gemini-b", "busy", { retryAfter: SOON }),
      ]),
      line("gemini-c", "gemini-a (the daily count is spent), gemini-b (busy)", SOON),
    ],
    [
      "the time of a name below does not count",
      answered("gemini-b", [attempt("gemini-c", "busy", { retryAfter: SOON }), attempt("gemini-a", "busy")]),
      line("gemini-b", "gemini-a (busy)"),
    ],
    [
      "a name no longer offered and one not on the free tier above",
      answered("gemini-c", [attempt("gemini-a", "gone"), attempt("gemini-b", "not_free")]),
      null,
    ],
    ["a name above that gave no answer", answered("gemini-b", [attempt("gemini-a", "item")]), null],
    ["a name above whose answer Google blocked", answered("gemini-b", [attempt("gemini-a", "recitation")]), null],
    [
      "only the names that may answer later are listed",
      answered("gemini-c", [attempt("gemini-a", "gone"), attempt("gemini-b", "busy")]),
      line("gemini-c", "gemini-b (busy)"),
    ],
    [
      "failed names below the answering one",
      answered("gemini-a", [attempt("gemini-c", "busy"), attempt("gemini-b", "busy")]),
      null,
    ],
    [
      "a failed name below and one above",
      answered("gemini-b", [attempt("gemini-c", "busy"), attempt("gemini-a", "busy")]),
      line("gemini-b", "gemini-a (busy)"),
    ],
    // The place in the order is that of the model asked; the text gives the name in Google's answer.
    [
      "an answer under another name than the name asked",
      answered("gemini-c", [attempt("gemini-a", "busy")], "gemini-c-001"),
      line("gemini-c-001", "gemini-a (busy)"),
    ],
    ["an answering name that best does not hold", answered("gemini-x", [attempt("gemini-a", "busy")]), null],
    ["a failed name that best does not hold", answered("gemini-c", [attempt("gemini-x", "busy")]), null],
    ["the first attempt answering", answered("gemini-a", []), null],
  ];
  for (const [what, result, notice] of rows) assert.equal(noticeText(result, BEST), notice, what);
});

test("the time to retry is the earliest of a limit's reset and a busy answer's Retry-After, in local time", () => {
  const early = new Date("2026-12-20T10:00:30.000Z");
  const late = new Date("2026-12-20T10:05:00.000Z");
  const rows = [
    [
      "a busy answer's Retry-After first",
      [attempt("a", "limit", { reset: late }), attempt("b", "busy", { retryAfter: early })],
      early,
    ],
    [
      "a limit's reset first",
      [attempt("a", "busy", { retryAfter: late }), attempt("b", "limit", { reset: early })],
      early,
    ],
    [
      "a timeout and a gone give no time",
      [attempt("a", "timeout"), attempt("b", "gone"), attempt("c", "limit", { reset: late })],
      late,
    ],
  ];
  for (const [what, attempts, time] of rows) {
    const text = failureText(attempts, true);
    assert.ok(text.endsWith(`Try again after ${localTime(time)} local time.`), `${what}: ${text}`);
  }
});

test("a time to retry is rounded up to a whole minute, so it is never before the time that Google gave", () => {
  assert.equal(localTime(new Date(2026, 0, 2, 3, 4, 0)), "2026-01-02 03:04");
  assert.equal(localTime(new Date(2026, 0, 2, 3, 4, 0, 1)), "2026-01-02 03:05");
  assert.equal(localTime(new Date(2026, 11, 31, 23, 59, 20)), "2027-01-01 00:00");
});

test("when Google gave no time to retry, the failure text says so", () => {
  const text = failureText([attempt("a", "busy"), attempt("b", "gone")], true);
  assert.match(text, /Google gave no time to try again\.$/);
});

test("Google's message is shown only for a limit, and only with keepProviderText", () => {
  const a = [
    attempt("a", "limit", { daily: true, reset: MIDNIGHT, text: "limit: 20 requests per day on Free Tier" }),
    attempt("b", "busy", { text: "high demand" }),
  ];
  const shown = failureText(a, true);
  assert.match(shown, /a: the daily count is spent \(Google: limit: 20 requests per day on Free Tier\)/);
  assert.doesNotMatch(shown, /high demand/);
  const left = failureText(a, false);
  assert.doesNotMatch(left, /Free Tier/);
  assert.match(left, /a: the daily count is spent;/);
});

test("the models list is read page by page, each name without its prefix", async () => {
  await withServer(async (fake) => {
    fake.queue("GET", "/v1beta/models", {
      body: { models: [{ name: "models/a", supportedGenerationMethods: ["generateContent"] }], nextPageToken: "p2" },
    });
    fake.queue("GET", "/v1beta/models", { body: { models: [{ name: "models/b" }] } });
    const r = await listModels(config(fake));
    assert.deepEqual(r, {
      ok: true,
      models: [
        { name: "a", methods: ["generateContent"] },
        { name: "b", methods: [] },
      ],
    });
    const [p1, p2] = fake.requestsFor("GET", "/v1beta/models");
    assert.deepEqual(p1.query, { pageSize: "1000" });
    assert.deepEqual(p2.query, { pageSize: "1000", pageToken: "p2" });
    assert.equal(p1.headers["x-goog-api-key"], KEY);
  });
  await withServer(async (fake) => {
    fake.queue("GET", "/v1beta/models", fixture("gemini-models-list.json"));
    const r = await listModels(config(fake));
    assert.equal(r.models.length, 70);
    assert.deepEqual(
      r.models.find((m) => m.name === "genie-4"),
      { name: "genie-4", methods: [] },
    );
  });
});

test("a page token seen twice, an empty list, any answer but 200 and a lost connection each fail the list", async () => {
  const page = (token) => ({ body: { models: [{ name: "models/a" }], nextPageToken: token } });
  const rows = [
    ["a page token seen twice", [page("t"), page("t")], /page token t twice/],
    ["an empty list", [{ body: { models: [] } }], /empty/],
    ["403", [{ status: 403, ...fixture("gemini-403.json") }], /403 permission_denied/],
    ["a body with no models", [{ body: { other: 1 } }], /models/],
    ["a name with nothing after models/", [{ body: { models: [{ name: "models/" }] } }], /"models\/"/],
    ["a lost connection", [{ drop: true }], /connection failed/],
  ];
  for (const [what, answers, detail] of rows) {
    await withServer(async (fake) => {
      for (const a of answers) fake.queue("GET", "/v1beta/models", a);
      const r = await listModels(config(fake));
      assert.equal(r.ok, false, what);
      assert.match(r.detail, detail, what);
      assert.equal(r.models, undefined, what);
    });
  }
});
