// The Gemini client: asks the models of an order one after the other until one answers. A failed call is a result, not
// an exception, so that the caller can name every attempt.
import { request, RequestTimeout, ConnectionLost } from "./http.js";
import { detail, mask } from "./mask.js";
import { endSentence, isObject, localDate, oneLine, parseJson } from "./util.js";

const INTERACTIONS = "/v1beta/interactions";
const MODELS = "/v1beta/models";
// The largest page size: one page holds all names today.
const MODELS_PAGE = "/v1beta/models?pageSize=1000";
// A fault of the moment on the way to the model or in it, whatever its 5xx status is: a later call can pass.
const isBusy = (status) => status === 408 || (status >= 500 && status < 600);
// The code when Google blocks an answer that repeats known text. The cause is the model's answer, not the request, so
// another model may still answer.
const RECITATION = "recitation";
// Google can answer 200 and still give an error in the body. These codes are read like the matching HTTP status.
const INCOMPLETE_CODES = new Set([
  "service_unavailable",
  "not_found",
  "too_many_requests",
  "quota_exceeded",
  RECITATION,
]);
const DEFAULT_RETRY_AFTER_MS = 60_000;
const PACIFIC = "America/Los_Angeles";
const KEY_SETTING = "gemini_api_key";

const codeOf = (error) =>
  typeof error.code === "string" ? error.code : typeof error.code === "number" ? String(error.code) : "";
const stringOf = (v) => (typeof v === "string" ? v : "");
// The HTTP status with the code of the body, once: one form of Google's errors gives the status again as the code.
export const withCode = (status, code) =>
  code === "" || code === String(status) ? String(status) : `${status} ${code}`;

// Google sends an error as an object `{"error": {...}}` or as a list `[{"error": {...}}]`, and its code as a string or a
// number. A body in neither form gives its text as the message.
export function readError(text) {
  let root = parseJson(text);
  if (Array.isArray(root) && root.length > 0) root = root[0];
  const error = isObject(root) ? root.error : null;
  if (!isObject(error)) return { code: "", message: String(text ?? "").trim(), apiKeyInvalid: false };
  const apiKeyInvalid =
    Array.isArray(error.details) && error.details.some((d) => isObject(d) && d.reason === "API_KEY_INVALID");
  return { code: codeOf(error), message: stringOf(error.message), apiKeyInvalid };
}

// The error in the body of a 200 that did not complete: `errors[0]` is the documented form, `error` the other one. Null
// when there is no error with a code.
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
  check(
    Number.isInteger(usage[field]) && usage[field] >= 0,
    `the usage's ${field} is missing or not a whole number >= 0`,
  );
}

// Throws when a 200 does not hold a usable answer. The usage is given whole: the caller checks it for video tokens.
function readAnswer(text) {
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
  check(typeof root.model === "string" && root.model.trim() !== "", "the answer's model is missing or blank");
  check(isObject(root.usage), "the answer has no usage object");
  for (const field of ["total_input_tokens", "total_output_tokens", "total_thought_tokens"]) tokens(root.usage, field);
  return { text: out, model: root.model, usage: root.usage };
}

// The wall time of an instant in a zone, as numbers.
function wallTime(date, timeZone) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(date);
  const n = (type) => Number(parts.find((p) => p.type === type).value);
  return {
    year: n("year"),
    month: n("month"),
    day: n("day"),
    hour: n("hour"),
    minute: n("minute"),
    second: n("second"),
  };
}

// Google resets the daily count at midnight Pacific time. The time zone's offset is read at a guess, then once more at
// the corrected guess, because a daylight-saving change can lie between the two. The change is never at midnight.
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

// Google sends Retry-After in whole seconds. The date form that HTTP also allows gives null.
function retryAfter(headers, now) {
  const value = headers["retry-after"];
  if (typeof value !== "string" || !/^[0-9]{1,9}$/.test(value.trim())) return null;
  return new Date(now.getTime() + Number(value.trim()) * 1000);
}

