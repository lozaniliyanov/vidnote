import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync, mkdirSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { startFakeServer } from "./fake-server.js";
import { againOrder, orderFor, ensureChecked, StateFault } from "../server/models.js";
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
const listOf = (names) => ({
  body: { models: names.map((n) => ({ name: `models/${n}`, supportedGenerationMethods: ["generateContent"] })) },
});
const state = (extra) => ({ ...firstState(), ...extra });
const usable = (at = ago(HOUR)) => ({ verdict: "usable", at });

function config(fake, path, { now = NOW, logs = [], testCallMs = 5000 } = {}) {
  return {
    key: KEY,
    geminiBaseUrl: fake.baseUrl,
    statePath: path,
    limits: { testCallMs, orderCallMs: 5000, listPageMs: 1000 },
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

test("the order is the stored best, or plenty when the setting is on; the order given for one call wins", () => {
  const s = state({ best: ["a", "b"], plenty: ["b", "a"] });
  assert.deepEqual(orderFor(s, false, undefined), ["a", "b"]);
  assert.deepEqual(orderFor(s, true, undefined), ["b", "a"]);
  assert.deepEqual(orderFor(s, true, "best"), ["a", "b"]);
  assert.deepEqual(orderFor(s, false, "plenty"), ["b", "a"]);
});

test("againOrder gives the best order above a model, or all of it for no model or one that is not in it", () => {
  // The plenty order is the reverse of best, so a wrong use of it shows.
  const s = state({ best: ["a", "b", "c"], plenty: ["c", "b", "a"] });
  const rows = [
    ["the first name", "a", []],
    ["a middle name", "b", ["a"]],
    ["the last name", "c", ["a", "b"]],
    ["a name outside the order", "z", ["a", "b", "c"]],
    ["no name", undefined, ["a", "b", "c"]],
  ];
  for (const [what, name, want] of rows) assert.deepEqual(againOrder(s, name), want, what);
  // The result is a copy: a change to it does not change the stored order.
  againOrder(s, "c").push("x");
  assert.deepEqual(s.best, ["a", "b", "c"]);
});

test("a check runs when none succeeded and when the last is 24 hours old, not before", async () => {
  const rows = [
    ["none succeeded", null, true],
    ["24 hours old", ago(DAY), true],
    ["older than 24 hours", ago(DAY + 1), true],
    ["one millisecond under 24 hours", ago(DAY - 1), false],
  ];
  for (const [what, checkedAt, runs] of rows) {
    await withServer(async (fake) => {
      const path = statePath();
      await writeState(path, state({ checked_at: checkedAt }));
      fake.queue("GET", LIST, { status: 500, body: "" });
      await ensureChecked(config(fake, path));
      assert.equal(fake.requestsFor("GET", LIST).length, runs ? 1 : 0, what);
    });
  }
});

test("only stable models that can generate are tested", async () => {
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

test("of the recorded list, no model that makes pictures, speech or music, or that only transcribes, is tested", async () => {
  const recorded = JSON.parse(
    readFileSync(new URL("./fixtures/gemini/gemini-models-list.json", import.meta.url), "utf8"),
  );
  await withServer(async (fake) => {
    fake.queue("GET", LIST, { body: recorded.body ?? recorded });
    await ensureChecked(config(fake, statePath()));
    assert.deepEqual(models(fake).slice(0, 17), [
      "gemma-4-26b-a4b-it",
      "gemma-4-31b-it",
      "gemini-2.5-pro",
      "gemini-2.5-flash",
      "gemini-2.5-flash-lite",
      "gemini-3.1-flash-lite",
      "gemini-3.5-flash",
      "gemini-3.5-flash-lite",
      "gemini-omni-1.1-flash",
      "gemini-omni-1.2-flash",
      "gemini-3.6-flash",
      "gemini-3.7-flash",
      "gemini-3.8-flash",
      "gemini-4-argon",
      "gemini-4-carbon",
      "gemini-4-hydrogen",
      "gemini-4-neon",
    ]);
    assert.equal(models(fake).length, 17);
  });
});

test("a model that makes pictures leaves the orders, also when an earlier check found it usable", async () => {
  await withServer(async (fake) => {
    const path = statePath();
    await writeState(
      path,
      state({
        best: ["x-image", "y"],
        plenty: ["y", "x-image"],
        ranked: true,
        verdicts: { "x-image": usable(), y: usable() },
      }),
    );
    fake.queue("GET", LIST, listOf(["x-image", "y"]));
    const s = await ensureChecked(config(fake, path));
    assert.deepEqual([s.best, s.plenty, Object.keys(s.verdicts)], [["y"], ["y"], ["y"]]);
  });
});

test("a check tells which model it tests, of how many, and that it asks for the order", async () => {
  await withServer(async (fake) => {
    fake.queue("GET", LIST, listOf(["x", "y"]));
    fake.queue("POST", PATH, word("x"));
    fake.queue("POST", PATH, word("y"));
    const seen = [];
    await ensureChecked(config(fake, statePath()), (step) => seen.push(step));
    assert.deepEqual(seen, [
      { check: true, number: 1, total: 3, message: "first a check of the models: testing x" },
      { check: true, number: 2, total: 3, message: "first a check of the models: testing y" },
      { check: true, number: 3, total: 3, message: "first a check of the models: asking for their order" },
    ]);
  });
});

test("a check tests new and undecided models, and refused or alias ones older than 30 days, in list order", async () => {
  await withServer(async (fake) => {
    const path = statePath();
    await writeState(
      path,
      state({
        verdicts: {
          undecided: { verdict: "undecided", at: ago(HOUR) },
          "refused-31": { verdict: "refused", at: ago(31 * DAY) },
          "alias-31": { verdict: "alias", at: ago(31 * DAY) },
          usable: usable(ago(40 * DAY)),
          "refused-29": { verdict: "refused", at: ago(29 * DAY) },
        },
      }),
    );
    const listed = ["usable", "none", "undecided", "refused-29", "refused-31", "alias-31"];
    fake.queue("GET", LIST, listOf(listed));
    for (const n of ["none", "undecided", "refused-31", "alias-31"])
      fake.queue("POST", PATH, { body: answer(n, "duck") });
    await ensureChecked(config(fake, path));
    assert.deepEqual(models(fake).slice(0, 4), ["none", "undecided", "refused-31", "alias-31"]);
  });
});

test("a test call carries the clip inline and the check prompt, and ends at its limit", async () => {
  await withServer(async (fake) => {
    const path = statePath();
    fake.queue("GET", LIST, listOf(["m"]));
    fake.queue("POST", PATH, { delayMs: 60_000, body: answer("m", "PELICAN") });
    const t0 = Date.now();
    const s = await ensureChecked(config(fake, path, { testCallMs: 300 }));
    assert.ok(Date.now() - t0 < 4000, `took ${Date.now() - t0} ms`);
    assert.equal(s.verdicts.m.verdict, "undecided");
    const body = JSON.parse(fake.requestsFor("POST", PATH)[0].body);
    assert.equal(Buffer.from(body.input[1].data, "base64").toString("latin1", 4, 8), "ftyp", "the clip is an MP4 file");
    assert.deepEqual(body.input, [
      { type: "text", text: CHECK_PROMPT },
      {
        type: "video",
        data: readFileSync(new URL("../assets/model-check.mp4", import.meta.url), "base64"),
        mime_type: "video/mp4",
      },
    ]);
    assert.deepEqual(body.generation_config, { thinking_level: "high" });
  });
});

test("each kind of answer to a test call gives its verdict", async () => {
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
    ["a bad gateway", [{ status: 502, body: "<html>" }], "undecided"],
    ["403, the key check answers 502", [error(403, "permission_denied", "x")], "undecided", { status: 502, body: "" }],
    ["403, the key is good", [error(403, "permission_denied", "x")], "refused", { body: { models: [] } }],
    ["limit", [error(429, "too_many_requests", "per day")], "undecided"],
    ["recitation", [error(400, "recitation", "x")], "undecided"],
    ["timeout", [{ delayMs: 60_000, body: answer("m", "PELICAN") }], "undecided"],
    ["a refused key", [error(401, "authentication", "x")], "undecided", { status: 401, body: "" }],
  ];
  for (const [what, answers, verdict, probe] of rows) {
    await withServer(async (fake) => {
      fake.queue("GET", LIST, listOf(["m"]));
      for (const a of answers) fake.queue("POST", PATH, a);
      if (probe) fake.queue("GET", LIST, probe);
      const s = await ensureChecked(config(fake, statePath(), what === "timeout" ? { testCallMs: 300 } : {}));
      assert.deepEqual(s.verdicts.m, { verdict, at: NOW.toISOString() }, what);
    });
  }
});

const ORDER_PROMPT = readFileSync(new URL("../prompts/model-order.md", import.meta.url), "utf8");

test("when the usable models change, one call asks for both orders; a good answer is stored as ranked", async () => {
  for (const [what, text] of [
    ["plain JSON", '{"best": ["z", "x", "y"], "plenty": ["y", "z", "x"]}'],
    ["JSON in a fence", '```json\n{"best": ["z", "x", "y"], "plenty": ["y", "z", "x"]}\n```'],
  ]) {
    await withServer(async (fake) => {
      const path = statePath();
      // w is first in the stored best order and gone from the list: the order call still starts with it.
      await writeState(
        path,
        state({
          checked_at: ago(DAY),
          best: ["w", "y", "x"],
          plenty: ["x", "y"],
          ranked: true,
          verdicts: { x: usable(), y: usable() },
        }),
      );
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

test("an unusable order answer leaves both orders in the sequence asked, and the next check asks again", async () => {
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
      await writeState(
        path,
        state({ best: ["y", "x"], plenty: ["x", "y"], ranked: true, verdicts: { x: usable(), y: usable() } }),
      );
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

test("a ranked order whose set is the same is kept with no order call", async () => {
  await withServer(async (fake) => {
    const path = statePath();
    await writeState(
      path,
      state({ best: ["y", "x"], plenty: ["x", "y"], ranked: true, verdicts: { x: usable(), y: usable() } }),
    );
    fake.queue("GET", LIST, listOf(["x", "y"]));
    const s = await ensureChecked(config(fake, path));
    assert.deepEqual(models(fake), []);
    assert.deepEqual([s.best, s.plenty, s.ranked, s.checked_at], [["y", "x"], ["x", "y"], true, NOW.toISOString()]);
  });
});

test("a name that is not usable leaves the orders, and one the list no longer has loses its verdict", async () => {
  await withServer(async (fake) => {
    const path = statePath();
    await writeState(
      path,
      state({ best: ["x", "y", "w"], plenty: ["w", "y", "x"], ranked: true, verdicts: { x: usable(), w: usable() } }),
    );
    fake.queue("GET", LIST, listOf(["x", "y"]));
    fake.queue("POST", PATH, { status: 404, body: { error: { code: "not_found", message: "x" } } });
    const s = await ensureChecked(config(fake, path));
    assert.deepEqual([s.best, s.plenty], [["x"], ["x"]]);
    assert.equal(s.verdicts.y.verdict, "refused");
    assert.equal(s.verdicts.w, undefined);
  });
});

test("a listed name of the order whose test is undecided stays", async () => {
  await withServer(async (fake) => {
    const path = statePath();
    // v is undecided too but not in the order: it does not join.
    await writeState(
      path,
      state({
        best: ["y", "x"],
        plenty: ["x", "y"],
        ranked: true,
        verdicts: { x: usable(), y: { verdict: "undecided", at: ago(HOUR) } },
      }),
    );
    fake.queue("GET", LIST, listOf(["x", "y", "v"]));
    fake.queue("POST", PATH, { status: 503, body: "" });
    fake.queue("POST", PATH, { status: 503, body: "" });
    const s = await ensureChecked(config(fake, path));
    assert.equal(s.verdicts.v.verdict, "undecided");
    assert.deepEqual([s.best, s.plenty, s.ranked], [["y", "x"], ["x", "y"], true]);
    assert.equal(s.verdicts.y.verdict, "undecided");
  });
});

test("an order never becomes empty: with no usable name the last orders stay", async () => {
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

test("a list that cannot be read changes no byte of the state file and gives the stored order", async () => {
  await withServer(async (fake) => {
    const path = statePath();
    const stored = state({
      checked_at: ago(2 * DAY),
      best: ["x"],
      plenty: ["x"],
      ranked: true,
      verdicts: { x: usable() },
    });
    await writeState(path, stored);
    const before = readFileSync(path);
    fake.queue("GET", LIST, { status: 503, body: "" });
    const s = await ensureChecked(config(fake, path));
    assert.deepEqual(s, stored);
    assert.ok(readFileSync(path).equals(before));
  });
  await withServer(async (fake) => {
    const path = statePath();
    fake.queue("GET", LIST, { drop: true });
    assert.deepEqual(await ensureChecked(config(fake, path)), firstState());
    assert.equal(existsSync(path), false);
  });
});

test("a successful check writes its state, and the next call reads it with no request", async () => {
  await withServer(async (fake) => {
    const path = statePath();
    fake.queue("GET", LIST, listOf(["m"]));
    fake.queue("POST", PATH, word("m"));
    const s = await ensureChecked(config(fake, path));
    assert.equal(s.checked_at, NOW.toISOString());
    assert.deepEqual([s.best, s.plenty, s.ranked], [["m"], ["m"], true]);
    assert.deepEqual(readState(path), s);
    assert.deepEqual(await ensureChecked(config(fake, path)), s);
    assert.equal(fake.requests.length, 2);
  });
});

test("two calls at once make one check", async () => {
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

test("a cancelled check keeps its verdicts, and a call that waited for it tests the models that are left", async () => {
  await withServer(async (fake) => {
    const path = statePath();
    const controller = new AbortController();
    fake.queue("GET", LIST, listOf(["x", "y"]));
    fake.queue("POST", PATH, word("x"));
    fake.queue("POST", PATH, () => {
      controller.abort();
      return { delayMs: 200, body: answer("y", "PELICAN") };
    });
    fake.queue("GET", LIST, listOf(["x", "y"]));
    fake.queue("POST", PATH, word("y"));
    fake.queue("POST", PATH, { body: answer("x", '{"best": ["x", "y"], "plenty": ["y", "x"]}') });
    const first = ensureChecked({ ...config(fake, path), signal: controller.signal });
    const second = ensureChecked(config(fake, path));
    await assert.rejects(first);
    assert.deepEqual((await second).best, ["x", "y"]);
    assert.deepEqual(models(fake).slice(0, 3), ["x", "y", "y"]);
  });
});

test("a state file that cannot be read or written fails at step gemini and names the file", async (t) => {
  await withServer(async (fake) => {
    const broken = statePath();
    mkdirSync(join(broken, ".."), { recursive: true });
    writeFileSync(broken, "{ not json");
    await assert.rejects(ensureChecked(config(fake, broken)), (e) => {
      assert.ok(e instanceof StateFault);
      assert.ok(e.message.includes(broken), e.message);
      assert.match(e.message, /remov/);
      return true;
    });
    assert.equal(fake.requests.length, 0);

    if (NO_POSIX_MODES) return t.diagnostic(`the write to a read-only folder is not tested. ${NO_POSIX_MODES}`);
    // A folder that can be read and not written: the state reads, the check runs, the write fails.
    const unwritable = statePath();
    await writeState(unwritable, firstState());
    chmodSync(dirname(unwritable), 0o555);
    try {
      fake.queue("GET", LIST, listOf(["m"]));
      fake.queue("POST", PATH, word("m"));
      await assert.rejects(
        ensureChecked(config(fake, unwritable)),
        (e) => e instanceof StateFault && e.message.includes(unwritable),
      );
      assert.equal(fake.requestsFor("GET", LIST).length, 1);
    } finally {
      chmodSync(dirname(unwritable), 0o755);
    }
  });
});
