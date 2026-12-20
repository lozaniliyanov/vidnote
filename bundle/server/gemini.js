// The Gemini client: one call tries the names of its order one after the other (AC-15). A failed attempt is typed by
// its kind; a failed call is a result, never an exception. The key travels in the header `x-goog-api-key` only, and
// every text of an attempt is masked.
import { request, RequestTimeout, ConnectionLost } from "./http.js";
import { detail, mask } from "./mask.js";

export const KINDS = Object.freeze(["limit", "busy", "gone", "not_free", "timeout", "item", "recitation"]);
const PROVIDER_TEXT = ["kept", "left_out"];

const INTERACTIONS = "/v1beta/interactions";
const MODELS = "/v1beta/models";
// One page held all 70 names on 14/12/2026.
const MODELS_PAGE = "/v1beta/models?pageSize=1000";
const NEXT_MODEL_STATUSES = new Set([404, 408, 500, 503, 504]);
// The codes by which a 200 that did not complete is read; any other leaves it an item.
const INCOMPLETE_CODES = new Set(["service_unavailable", "not_found", "too_many_requests", "quota_exceeded"]);
// The error code of a 400 by which Google blocks one model's answer: another model may answer the same request.
const RECITATION = "recitation";
const DEFAULT_RETRY_AFTER_MS = 60_000;
const PACIFIC = "America/Los_Angeles";
const KEY_SETTING = "gemini_api_key";

function parseJson(text) {
  if (typeof text !== "string" || text.trim() === "") return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const codeOf = (error) => (typeof error.code === "string" ? error.code : typeof error.code === "number" ? String(error.code) : "");
const stringOf = (v) => (typeof v === "string" ? v : "");

// The error of a body in either form: an object `{"error": {...}}` or a list `[{"error": {...}}]`; the code is a text
// or a number. A body in neither form gives its text as the message.
export function readError(text) {
  let root = parseJson(text);
  if (Array.isArray(root) && root.length > 0) root = root[0];
  const error = isObject(root) ? root.error : null;
  if (!isObject(error)) return { code: "", message: String(text ?? "").trim(), apiKeyInvalid: false };
  const apiKeyInvalid = Array.isArray(error.details) && error.details.some((d) => isObject(d) && d.reason === "API_KEY_INVALID");
  return { code: codeOf(error), message: stringOf(error.message), apiKeyInvalid };
}

// The error of a 200 whose status is not `completed`: `errors[0]`, the documented form, else `error`. Null for a
// completed answer, a body that is not an object, and an error with no code.
function readIncomplete(text) {
  const root = parseJson(text);
  if (!isObject(root) || root.status === "completed") return null;
  const error = Array.isArray(root.errors) && root.errors.length > 0 ? root.errors[0] : root.error;
  if (!isObject(error) || codeOf(error) === "") return null;
  return { code: codeOf(error), message: stringOf(error.message) };
}

function check(condition, fault) {
  if (!condition) throw new Error(fault);
}

function tokens(usage, field) {
  check(Number.isInteger(usage[field]) && usage[field] >= 0, `the usage's ${field} is missing or not a whole number >= 0`);
}

// The answer of a 200: the text of the `model_output` steps, the model and the usage as Google gave it (its
// `*_tokens_by_modality` lists stay for the check of AC-13). Throws naming the fault.
export function readAnswer(text) {
  const root = parseJson(text);
  check(isObject(root), "the answer is not JSON");
  check(root.status === "completed", `status ${root.status}`);
  check(Array.isArray(root.steps), "the answer has no steps array");
  let out = "";
  for (const step of root.steps) {
    if (!isObject(step) || step.type !== "model_output") continue;
    check(Array.isArray(step.content), "a model_output step has no content array");
    for (const item of step.content) {
      if (!isObject(item) || item.type !== "text") continue;
      check(typeof item.text === "string", "the answer's text is missing or not a string");
      out += item.text;
    }
  }
  check(out.trim() !== "", "no text");
  check(typeof root.model === "string", "the answer's model is missing or not a string");
  check(isObject(root.usage), "the answer has no usage object");
  for (const field of ["total_input_tokens", "total_output_tokens", "total_thought_tokens"]) tokens(root.usage, field);
  return { text: out, model: root.model, usage: root.usage };
}

// The wall time of an instant in a zone, as numbers.
function wallTime(date, timeZone) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric",
  }).formatToParts(date);
  const n = (type) => Number(parts.find((p) => p.type === type).value);
  return { year: n("year"), month: n("month"), day: n("day"), hour: n("hour"), minute: n("minute"), second: n("second") };
}

