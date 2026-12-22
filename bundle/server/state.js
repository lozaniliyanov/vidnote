// The state file: the results of the model check and the two orders of models.
import { readFileSync } from "node:fs";
import { isObject, replaceFile } from "./util.js";

const VERDICTS = Object.freeze(["usable", "alias", "refused", "undecided"]);

// The order until the first model check: two models that are known to take a video link.
const FIRST_BEST = ["gemini-3.8-flash", "gemini-3.5-flash-lite"];

export function firstState() {
  return { checked_at: null, verdicts: {}, best: [...FIRST_BEST], plenty: [...FIRST_BEST].reverse(), ranked: false };
}

const KEYS = ["checked_at", "verdicts", "best", "plenty", "ranked"];

const isTime = (v) => typeof v === "string" && /^\d{4}-\d\d-\d\dT/.test(v) && !Number.isNaN(Date.parse(v));

// Gives the fault as text, or null when the value is a valid state.
function fault(s) {
  if (!isObject(s)) return "not an object";
  for (const k of Object.keys(s)) if (!KEYS.includes(k)) return `unknown key "${k}"`;
  for (const k of KEYS) if (!(k in s)) return `missing key "${k}"`;
  if (s.checked_at !== null && !isTime(s.checked_at)) return "checked_at must be an ISO time or null";
  if (!isObject(s.verdicts)) return "verdicts must be an object";
  for (const [name, v] of Object.entries(s.verdicts)) {
    if (!isObject(v)) return `verdicts.${name} must be an object`;
    for (const k of Object.keys(v)) if (k !== "verdict" && k !== "at") return `unknown key "${k}" in verdicts.${name}`;
    if (!VERDICTS.includes(v.verdict)) return `verdicts.${name}.verdict must be one of ${VERDICTS.join(", ")}`;
    if (!isTime(v.at)) return `verdicts.${name}.at must be an ISO time`;
  }
  for (const k of ["best", "plenty"]) {
    if (!Array.isArray(s[k]) || s[k].length === 0 || s[k].some((n) => typeof n !== "string" || n === "")) {
      return `${k} must be a non-empty list of names`;
    }
  }
  if (typeof s.ranked !== "boolean") return "ranked must be true or false";
  return null;
}

export function readState(path) {
  let raw;
  try {
    raw = readFileSync(path, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return firstState();
    throw new Error(`the state file ${path} cannot be read: ${e.message}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new Error(`the state file ${path} is not JSON: ${e.message}`);
  }
  const f = fault(parsed);
  if (f !== null) throw new Error(`the state file ${path} is not a state: ${f}`);
  return parsed;
}

export async function writeState(path, state) {
  const f = fault(state);
  if (f !== null) throw new Error(`a state to write to ${path} is not a state: ${f}`);
  try {
    await replaceFile(path, JSON.stringify(state, null, 2) + "\n");
  } catch (e) {
    throw new Error(`the state file ${path} cannot be written: ${e.message}`);
  }
}
