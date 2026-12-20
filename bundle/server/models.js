// The order of a call and the model check (AC-14, AC-17 to AC-19): the testable names, one test call per name to
// test, the verdicts, and the two orders asked of a model when the set of usable names changed. `ensureChecked` is the
// only writer of the state file.
import { readFileSync } from "node:fs";
import { callModels, listModels } from "./gemini.js";
import { readState, writeState } from "./state.js";
import { mask } from "./mask.js";
import { MODEL_CHECK_CLIP_BASE64 } from "./clip.js";

const WISHES = ["best", "plenty"];
const EVERY_MS = 24 * 3_600_000;
// A refused or alias verdict older than this is tested again.
const KEPT_MS = 30 * 24 * 3_600_000;
// The one word written in the clip; the test asks for it.
const WORD = "pelican";
const NAMES = "{{names}}";

const asset = (path) => new URL(`../${path}`, import.meta.url);

// A state file that cannot be read or written fails `absorb` and `look` at step `gemini` (S-22).
export class StateFault extends Error {
  constructor(message) {
    super(`${message}; removing the file starts the model check again`);
    this.name = "StateFault";
    this.step = "gemini";
  }
}

// AC-14: the wish of one call, else the setting.
export function orderFor(state, plentyFirst, wish) {
  if (typeof plentyFirst !== "boolean") throw new Error(`plentyFirst must be true or false, got ${plentyFirst}`);
  if (wish !== undefined && !WISHES.includes(wish)) throw new Error(`model must be one of ${WISHES.join(", ")}, got "${wish}"`);
  const pick = wish ?? (plentyFirst ? "plenty" : "best");
  return [...state[pick]];
}

// AC-35: the order of a note written again: the names of the stored `best` order above the name of the kept note's
// model, whatever plenty_first says: none when that name is the first. No name, or one that `best` does not hold,
// gives the whole `best` order.
export function againOrder(state, name) {
  if (name !== undefined && typeof name !== "string") throw new Error(`the kept note's model name must be a text, got ${name}`);
  const at = name === undefined ? -1 : state.best.indexOf(name);
  return at < 0 ? [...state.best] : state.best.slice(0, at);
}

// Stable names that can generate.
function testable(model) {
  return model.methods.includes("generateContent") && !model.name.includes("preview") && !model.name.endsWith("-latest");
}

function stale(verdict, now) {
  if (verdict === undefined) return true;
  if (verdict.verdict === "usable") return false;
  if (verdict.verdict === "undecided") return true;
  return Date.parse(verdict.at) + KEPT_MS < now.getTime();
}

// The verdict of a test call that names one model.
function verdictOf(name, result) {
  if (result.ok) {
    if (!result.text.toLowerCase().includes(WORD)) return "refused";
    return result.model === name ? "usable" : "alias";
  }
  if (result.step === "key" || result.attempts.length === 0) return "undecided";
  const last = result.attempts[result.attempts.length - 1].kind;
  return last === "gone" || last === "not_free" || last === "item" ? "refused" : "undecided";
}

// The names of the new orders in the sequence the order call is asked: those of the old `best` order first, then the
// new ones in list order. They are the usable names and the listed names of the old order whose test is undecided.
// Empty when none is usable: the last orders then stay.
function sequence(oldOrder, listed, verdicts) {
  const usable = listed.filter((n) => verdicts[n]?.verdict === "usable");
  if (usable.length === 0) return [];
  const members = new Set(usable);
  for (const n of listed) if (oldOrder.includes(n) && verdicts[n]?.verdict === "undecided") members.add(n);
  const out = oldOrder.filter((n) => members.has(n));
  for (const n of usable) if (!out.includes(n)) out.push(n);
  return out;
}

const sameSet = (a, b) => a.length === b.length && new Set(a).size === new Set([...a, ...b]).size;