// The daily count resets at midnight Pacific (skill gemini-api). The zone's offset is found from the wall time of a
// guess, twice, so that a day of 23 or 25 hours gives the right instant; midnight is never in a change's gap.
export function nextPacificMidnight(now) {
  const today = wallTime(now, PACIFIC);
  const target = Date.UTC(today.year, today.month - 1, today.day + 1);
  let guess = target;
  for (let i = 0; i < 2; i += 1) {
    const w = wallTime(new Date(guess), PACIFIC);
    const seen = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
    guess += target - seen;
  }
  return new Date(guess);
}

// Retry-After in whole seconds, the form measured; another form gives null.
function retryAfter(headers, now) {
  const value = headers["retry-after"];
  if (typeof value !== "string" || !/^[0-9]{1,9}$/.test(value.trim())) return null;
  return new Date(now.getTime() + Number(value.trim()) * 1000);
}

// yyyy-mm-dd HH:MM in the machine's zone.
export function localTime(date) {
  const p = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())} ${p(date.getHours())}:${p(date.getMinutes())}`;
}

function checkConfig(config) {
  check(isObject(config), "config must be an object");
  check(typeof config.key === "string" && config.key !== "", "config.key must be a non-empty text");
  check(typeof config.geminiBaseUrl === "string", "config.geminiBaseUrl must be a text");
  check(typeof config.now === "function", "config.now must be a function");
  check(typeof config.log === "function", "config.log must be a function");
}

const headersOf = (key) => ({ "x-goog-api-key": key, "content-type": "application/json" });

function send(config, method, path, limitMs, body) {
  return request(
    { method, url: config.geminiBaseUrl + path, headers: headersOf(config.key), body, limitMs },
    [config.geminiBaseUrl],
  );
}

// The rules of one attempt, in the order of AC-15's rules. It gives the attempt and
// whether the next model is taken; `end` holds the call's end when the attempt ends the call.
async function attempt(config, model, body, limitMs, providerText) {
  const key = config.key;
  const kept = (text) => (providerText === "kept" ? detail(text, key) : "");
  const made = (kind, status, text, extra = {}) => ({
    model, kind, daily: false, status, reset: null, retryAfter: null, text, ...extra,
  });
  const line = (status, text) => detail(`${model}: ${status}${text === "" ? "" : `: ${text}`}`, key);

  let response;
  try {
    response = await send(config, "POST", INTERACTIONS, limitMs, body);
  } catch (e) {
    if (e instanceof RequestTimeout) return { failed: made("timeout", "timeout", ""), next: true };
    if (e instanceof ConnectionLost) return { failed: made("busy", "connection failed", kept(e.message)), next: true };
    throw e;
  }
  const now = config.now();
  const { status } = response;

  const busy = (statusText, text) => made("busy", statusText, text, { retryAfter: retryAfter(response.headers, now) });
  const limit = (error, statusText, text) => {
    if (error.message.includes("limit: 0") && error.message.includes("Free Tier")) return made("not_free", statusText, text);
    if (error.code === "quota_exceeded" || error.message.toLowerCase().includes("per day")) {
      return made("limit", statusText, text, { daily: true, reset: nextPacificMidnight(now) });
    }
    return made("limit", statusText, text, { reset: retryAfter(response.headers, now) ?? new Date(now.getTime() + DEFAULT_RETRY_AFTER_MS) });
  };

  if (status === 200) {
    const incomplete = readIncomplete(response.text);
    if (incomplete !== null && INCOMPLETE_CODES.has(incomplete.code)) {
      const statusText = `200 ${incomplete.code}`;
      const text = kept(incomplete.message);
      if (incomplete.code === "service_unavailable") return { failed: busy(statusText, text), next: true };
      if (incomplete.code === "not_found") return { failed: made("gone", statusText, text), next: true };
      return { failed: limit(incomplete, statusText, text), next: true };
    }
    try {
      return { answer: readAnswer(response.text) };
    } catch (e) {
      // S-4: a 200 that cannot be read as an answer takes the next model.
      return { failed: made("item", "200", kept(e.message)), next: true };
    }
  }

  const error = readError(response.text);
  const statusText = error.code === "" ? String(status) : `${status} ${error.code}`;
  const text = kept(error.message);
  if (status === 429) return { failed: limit(error, statusText, text), next: true };
  if (status === 404) return { failed: made("gone", statusText, text), next: true };
  if (NEXT_MODEL_STATUSES.has(status)) return { failed: busy(statusText, text), next: true };
  if (status === 401 || status === 403 || (status === 400 && error.apiKeyInvalid)) {
    return keyCheck(config, model, status, statusText, text, limitMs, made, line);
  }
  if (status === 400 && error.code === RECITATION) return { failed: made("recitation", statusText, text), next: true };
  return { failed: made("item", statusText, text), next: false, end: { step: "gemini", detail: line(statusText, text) } };
}

// A refusal is the key's only when the models list refuses the key too; when the list answers 200, Google refused
// the video. Any other answer of the list leaves the cause unknown: the call ends as an item.
async function keyCheck(config, model, status, statusText, text, limitMs, made, line) {
  let checkStatus;
  try {
    const probe = await send(config, "GET", MODELS, limitMs);
    if (probe.status === 200) {
      const end = detail(`Google cannot open the video: ${model} answered ${statusText}, and the key is good`, config.key);
      return { failed: made("item", statusText, text), next: false, end: { step: "gemini", detail: end } };
    }
    if (probe.status === 401 || probe.status === 403 || (probe.status === 400 && readError(probe.text).apiKeyInvalid)) {
      const end = detail(`Google refused the key: change the setting ${KEY_SETTING} in the add-on's settings (${line(statusText, text)})`, config.key);
      return { next: false, end: { step: "key", detail: end } };
    }
    checkStatus = String(probe.status);
  } catch (e) {
    if (e instanceof RequestTimeout) checkStatus = "timeout";
    else if (e instanceof ConnectionLost) checkStatus = "connection failed";
    else throw e;
  }
  const end = detail(`${model}: ${status} refused, the key check answered ${checkStatus}`, config.key);
  return { failed: made("item", statusText, text), next: false, end: { step: "gemini", detail: end } };
}

