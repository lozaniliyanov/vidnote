import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readState, writeState, firstState } from "../server/state.js";

const dir = mkdtempSync(join(tmpdir(), "vidnote-state-"));
test.after(() => rmSync(dir, { recursive: true, force: true }));

const good = () => ({
  checked_at: "2026-12-20T01:00:00.000Z",
  verdicts: { "gemini-3.8-flash": { verdict: "usable", at: "2026-12-20T01:00:00.000Z" } },
  best: ["gemini-3.8-flash"],
  plenty: ["gemini-3.8-flash"],
  ranked: true,
});

test("a missing state file gives the state of a first start", () => {
  const s = readState(join(dir, "none", "state.json"));
  assert.deepEqual(s, {
    checked_at: null,
    verdicts: {},
    best: ["gemini-3.8-flash", "gemini-3.5-flash-lite"],
    plenty: ["gemini-3.5-flash-lite", "gemini-3.8-flash"],
    ranked: false,
  });
  assert.notEqual(firstState(), firstState());
});

test("a written state reads back equal, the folder is made and no temporary file stays", async () => {
  const path = join(dir, "made", "sub", "state.json");
  await writeState(path, good());
  assert.deepEqual(readState(path), good());
  assert.deepEqual(readdirSync(join(dir, "made", "sub")), ["state.json"]);
  await writeState(path, firstState());
  assert.deepEqual(readState(path), firstState());
});

test("a file that does not match the schema throws and names the file", async () => {
  const withKey = { ...good(), extra: 1 };
  const withVerdictKey = good();
  withVerdictKey.verdicts["gemini-3.8-flash"].why = "x";
  const rows = {
    "unknown key": withKey,
    "unknown key in a verdict": withVerdictKey,
    "verdict outside the four": { ...good(), verdicts: { m: { verdict: "maybe", at: "2026-12-20T01:00:00.000Z" } } },
    "checked_at a number": { ...good(), checked_at: 5 },
    "checked_at not a time": { ...good(), checked_at: "yesterday" },
    "a verdict time not a time": { ...good(), verdicts: { m: { verdict: "usable", at: "x" } } },
    "best a string": { ...good(), best: "gemini-3.8-flash" },
    "best empty": { ...good(), best: [] },
    "plenty with a number": { ...good(), plenty: [1] },
    "ranked a string": { ...good(), ranked: "yes" },
    "missing key": (() => {
      const s = good();
      delete s.ranked;
      return s;
    })(),
  };
  for (const [what, body] of Object.entries(rows)) {
    const path = join(dir, `bad-${what.replace(/\W+/g, "-")}.json`);
    writeFileSync(path, JSON.stringify(body));
    assert.throws(
      () => readState(path),
      (e) => e.message.includes(path),
      what,
    );
    await assert.rejects(writeState(join(dir, "never", "state.json"), body), /state/i, `write: ${what}`);
  }
  assert.equal(existsSync(join(dir, "never")), false);
  const broken = join(dir, "broken.json");
  writeFileSync(broken, "{ not json");
  assert.throws(
    () => readState(broken),
    (e) => e.message.includes(broken),
  );
  const array = join(dir, "array.json");
  writeFileSync(array, "[]");
  assert.throws(
    () => readState(array),
    (e) => e.message.includes(array),
  );
});