// yyyy-mm-dd HH:MM in the time zone of this computer, rounded up to a whole minute: a time to try again that is cut to its
// minute has often passed already.
export function localTime(date) {
  const minute = new Date(Math.ceil(date.getTime() / 60_000) * 60_000);
  return `${localDate(minute)} ${minute.toTimeString().slice(0, 5)}`;
}

const headersOf = (key) => ({ "x-goog-api-key": key, "content-type": "application/json" });

function send(config, method, path, limitMs, body) {
  const { geminiBaseUrl: base, key, signal } = config;
  return request({ method, url: base + path, headers: headersOf(key), body, limitMs, signal }, [base]);
}

// Asks one model. `next` says whether another model may do better; when not, `end` holds the failure of the whole call.
async function attempt(config, model, body, limitMs, keepProviderText) {
  const key = config.key;
  const kept = (text) => (keepProviderText ? detail(text, key) : "");
  const made = (kind, status, text, extra = {}) => ({
    model,
    kind,
    daily: false,
    status,
    reset: null,
    retryAfter: null,
    text,
    ...extra,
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
    if (error.message.includes("limit: 0") && error.message.includes("Free Tier"))
      return made("not_free", statusText, text);
    if (error.code === "quota_exceeded" || error.message.toLowerCase().includes("per day")) {
      return made("limit", statusText, text, { daily: true, reset: nextPacificMidnight(now) });
    }
    return made("limit", statusText, text, {
      reset: retryAfter(response.headers, now) ?? new Date(now.getTime() + DEFAULT_RETRY_AFTER_MS),
    });
  };

  if (status === 200) {
    const incomplete = readIncomplete(response.text);
    if (incomplete !== null && INCOMPLETE_CODES.has(incomplete.code)) {
      const statusText = `200 ${incomplete.code}`;
      const text = kept(incomplete.message);
      if (incomplete.code === "service_unavailable") return { failed: busy(statusText, text), next: true };
      if (incomplete.code === "not_found") return { failed: made("gone", statusText, text), next: true };
      if (incomplete.code === RECITATION) return { failed: made("recitation", statusText, text), next: true };
      return { failed: limit(incomplete, statusText, text), next: true };
    }
    try {
      return { answer: readAnswer(response.text) };
    } catch (e) {
      // This model gave no usable answer; another one may.
      return { failed: made("item", "200", kept(e.message)), next: true };
    }
  }

  const error = readError(response.text);
  const statusText = withCode(status, error.code);
  const text = kept(error.message);
  if (status === 429) return { failed: limit(error, statusText, text), next: true };
  if (status === 404) return { failed: made("gone", statusText, text), next: true };
  if (isBusy(status)) return { failed: busy(statusText, text), next: true };
  if (status === 401 || status === 403 || (status === 400 && error.apiKeyInvalid)) {
    return keyCheck(config, model, status, statusText, text, limitMs, made, line);
  }
  if (status === 400 && error.code === RECITATION) return { failed: made("recitation", statusText, text), next: true };
  // One model can refuse a video that the next one takes, and a refusal costs no time.
  if (status === 400) return { failed: made("rejected", statusText, text), next: true };
  return {
    failed: made("item", statusText, text),
    next: false,
    end: { step: "gemini", detail: line(statusText, text) },
  };
}

// Google can answer 403 both for a bad key and for a video that it cannot open. The models list needs only the key:
// when it refuses too, the key is bad; when it answers 200, the video is the cause.
async function keyCheck(config, model, status, statusText, text, limitMs, made, line) {
  let checkStatus;
  try {
    const probe = await send(config, "GET", MODELS, limitMs);
    if (probe.status === 200) {
      const end = detail(
        `Google cannot open the video: ${model} answered ${statusText}, and the key is good`,
        config.key,
      );
      return { failed: made("item", statusText, text), next: false, end: { step: "gemini", detail: end } };
    }
    if (probe.status === 401 || probe.status === 403 || (probe.status === 400 && readError(probe.text).apiKeyInvalid)) {
      const end = detail(
        `Google refused the key: change the setting ${KEY_SETTING} in the plugin's settings (${line(statusText, text)})`,
        config.key,
      );
      return { next: false, end: { step: "key", detail: end } };
    }
    checkStatus = String(probe.status);
  } catch (e) {
    if (e instanceof RequestTimeout) checkStatus = "timeout";
    else if (e instanceof ConnectionLost) checkStatus = "connection failed";
    else throw e;
  }
  // The cause stays unknown, so the kind says nothing lasting about the model.
  const end = detail(`${model}: ${status} refused, the key check answered ${checkStatus}`, config.key);
  return { failed: made("busy", statusText, text), next: false, end: { step: "gemini", detail: end } };
}

// Gives `{ok: true, text, model, usage, asked, seconds, attempts}`, or `{ok: false, step, detail, attempts}` with step
// `key` or `gemini`. `asked` is the name in `order`; `model` is the name in Google's answer, which can differ.
// `attempts` holds the failed attempts in the order made: `reset` is the time when a spent limit comes back,
// `retryAfter` the time that a busy model asked for. Google's own text is left out unless `keepProviderText` is true.
export async function callModels(config, { order, parts, limitMs, keepProviderText, onAttempt }) {
  const attempts = [];
  for (const [index, model] of order.entries()) {
    onAttempt({ model, number: index + 1, total: order.length });
    const body = JSON.stringify({ model, input: parts, generation_config: { thinking_level: "high" } });
    const started = config.now();
    const result = await attempt(config, model, body, limitMs, keepProviderText);
    // A clock that was set back during the attempt gives 0, never a negative length.
    const seconds = Math.max(0, Math.round((config.now().getTime() - started.getTime()) / 1000));
    const status = result.answer
      ? "200"
      : result.failed
        ? result.failed.status
        : result.end.step === "key"
          ? "key refused"
          : "refused";
    config.log(mask(`attempt ${model}: ${status} in ${seconds} s`, config.key));
    if (result.answer) return { ok: true, ...result.answer, asked: model, seconds, attempts };
    if (!result.next) {
      const text = endText(result.end.detail, attempts);
      if (result.failed) attempts.push({ ...result.failed, seconds });
      return { ok: false, step: result.end.step, detail: text, attempts };
    }
    attempts.push({ ...result.failed, seconds });
  }
  return { ok: false, step: "gemini", detail: failureText(attempts, keepProviderText), attempts };
}

const REASONS = {
  busy: () => "busy",
  limit: (a) => (a.daily ? "the daily count is spent" : "a count is spent for now"),
  gone: () => "no longer offered",
  not_free: () => "not on the free tier",
  timeout: () => "too slow",
  item: () => "gave no answer",
  recitation: () => "Google blocked its answer (recitation)",
  rejected: () => "refused the request",
};

function reason(attempt) {
  return REASONS[attempt.kind](attempt);
}

// The text of the attempt that ended the call, then each attempt made before it with its reason.
function endText(ending, before) {
  if (before.length === 0) return ending;
  const lines = before.map((a) => `${a.model}: ${reason(a)}`).join("; ");
  return `${endSentence(ending)} Tried before it: ${lines}.`;
}

// The attempts as a tool's result shows them, in the order made, with no text from Google.
export function attemptRecords(result) {
  const records = result.attempts.map((a) => ({ model: a.model, result: reason(a), seconds: a.seconds }));
  if (result.ok) records.push({ model: result.asked, result: "answered", seconds: result.seconds });
  return records;
}

// Which model gave the answer and which failed before it, for a failure that comes after an answer. `records` are those of
// attemptRecords.
export function answeredText(records) {
  const failed = records.slice(0, -1).map((r) => `${r.model} (${r.result})`);
  const after = failed.length === 0 ? "" : `, after ${failed.join(", ")}`;
  return `The answer came from ${records.at(-1).model}${after}.`;
}

// The earliest time that Google gave for one of the failed attempts, or null.
function earliestRetry(attempts) {
  const times = attempts
    .map((a) => (a.kind === "limit" ? a.reset : a.kind === "busy" ? a.retryAfter : null))
    .filter((t) => t instanceof Date);
  return times.length === 0 ? null : new Date(Math.min(...times));
}

// The kinds of failure that pass with time. For the other kinds a later call would fail the same way, or nobody knows.
const NOTICE_KINDS = ["busy", "limit", "timeout"];

// One line that tells the user which better models failed and may answer later. Null when there is none. "Better" means
// higher in the best order, also when the call went through the other order.
export function noticeText(result, best) {
  const answered = best.indexOf(result.asked);
  if (answered < 0) return null;
  const above = result.attempts.filter((a) => {
    const at = best.indexOf(a.model);
    return NOTICE_KINDS.includes(a.kind) && at >= 0 && at < answered;
  });
  if (above.length === 0) return null;
  const names = above.map((a) => `${a.model} (${reason(a)})`).join(", ");
  const time = earliestRetry(above);
  const advice =
    time === null
      ? "To ask again later, call absorb with again: true."
      : `To ask again, call absorb with again: true after ${localTime(time)} local time.`;
  return `${result.model} wrote this note. Did not answer: ${names}. ${advice}`;
}

// Each model with its reason, then the earliest time to try again. Google's own message is added only for a spent
// limit, because it gives the limit's size, and for a refused request, because only it can say what is wrong. The text is
// not cut to a length: a cut would lose the time at its end.
export function failureText(attempts, keepProviderText) {
  const lines = attempts.map((a) => {
    const words = a.kind === "rejected" ? a.status : reason(a);
    const isShown = keepProviderText && (a.kind === "limit" || a.kind === "rejected");
    const google = isShown && a.text ? ` (Google: ${a.text})` : "";
    return `${a.model}: ${words}${google}`;
  });
  const earliest = earliestRetry(attempts);
  const when =
    earliest === null ? "Google gave no time to try again." : `Try again after ${localTime(earliest)} local time.`;
  return oneLine(mask(`every model failed: ${lines.join("; ")}. ${when}`, null));
}

function listFailed(what, key) {
  return { ok: false, detail: detail(`the models list ${what}`, key) };
}

// Reads every page of the models list. A page token seen twice fails, so that a broken answer cannot page forever.
// Gives `{ok: true, models: [{name, methods}]}` or `{ok: false, detail}`.
export async function listModels(config) {
  const limitMs = config.limits.listPageMs;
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
      return listFailed(
        `answered ${withCode(response.status, error.code)}${error.message ? `: ${error.message}` : ""}`,
        config.key,
      );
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

// Google leaves out `supportedGenerationMethods` for some models.
function readModelsPage(text) {
  const root = parseJson(text);
  check(isObject(root), "the models list is not JSON");
  check(Array.isArray(root.models), "the models list has no models array");
  const models = root.models.map((m) => {
    check(isObject(m), "a model of the list is not an object");
    check(typeof m.name === "string", "a model of the list has no name");
    check(/^models\/./.test(m.name), `the name "${m.name}" is not models/<name>`);
    const methods = m.supportedGenerationMethods ?? [];
    check(
      Array.isArray(methods) && methods.every((x) => typeof x === "string"),
      `the supportedGenerationMethods of ${m.name} are not a list of strings`,
    );
    return { name: m.name.slice("models/".length), methods: [...methods] };
  });
  const next = typeof root.nextPageToken === "string" && root.nextPageToken !== "" ? root.nextPageToken : null;
  return { models, nextPageToken: next };
}