// One call through the names of `order`. Gives `{ok: true, text, model, usage, asked, seconds, attempts}`, or
// `{ok: false, step, detail, attempts}` with step `key` or `gemini`. `asked` is the name of the order that answered
// (`model` is the name in Google's answer) and `seconds` the length of that attempt. `attempts` lists each failed
// attempt in the order made: `{model, kind, daily, status, reset, retryAfter, text, seconds}`; `reset` is a Date for
// a `limit` only, `retryAfter` a Date for a `busy` answer that gave the header in whole seconds, `text` the masked
// provider's text ("" when left out), `seconds` the attempt's length in whole seconds (AC-20).
export async function callModels(config, { order, parts, limitMs, providerText, onAttempt }) {
  checkConfig(config);
  check(Array.isArray(order) && order.length > 0 && order.every((n) => typeof n === "string" && n !== ""), "order must be a non-empty list of names");
  check(Array.isArray(parts) && parts.length > 0, "parts must be a non-empty list");
  check(Number.isInteger(limitMs) && limitMs > 0, "limitMs must be a whole number above 0");
  check(PROVIDER_TEXT.includes(providerText), `providerText must be one of ${PROVIDER_TEXT.join(", ")}`);
  check(typeof onAttempt === "function", "onAttempt must be a function");

  const attempts = [];
  for (const [index, model] of order.entries()) {
    onAttempt({ model, number: index + 1, total: order.length });
    const body = JSON.stringify({ model, input: parts, generation_config: { thinking_level: "high" } });
    const started = config.now();
    const result = await attempt(config, model, body, limitMs, providerText);
    // A clock that was set back during the attempt gives 0, never a negative length.
    const seconds = Math.max(0, Math.round((config.now().getTime() - started.getTime()) / 1000));
    const status = result.answer ? "200" : result.failed ? result.failed.status : result.end.step === "key" ? "key refused" : "refused";
    config.log(mask(`attempt ${model}: ${status} in ${seconds} s`, config.key));
    if (result.answer) return { ok: true, ...result.answer, asked: model, seconds, attempts };
    if (!result.next) {
      // AC-15: the end names the attempts made before the one that ended the call.
      const text = endText(result.end.detail, attempts);
      if (result.failed) attempts.push({ ...result.failed, seconds });
      return { ok: false, step: result.end.step, detail: text, attempts };
    }
    attempts.push({ ...result.failed, seconds });
  }
  return { ok: false, step: "gemini", detail: failureText(attempts, providerText), attempts };
}

