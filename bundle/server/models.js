// Finds out which models the user's key can use and in which order to ask them. A list in the code would go stale, so
// the server tests the models with a short clip and asks a model to rank those that work.
import { readFileSync } from "node:fs";
import { callModels, listModels } from "./gemini.js";
import { readState, writeState } from "./state.js";
import { mask } from "./mask.js";
import { stopIfCancelled } from "./http.js";
import { isObject, parseJson } from "./util.js";

const ORDER_NAMES = ["best", "plenty"];
const EVERY_MS = 24 * 3_600_000;
// A model with a refused or alias verdict older than this is tested again.
const KEPT_MS = 30 * 24 * 3_600_000;
// The word that the clip shows.
const WORD = "pelican";
const NAMES = "{{names}}";

const asset = (path) => new URL(`../${path}`, import.meta.url);

// The state file cannot be read or written. It is never reset silently: the user is told to remove it.
export class StateFault extends Error {
  constructor(message) {
    super(`${message}; removing the file starts the model check again`);
    this.name = "StateFault";
  }
}

// The order chosen for one call wins over the setting.
export function orderFor(state, plentyFirst, orderChoice) {
  const pick = orderChoice ?? (plentyFirst ? "plenty" : "best");
  return [...state[pick]];
}

// The models to ask when a note is written again: those above the saved note's model in the best order. When that
// model is not known or not in the order, its place is unknown, and the whole order is given.
export function againOrder(state, name) {
  const at = name === undefined ? -1 : state.best.indexOf(name);
  return at < 0 ? [...state.best] : state.best.slice(0, at);
}

// Models that make pictures, speech or music, or that only write down speech. Google's list has no field that says so,
// only the name.
const OTHER_WORK = /(^|-)(image|banana|tts|transcribe|lyria)(-|$)/;

// Previews and the moving `-latest` names are left out: they can change or go at any time.
function testable(model) {
  return (
    model.methods.includes("generateContent") && !model.name.includes("preview") && !model.name.endsWith("-latest")
  );
}

function stale(verdict, now) {
  if (verdict === undefined) return true;
  if (verdict.verdict === "usable") return false;
  if (verdict.verdict === "undecided") return true;
  return Date.parse(verdict.at) + KEPT_MS < now.getTime();
}

// `alias`: the word was read, but the answer came from a model with another name. `undecided`: the failure says nothing
// lasting about the model, so the next check tests it again.
function verdictOf(name, result) {
  if (result.ok) {
    if (!result.text.toLowerCase().includes(WORD)) return "refused";
    return result.model === name ? "usable" : "alias";
  }
  if (result.step === "key") return "undecided";
  const last = result.attempts[result.attempts.length - 1].kind;
  return ["gone", "not_free", "item", "rejected"].includes(last) ? "refused" : "undecided";
}

// The models to rank: the old best order first, then the new models in list order. A model of the old order whose test
// is undecided stays in: one busy moment must not remove it. Empty when no model is usable; the old orders then stay.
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

// Reads `{"best": [...], "plenty": [...]}` from a model's answer, also inside a code fence. Null unless each list holds
// every model of `asked` once and nothing else.
function readOrders(text, asked) {
  const fenced = text.trim().match(/^(```|~~~)[^\r\n]*\r?\n([\s\S]*)\1$/);
  const root = parseJson(fenced ? fenced[2] : text);
  if (!isObject(root)) return null;
  const keys = Object.keys(root);
  if (keys.length !== 2 || !keys.includes("best") || !keys.includes("plenty")) return null;
  for (const k of ORDER_NAMES) {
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

async function write(config, state) {
  try {
    await writeState(config.statePath, state);
  } catch (e) {
    throw new StateFault(e.message);
  }
}

const log = (config, text) => config.log(mask(text, config.key));

async function testCall(config, name) {
  const prompt = readFileSync(asset("prompts/model-check.md"), "utf8");
  const clip = readFileSync(asset("assets/model-check.mp4"), "base64");
  return callModels(config, {
    order: [name],
    parts: [
      { type: "text", text: prompt },
      { type: "video", data: clip, mime_type: "video/mp4" },
    ],
    limitMs: config.limits.testCallMs,
    keepProviderText: true,
    onAttempt: () => {},
  });
}

async function askOrders(config, best, asked) {
  const template = readFileSync(asset("prompts/model-order.md"), "utf8");
  const result = await callModels(config, {
    order: best,
    parts: [{ type: "text", text: template.replace(NAMES, asked.join(", ")) }],
    limitMs: config.limits.orderCallMs,
    keepProviderText: true,
    onAttempt: () => {},
  });
  return result.ok ? readOrders(result.text, asked) : null;
}

async function check(config, state, notify) {
  const list = await listModels(config);
  if (!list.ok) {
    // The stored order can still work, so the call goes on with it.
    log(config, `model check: ${list.detail}`);
    return state;
  }
  const listedAt = config.now();
  const candidates = list.models.filter((m) => !OTHER_WORK.test(m.name));
  const listed = candidates.map((m) => m.name);
  const verdicts = Object.fromEntries(Object.entries(state.verdicts).filter(([n]) => listed.includes(n)));
  const toTest = candidates.filter((m) => testable(m) && stale(verdicts[m.name], listedAt)).map((m) => m.name);
  let current = { ...state, verdicts };
  // One step for each test, and one for the order.
  const step = (number, what) =>
    notify({ check: true, number, total: toTest.length + 1, message: `first a check of the models: ${what}` });
  for (const [index, name] of toTest.entries()) {
    step(index + 1, `testing ${name}`);
    const verdict = verdictOf(name, await testCall(config, name));
    verdicts[name] = { verdict, at: config.now().toISOString() };
    // Each verdict is written as it comes, so a check that a restart cuts goes on with the models that are left.
    current = { ...current, verdicts: { ...verdicts } };
    await write(config, current);
    log(config, `model check: ${name} ${verdict}`);
  }
  const asked = sequence(state.best, listed, verdicts);
  let { best, plenty, ranked } = state;
  if (asked.length === 0) {
    log(config, "model check: no usable model, the last orders stay");
  } else if (!(ranked && sameSet(asked, state.best))) {
    if (asked.length > 1) step(toTest.length + 1, "asking for their order");
    const answered = asked.length === 1 ? { best: asked, plenty: asked } : await askOrders(config, state.best, asked);
    best = answered ? [...answered.best] : [...asked];
    plenty = answered ? [...answered.plenty] : [...asked];
    ranked = answered !== null;
    if (!ranked) log(config, "model order: the answer was not taken, both orders stay in the sequence asked");
  }
  const done = { checked_at: listedAt.toISOString(), verdicts: { ...verdicts }, best, plenty, ranked };
  await write(config, done);
  log(config, `model check done: best ${best.join(", ")}; plenty ${plenty.join(", ")}${ranked ? "" : "; not ranked"}`);
  return done;
}

// The check that is running. A second call waits for it and reads its result, so no model is tested twice.
let running = null;

// Gives the state, after a new model check when the last good one is 24 hours old or more.
// `notify` gets each step of the check that this call runs.
export async function ensureChecked(config, notify = () => {}) {
  while (running !== null) await running.catch(() => {});
  stopIfCancelled(config.signal);
  const state = read(config);
  if (state.checked_at !== null && config.now().getTime() < Date.parse(state.checked_at) + EVERY_MS) return state;
  running = check(config, state, notify);
  try {
    return await running;
  } finally {
    running = null;
  }
}