// The order answer: `{"best": [...], "plenty": [...]}`, each list every name asked once and nothing else. A code fence
// around the JSON is removed first. Null when the answer is not taken.
function readOrders(text, asked) {
  const fenced = text.trim().match(/^(```|~~~)[^\r\n]*\r?\n([\s\S]*)\1$/);
  let root;
  try {
    root = JSON.parse(fenced ? fenced[2] : text.trim());
  } catch {
    return null;
  }
  if (root === null || typeof root !== "object" || Array.isArray(root)) return null;
  const keys = Object.keys(root);
  if (keys.length !== 2 || !keys.includes("best") || !keys.includes("plenty")) return null;
  for (const k of WISHES) {
    const list = root[k];
    if (!Array.isArray(list) || list.length !== asked.length || !list.every((n) => typeof n === "string")) return null;
    if (new Set(list).size !== asked.length || !list.every((n) => asked.includes(n))) return null;
  }
  return { best: root.best, plenty: root.plenty };
}

function read(config) {
  try {
    return readState(config.statePath);
  } catch (e) {
    throw new StateFault(e.message);
  }
}

function write(config, state) {
  try {
    writeState(config.statePath, state);
  } catch (e) {
    throw new StateFault(e.message);
  }
}

const log = (config, text) => config.log(mask(text, config.key));

async function testCall(config, name) {
  const prompt = readFileSync(asset("prompts/model-check.md"), "utf8");
  return callModels(config, {
    order: [name],
    parts: [{ type: "text", text: prompt }, { type: "video", data: MODEL_CHECK_CLIP_BASE64, mime_type: "video/mp4" }],
    limitMs: config.limits.testCallMs,
    providerText: "kept",
    onAttempt: () => {},
  });
}

// AC-18: one text call through the stored `best` order, as any call goes.
async function askOrders(config, best, asked) {
  const template = readFileSync(asset("prompts/model-order.md"), "utf8");
  if (template.split(NAMES).length !== 2) throw new Error(`the order prompt must hold ${NAMES} exactly once`);
  const result = await callModels(config, {
    order: best,
    parts: [{ type: "text", text: template.replace(NAMES, asked.join(", ")) }],
    limitMs: config.limits.orderCallMs,
    providerText: "kept",
    onAttempt: () => {},
  });
  return result.ok ? readOrders(result.text, asked) : null;
}

async function check(config, state) {
  const list = await listModels(config);
  if (!list.ok) {
    // AC-19: a check that cannot read the list changes nothing, and the call goes on with the stored order.
    log(config, `model check: ${list.detail}`);
    return state;
  }
  const listedAt = config.now();
  const listed = list.models.map((m) => m.name);
  // A name that the list no longer has loses its verdict.
  const verdicts = Object.fromEntries(Object.entries(state.verdicts).filter(([n]) => listed.includes(n)));
  const toTest = list.models.filter((m) => testable(m) && stale(verdicts[m.name], listedAt)).map((m) => m.name);
  let current = { ...state, verdicts };
  for (const name of toTest) {
    // A usable name is never tested again (no name asks for a check here), so a test never turns usable to undecided.
    const verdict = verdictOf(name, await testCall(config, name));
    verdicts[name] = { verdict, at: config.now().toISOString() };
    // Each verdict is written as it comes, so a check cut by a restart resumes with the names left.
    current = { ...current, verdicts: { ...verdicts } };
    write(config, current);
    log(config, `model check: ${name} ${verdict}`);
  }
  const asked = sequence(state.best, listed, verdicts);
  let { best, plenty, ranked } = state;
  if (asked.length === 0) {
    log(config, "model check: no usable model, the last orders stay");
  } else if (!(ranked && sameSet(asked, state.best))) {
    const answered = asked.length === 1 ? { best: asked, plenty: asked } : await askOrders(config, state.best, asked);
    best = answered ? [...answered.best] : [...asked];
    plenty = answered ? [...answered.plenty] : [...asked];
    ranked = answered !== null;
    if (!ranked) log(config, "model order: the answer was not taken, both orders stay in the sequence asked");
  }
  const done = { checked_at: listedAt.toISOString(), verdicts: { ...verdicts }, best, plenty, ranked };
  write(config, done);
  log(config, `model check done: best ${best.join(", ")}; plenty ${plenty.join(", ")}${ranked ? "" : "; not ranked"}`);
  return done;
}

// One check at a time in a process (S-21): a call that finds one running waits for it, then reads the state again.
let running = null;

// AC-17: the state, after a check when none succeeded in the last 24 hours. Throws a StateFault when the state file
// cannot be read or written.
export async function ensureChecked(config) {
  while (running !== null) await running.catch(() => {});
  const state = read(config);
  if (state.checked_at !== null && config.now().getTime() < Date.parse(state.checked_at) + EVERY_MS) return state;
  running = check(config, state);
  try {
    return await running;
  } finally {
    running = null;
  }
}