const REASONS = {
  busy: () => "busy",
  limit: (a) => (a.daily ? "the daily count is spent" : "a count is spent for now"),
  gone: () => "no longer offered",
  not_free: () => "not on the free tier",
  timeout: () => "too slow",
  item: () => "gave no answer",
  recitation: () => "Google blocked its answer (recitation)",
};

function reason(attempt) {
  check(KINDS.includes(attempt.kind), `an attempt's kind must be one of ${KINDS.join(", ")}, got "${attempt.kind}"`);
  return REASONS[attempt.kind](attempt);
}

// AC-15: the text of the attempt that ended a call, then each attempt made before it with its reason in AC-29's
// words. The text alone when no attempt came before it.
function endText(ending, before) {
  if (before.length === 0) return ending;
  const lines = before.map((a) => `${a.model}: ${reason(a)}`).join("; ");
  return `${ending}${ending.endsWith(".") ? "" : "."} Tried before it: ${lines}.`;
}

// AC-20: the records of a call's attempts for a tool's result, in the order made: the name asked, the result (the
// words that AC-29's message gives a failed attempt's reason, or `answered`) and the length in whole seconds. A
// record holds no text of the provider (S-32).
export function attemptRecords(result) {
  const records = result.attempts.map((a) => ({ model: a.model, result: reason(a), seconds: a.seconds }));
  if (result.ok) records.push({ model: result.asked, result: "answered", seconds: result.seconds });
  return records;
}

// The kinds whose model may answer a later call: a busy model, a spent count, a slow answer. A gone name, one not on
// the free tier and an item give the same answer again, or their cause is not known (S-33); whether a model whose
// answer Google blocked answers a later call is not known either (S-34).
const NOTICE_KINDS = ["busy", "limit", "timeout"];

// AC-26: the one line that tells the user that a better model did not answer a call that answered: the failed names
// asked of NOTICE_KINDS that stand above the answering name asked in the stored `best` order, in the order tried, each
// with the words of its reason. Null when there is none, and when the answering name is not in `best`.
export function noticeText(result, best) {
  check(result.ok === true, "a notice needs a call that answered");
  check(Array.isArray(best), "best must be a list of names");
  const answered = best.indexOf(result.asked);
  if (answered < 0) return null;
  const above = result.attempts.filter((a) => {
    const at = best.indexOf(a.model);
    return NOTICE_KINDS.includes(a.kind) && at >= 0 && at < answered;
  });
  if (above.length === 0) return null;
  const names = above.map((a) => `${a.model} (${reason(a)})`).join(", ");
  return mask(`${result.model} wrote this note. Did not answer: ${names}. To ask again later, call absorb with again: true.`, null);
}

