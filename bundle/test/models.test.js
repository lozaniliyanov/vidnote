import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync, mkdirSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { startFakeServer } from "./fake-server.js";
import { againOrder, orderFor, ensureChecked, StateFault } from "../server/models.js";
import { MODEL_CHECK_CLIP_BASE64 } from "../server/clip.js";
import { readState, writeState, firstState } from "../server/state.js";
import { NO_POSIX_MODES } from "./platform.js";

const KEY = "AIzaFakeKeyForTheTests0123456789";
const NOW = new Date("2026-12-20T10:00:00.000Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ago = (ms) => new Date(NOW.getTime() - ms).toISOString();
const PATH = "/v1beta/interactions";
const LIST = "/v1beta/models";
const CHECK_PROMPT = readFileSync(new URL("../prompts/model-check.md", import.meta.url), "utf8");

const dir = mkdtempSync(join(tmpdir(), "vidnote-models-"));
test.after(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;
const statePath = () => join(dir, `s${(count += 1)}`, "state.json");

const answer = (model, text) => ({
  status: "completed",
  model,
  steps: [{ type: "model_output", content: [{ type: "text", text }] }],
  usage: { total_input_tokens: 1, total_output_tokens: 1, total_thought_tokens: 0 },
});
const word = (model) => ({ body: answer(model, "PELICAN") });
const listOf = (names) => ({ body: { models: names.map((n) => ({ name: `models/${n}`, supportedGenerationMethods: ["generateContent"] })) } });
const state = (extra) => ({ ...firstState(), ...extra });
const usable = (at = ago(HOUR)) => ({ verdict: "usable", at });

function config(fake, path, { now = NOW, logs = [] } = {}) {
  return {
    key: KEY,
    geminiBaseUrl: fake.baseUrl,
    statePath: path,
    limits: { testCallMs: 300, orderCallMs: 300, listPageMs: 1000 },
    now: () => now,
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

const models = (fake) => fake.requestsFor("POST", PATH).map((r) => JSON.parse(r.body).model);

test("absorb-addon-v1 AC-14: the order is the stored best, the stored plenty when the setting is on, and the wish of one call wins", () => {
  const s = state({ best: ["a", "b"], plenty: ["b", "a"] });
  assert.deepEqual(orderFor(s, false, undefined), ["a", "b"]);
  assert.deepEqual(orderFor(s, true, undefined), ["b", "a"]);
  assert.deepEqual(orderFor(s, true, "best"), ["a", "b"]);
  assert.deepEqual(orderFor(s, false, "plenty"), ["b", "a"]);
  assert.throws(() => orderFor(s, false, "fast"), /model/);
  assert.throws(() => orderFor(s, "yes", undefined), /plentyFirst/);
});

test("absorb-addon-v1 AC-35: the order of again is the names of the best order above a name, the whole best order for a name outside it or no name; plenty_first changes nothing", () => {
  // The plenty order is the reverse of best: an order that read plenty_first would show it.
  const s = state({ best: ["a", "b", "c"], plenty: ["c", "b", "a"] });
  const rows = [
    ["the first name", "a", []],
    ["a middle name", "b", ["a"]],
    ["the last name", "c", ["a", "b"]],
    ["a name outside the order", "z", ["a", "b", "c"]],
    ["no name", undefined, ["a", "b", "c"]],
  ];
  for (const [what, name, want] of rows) assert.deepEqual(againOrder(s, name), want, what);
  // The order is a copy: a call cannot change the stored order.
  againOrder(s, "c").push("x");
  assert.deepEqual(s.best, ["a", "b", "c"]);
  assert.throws(() => againOrder(s, 5), /name/);
});

test("absorb-addon-v1 AC-17: a check runs when none succeeded and when the last is 24 hours old, not before", async () => {
  const rows = [
    ["none succeeded", null, true],
    ["24 hours old", ago(DAY), true],
    ["older than 24 hours", ago(DAY + 1), true],
    ["one millisecond under 24 hours", ago(DAY - 1), false],
  ];
  for (const [what, checkedAt, runs] of rows) {
    await withServer(async (fake) => {
      const path = statePath();
      writeState(path, state({ checked_at: checkedAt }));
      fake.queue("GET", LIST, { status: 500, body: "" });
      await ensureChecked(config(fake, path));
      assert.equal(fake.requestsFor("GET", LIST).length, runs ? 1 : 0, what);
    });
  }
});

test("absorb-addon-v1 AC-17: only the testable names are tested", async () => {
  await withServer(async (fake) => {
    fake.queue("GET", LIST, {
      body: {
        models: [
          { name: "models/plain", supportedGenerationMethods: ["generateContent", "countTokens"] },
          { name: "models/no-generate", supportedGenerationMethods: ["embedContent"] },
          { name: "models/no-methods" },
          { name: "models/gemini-x-preview-09", supportedGenerationMethods: ["generateContent"] },
          { name: "models/gemini-flash-latest", supportedGenerationMethods: ["generateContent"] },
        ],
      },
    });
    fake.queue("POST", PATH, word("plain"));
    await ensureChecked(config(fake, statePath()));
    assert.deepEqual(models(fake), ["plain"]);
  });
});

test("absorb-addon-v1 AC-17: the names tested are those with no verdict, an undecided one, or a refused or alias one older than 30 days, in list order", async () => {
  await withServer(async (fake) => {
    const path = statePath();
    writeState(path, state({
      verdicts: {
        undecided: { verdict: "undecided", at: ago(HOUR) },
        "refused-31": { verdict: "refused", at: ago(31 * DAY) },
        "alias-31": { verdict: "alias", at: ago(31 * DAY) },
        usable: usable(ago(40 * DAY)),
        "refused-29": { verdict: "refused", at: ago(29 * DAY) },
      },
    }));
    const listed = ["usable", "none", "undecided", "refused-29", "refused-31", "alias-31"];
    fake.queue("GET", LIST, listOf(listed));
    for (const n of ["none", "undecided", "refused-31", "alias-31"]) fake.queue("POST", PATH, { body: answer(n, "duck") });
    await ensureChecked(config(fake, path));
    assert.deepEqual(models(fake).slice(0, 4), ["none", "undecided", "refused-31", "alias-31"]);
  });
});

test("absorb-addon-v1 AC-17: a test call carries the clip inline and the check prompt, and ends at its limit", async () => {
  await withServer(async (fake) => {
    const path = statePath();
    fake.queue("GET", LIST, listOf(["m"]));
    fake.queue("POST", PATH, { delayMs: 1500, body: answer("m", "PELICAN") });
    const t0 = Date.now();
    const s = await ensureChecked(config(fake, path));
    assert.ok(Date.now() - t0 < 1200, `took ${Date.now() - t0} ms`);
    assert.equal(s.verdicts.m.verdict, "undecided");
    const body = JSON.parse(fake.requestsFor("POST", PATH)[0].body);
    assert.deepEqual(body.input, [
      { type: "text", text: CHECK_PROMPT },
      { type: "video", data: MODEL_CHECK_CLIP_BASE64, mime_type: "video/mp4" },
    ]);
    assert.deepEqual(body.generation_config, { thinking_level: "high" });
  });
});

test("absorb-addon-v1 AC-17: the clip is one fixed MP4 of 1 second, kept as plain base64 text", () => {
  const clip = Buffer.from(MODEL_CHECK_CLIP_BASE64, "base64");
  assert.equal(clip.toString("base64"), MODEL_CHECK_CLIP_BASE64, "the text is plain base64, with no line break");
  assert.equal(clip.length, 3411);
  assert.equal(clip.subarray(4, 8).toString("latin1"), "ftyp", "an MP4 file starts with its ftyp box");
  assert.equal(createHash("sha256").update(clip).digest("hex"), "917bf56bf69eb4b317879e346bf3b285830ab4bf2f9c0a4fc5c8f130ec238170");
});

test("absorb-addon-v1 AC-17: the verdict of a test call, one row each", async () => {
  const error = (status, code, message, headers = {}) => ({ status, headers, body: { error: { code, message } } });
  const rows = [
    ["the word and the same model", [word("m")], "usable"],
    ["the word in another letter case", [{ body: answer("m", "pelican.") }], "usable"],
    ["the word and another model", [word("m-002")], "alias"],
    ["gone", [error(404, "not_found", "x")], "refused"],
    ["item", [error(400, "invalid_request", "x")], "refused"],
    ["not_free", [error(429, "too_many_requests", "limit: 0 on Free Tier")], "refused"],
    ["an answer without the word", [{ body: answer("m", "duck") }], "refused"],
    ["busy", [error(503, "service_unavailable", "x")], "undecided"],
    ["limit", [error(429, "too_many_requests", "per day")], "undecided"],
    ["recitation", [error(400, "recitation", "x")], "undecided"],
    ["timeout", [{ delayMs: 1500, body: answer("m", "PELICAN") }], "undecided"],
    ["a refused key", [error(401, "authentication", "x")], "undecided", { status: 401, body: "" }],
  ];
  for (const [what, answers, verdict, probe] of rows) {
    await withServer(async (fake) => {
      fake.queue("GET", LIST, listOf(["m"]));
      for (const a of answers) fake.queue("POST", PATH, a);
      if (probe) fake.queue("GET", LIST, probe);
      const s = await ensureChecked(config(fake, statePath()));
      assert.deepEqual(s.verdicts.m, { verdict, at: NOW.toISOString() }, what);
    });
  }
});

const ORDER_PROMPT = readFileSync(new URL("../prompts/model-order.md", import.meta.url), "utf8");

test("absorb-addon-v1 AC-18: a changed set of usable names asks once for the two orders through the stored best order; a good answer is stored ranked", async () => {
  for (const [what, text] of [
    ["plain JSON", '{"best": ["z", "x", "y"], "plenty": ["y", "z", "x"]}'],
    ["JSON in a fence", '```json\n{"best": ["z", "x", "y"], "plenty": ["y", "z", "x"]}\n```'],
  ]) {
    await withServer(async (fake) => {
      const path = statePath();
      // w is first in the stored best order and gone from the list: the order call still starts with it.
      writeState(path, state({ checked_at: ago(DAY), best: ["w", "y", "x"], plenty: ["x", "y"], ranked: true, verdicts: { x: usable(), y: usable() } }));
      fake.queue("GET", LIST, listOf(["x", "z", "y"]));
      fake.queue("POST", PATH, word("z"));
      fake.queue("POST", PATH, { status: 404, body: { error: { code: "not_found", message: "w" } } });
      fake.queue("POST", PATH, { body: answer("y", text) });
      const s = await ensureChecked(config(fake, path));
      assert.deepEqual(models(fake), ["z", "w", "y"], what);
      const order = JSON.parse(fake.requestsFor("POST", PATH)[2].body);
      assert.deepEqual(order.input, [{ type: "text", text: ORDER_PROMPT.replace("{{names}}", "y, x, z") }], what);
      assert.deepEqual([s.best, s.plenty, s.ranked], [["z", "x", "y"], ["y", "z", "x"], true], what);
      assert.deepEqual(readState(path), s, what);
    });
  }
});

test("absorb-addon-v1 AC-18: an answer that is not taken leaves both orders in the sequence asked, and the next check asks again", async () => {
  const rows = [
    ["a name missing in one list", '{"best": ["x", "y", "z"], "plenty": ["x", "y"]}'],
    ["a name twice", '{"best": ["x", "y", "y"], "plenty": ["x", "y", "z"]}'],
    ["a name not asked", '{"best": ["x", "y", "w"], "plenty": ["x", "y", "z"]}'],
    ["one list missing", '{"best": ["x", "y", "z"]}'],
    ["another key", '{"best": ["x", "y", "z"], "plenty": ["x", "y", "z"], "why": "x"}'],
    ["no JSON", "x first, then y and z"],
  ];
  for (const [what, text] of rows) {
    await withServer(async (fake) => {
      const path = statePath();
      writeState(path, state({ best: ["y", "x"], plenty: ["x", "y"], ranked: true, verdicts: { x: usable(), y: usable() } }));
      fake.queue("GET", LIST, listOf(["x", "z", "y"]));
      fake.queue("POST", PATH, word("z"));
      fake.queue("POST", PATH, { body: answer("y", text) });
      const s = await ensureChecked(config(fake, path));
      assert.deepEqual([s.best, s.plenty, s.ranked], [["y", "x", "z"], ["y", "x", "z"], false], what);
      // The same set a day later: no test call, and the order is asked again.
      fake.queue("GET", LIST, listOf(["x", "z", "y"]));
      fake.queue("POST", PATH, { body: answer("y", '{"best": ["z", "y", "x"], "plenty": ["x", "y", "z"]}') });
      const later = await ensureChecked(config(fake, path, { now: new Date(NOW.getTime() + DAY) }));
      assert.deepEqual(models(fake), ["z", "y", "y"], what);
      assert.deepEqual([later.best, later.plenty, later.ranked], [["z", "y", "x"], ["x", "y", "z"], true], what);
    });
  }
});

test("absorb-addon-v1 AC-18: a ranked order whose set is the same is kept with no order call", async () => {
  await withServer(async (fake) => {
    const path = statePath();
    writeState(path, state({ best: ["y", "x"], plenty: ["x", "y"], ranked: true, verdicts: { x: usable(), y: usable() } }));
    fake.queue("GET", LIST, listOf(["x", "y"]));
    const s = await ensureChecked(config(fake, path));
    assert.deepEqual(models(fake), []);
    assert.deepEqual([s.best, s.plenty, s.ranked, s.checked_at], [["y", "x"], ["x", "y"], true, NOW.toISOString()]);
  });
});

test("absorb-addon-v1 AC-19: the first orders stand before any check", async () => {
  await withServer(async (fake) => {
    fake.queue("GET", LIST, { status: 500, body: "" });
    const s = await ensureChecked(config(fake, statePath()));
    assert.deepEqual(orderFor(s, false, undefined), ["gemini-3.8-flash", "gemini-3.5-flash-lite"]);
    assert.deepEqual(orderFor(s, true, undefined), ["gemini-3.5-flash-lite", "gemini-3.8-flash"]);
  });
});

test("absorb-addon-v1 AC-19: a name that is not usable leaves the orders, and one the list no longer has loses its verdict", async () => {
  await withServer(async (fake) => {
    const path = statePath();
    writeState(path, state({ best: ["x", "y", "w"], plenty: ["w", "y", "x"], ranked: true, verdicts: { x: usable(), w: usable() } }));
    fake.queue("GET", LIST, listOf(["x", "y"]));
    fake.queue("POST", PATH, { status: 404, body: { error: { code: "not_found", message: "x" } } });
    const s = await ensureChecked(config(fake, path));
    assert.deepEqual([s.best, s.plenty], [["x"], ["x"]]);
    assert.equal(s.verdicts.y.verdict, "refused");
    assert.equal(s.verdicts.w, undefined);
  });
});

test("absorb-addon-v1 AC-19: a listed name of the order whose test is undecided stays", async () => {
  await withServer(async (fake) => {
    const path = statePath();
    // v is undecided too but not in the order: it does not join.
    writeState(path, state({ best: ["y", "x"], plenty: ["x", "y"], ranked: true, verdicts: { x: usable(), y: { verdict: "undecided", at: ago(HOUR) } } }));
    fake.queue("GET", LIST, listOf(["x", "y", "v"]));
    fake.queue("POST", PATH, { status: 503, body: "" });
    fake.queue("POST", PATH, { status: 503, body: "" });
    const s = await ensureChecked(config(fake, path));
    assert.equal(s.verdicts.v.verdict, "undecided");
    assert.deepEqual([s.best, s.plenty, s.ranked], [["y", "x"], ["x", "y"], true]);
    assert.equal(s.verdicts.y.verdict, "undecided");
  });
});

test("absorb-addon-v1 AC-19: an order never becomes empty: with no usable name the last orders stay", async () => {
  await withServer(async (fake) => {
    const path = statePath();
    fake.queue("GET", LIST, listOf(["x", "y"]));
    fake.queue("POST", PATH, { status: 404, body: "" });
    fake.queue("POST", PATH, { body: answer("y", "duck") });
    const s = await ensureChecked(config(fake, path));
    assert.deepEqual([s.best, s.plenty], [firstState().best, firstState().plenty]);
    assert.equal(s.checked_at, NOW.toISOString());
  });
});

test("absorb-addon-v1 AC-19: a list that cannot be read changes no byte of the state file and gives the stored order", async () => {
  await withServer(async (fake) => {
    const path = statePath();
    const stored = state({ checked_at: ago(2 * DAY), best: ["x"], plenty: ["x"], ranked: true, verdicts: { x: usable() } });
    writeState(path, stored);
    const before = readFileSync(path);
    fake.queue("GET", LIST, { status: 503, body: "" });
    const s = await ensureChecked(config(fake, path));
    assert.deepEqual(s, stored);
    assert.ok(readFileSync(path).equals(before));
  });
  await withServer(async (fake) => {
    const path = statePath();
    fake.queue("GET", LIST, { drop: true });
    await ensureChecked(config(fake, path));
    assert.equal(existsSync(path), false);
  });
});

test("absorb-addon-v1 AC-19: a successful check writes checked_at, and a new process reads the same state", async () => {
  await withServer(async (fake) => {
    const path = statePath();
    fake.queue("GET", LIST, listOf(["m"]));
    fake.queue("POST", PATH, word("m"));
    const s = await ensureChecked(config(fake, path));
    assert.equal(s.checked_at, NOW.toISOString());
    assert.deepEqual([s.best, s.plenty, s.ranked], [["m"], ["m"], true]);
    const script = `
      import { ensureChecked, orderFor } from ${JSON.stringify(new URL("../server/models.js", import.meta.url).href)};
      const s = await ensureChecked({ key: "k", geminiBaseUrl: ${JSON.stringify(fake.baseUrl)}, statePath: ${JSON.stringify(path)},
        limits: { testCallMs: 300, orderCallMs: 300, listPageMs: 1000 }, now: () => new Date(${JSON.stringify(NOW.toISOString())}), log: () => {} });
      process.stdout.write(JSON.stringify({ s, order: orderFor(s, false, undefined) }));
    `;
    const out = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" }));
    assert.deepEqual(out, { s, order: ["m"] });
    assert.equal(fake.requests.length, 2);
  });
});

test("absorb-addon-v1 S-21: two calls at once make one check", async () => {
  await withServer(async (fake) => {
    const path = statePath();
    fake.queue("GET", LIST, listOf(["m"]));
    fake.queue("POST", PATH, { delayMs: 100, body: answer("m", "PELICAN") });
    const [a, b] = await Promise.all([ensureChecked(config(fake, path)), ensureChecked(config(fake, path))]);
    assert.deepEqual(a, b);
    assert.equal(fake.requestsFor("GET", LIST).length, 1);
    assert.equal(fake.requestsFor("POST", PATH).length, 1);
  });
});

test("absorb-addon-v1 S-22: a state file that cannot be read or written fails at step gemini and names the file", async (t) => {
  await withServer(async (fake) => {
    const broken = statePath();
    mkdirSync(join(broken, ".."), { recursive: true });
    writeFileSync(broken, "{ not json");
    await assert.rejects(ensureChecked(config(fake, broken)), (e) => {
      assert.ok(e instanceof StateFault);
      assert.equal(e.step, "gemini");
      assert.ok(e.message.includes(broken), e.message);
      assert.match(e.message, /remov/);
      return true;
    });
    assert.equal(fake.requests.length, 0);

    if (NO_POSIX_MODES) return t.diagnostic(`the write to a read-only folder is not tested. ${NO_POSIX_MODES}`);
    // A folder that can be read and not written: the state reads, the check runs, the write fails.
    const unwritable = statePath();
    writeState(unwritable, firstState());
    chmodSync(dirname(unwritable), 0o555);
    try {
      fake.queue("GET", LIST, listOf(["m"]));
      fake.queue("POST", PATH, word("m"));
      await assert.rejects(ensureChecked(config(fake, unwritable)), (e) => e instanceof StateFault && e.step === "gemini" && e.message.includes(unwritable));
      assert.equal(fake.requestsFor("GET", LIST).length, 1);
    } finally {
      chmodSync(dirname(unwritable), 0o755);
    }
  });
});