// AC-29: each model with its reason in plain words, then the earliest time to try again (a limit's reset, a busy
// answer's Retry-After) in the machine's local time. Google's message stands in a limit's line only, and only when
// the provider's text is kept (S-24). The text is one line and is not cut: a cut would lose the time.
export function failureText(attempts, providerText) {
  check(Array.isArray(attempts) && attempts.length > 0, "attempts must be a non-empty list");
  check(PROVIDER_TEXT.includes(providerText), `providerText must be one of ${PROVIDER_TEXT.join(", ")}`);
  const lines = attempts.map((a) => {
    const words = reason(a);
    const google = a.kind === "limit" && providerText === "kept" && a.text ? ` (Google: ${a.text})` : "";
    return `${a.model}: ${words}${google}`;
  });
  const times = attempts
    .map((a) => (a.kind === "limit" ? a.reset : a.kind === "busy" ? a.retryAfter : null))
    .filter((t) => t instanceof Date);
  const earliest = times.length === 0 ? null : new Date(Math.min(...times.map((t) => t.getTime())));
  const when = earliest === null ? "Google gave no time to try again." : `Try again after ${localTime(earliest)} local time.`;
  return mask(`every model failed: ${lines.join("; ")}. ${when}`, null).replace(/[\r\n]+/g, " ");
}

function listFailed(what, key) {
  return { ok: false, detail: detail(`the models list ${what}`, key) };
}

// Every page of the models list, each within the list page's limit. A token seen twice fails, so a broken
// answer cannot page forever; an empty list fails too. Gives `{ok: true, models: [{name, methods}]}` or `{ok: false,
// detail}`.
export async function listModels(config) {
  checkConfig(config);
  const limitMs = config.limits?.listPageMs;
  check(Number.isInteger(limitMs) && limitMs > 0, "config.limits.listPageMs must be a whole number above 0");
  const models = [];
  const tokens = new Set();
  let token = null;
  do {
    const query = token === null ? "" : `&pageToken=${encodeURIComponent(token)}`;
    let response;
    try {
      response = await send(config, "GET", MODELS_PAGE + query, limitMs);
    } catch (e) {
      if (e instanceof RequestTimeout) return listFailed(`gave no answer within ${limitMs} ms`, config.key);
      if (e instanceof ConnectionLost) return listFailed(`connection failed: ${e.message}`, config.key);
      throw e;
    }
    if (response.status !== 200) {
      const error = readError(response.text);
      return listFailed(`answered ${response.status}${error.code ? ` ${error.code}` : ""}${error.message ? `: ${error.message}` : ""}`, config.key);
    }
    let page;
    try {
      page = readModelsPage(response.text);
    } catch (e) {
      return listFailed(`could not be read: ${e.message}`, config.key);
    }
    models.push(...page.models);
    token = page.nextPageToken;
    if (token !== null) {
      if (tokens.has(token)) return listFailed(`gave the page token ${token} twice`, config.key);
      tokens.add(token);
    }
  } while (token !== null);
  if (models.length === 0) return listFailed("is empty", config.key);
  return { ok: true, models };
}

// A model without `supportedGenerationMethods` has none (one of the 70 on 14/12/2026).
function readModelsPage(text) {
  const root = parseJson(text);
  check(isObject(root), "the models list is not JSON");
  check(Array.isArray(root.models), "the models list has no models array");
  const models = root.models.map((m) => {
    check(isObject(m), "a model of the list is not an object");
    check(typeof m.name === "string", "a model of the list has no name");
    check(m.name.startsWith("models/"), `the name ${m.name} has no prefix models/`);
    const methods = m.supportedGenerationMethods ?? [];
    check(Array.isArray(methods) && methods.every((x) => typeof x === "string"), `the supportedGenerationMethods of ${m.name} are not a list of text`);
    return { name: m.name.slice("models/".length), methods: [...methods] };
  });
  const next = typeof root.nextPageToken === "string" && root.nextPageToken !== "" ? root.nextPageToken : null;
  return { models, nextPageToken: next };
}
