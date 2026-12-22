// The steps that absorb and look share: the key, the source, the video item with its upload and delete, the model
// call through the stored order, and the check that the model saw the video.
import { readFileSync } from "node:fs";
import { Failure } from "./failure.js";
import { checkFile, parseSource } from "./source.js";
import { attemptRecords, callModels, noticeText } from "./gemini.js";
import { againOrder, ensureChecked, orderFor, StateFault } from "./models.js";
import { deleteUpload, uploadFile, waitActive } from "./files.js";
import { detail, mask } from "./mask.js";

// A link of this length or more is sampled at 0.25 frames a second (AC-11).
const LONG_SECONDS = 600;

export function readPrompt(name) {
  return readFileSync(new URL(`../prompts/${name}`, import.meta.url), "utf8");
}

// AC-3: the first step of a call; it holds no condition.
export function requireKey(config) {
  if (typeof config.key === "string" && config.key !== "") return;
  throw new Failure({
    step: "key",
    detail:
      "the setting gemini_api_key is not set. Make a key at https://aistudio.google.com/apikey, then set it in the add-on's settings: " +
      "in Claude Code, /plugin, the Installed tab, vidnote, Configure; in the Claude desktop app, Settings, Extensions, vidnote.",
  });
}

// The parsed source; a file is also checked on disk (AC-6, AC-7).
export function readSource(source) {
  const parsed = parseSource(source);
  return parsed.kind === "file" ? checkFile(parsed.path) : parsed;
}

// The video item of a link: AC-11's sampling by its length, or AC-12's range, which replaces it.
export function linkItem(parsed, { lengthSeconds = null, range = null } = {}) {
  if (range !== null) return { type: "video", uri: parsed.link, processing: { type: "static", ...range } };
  if (lengthSeconds !== null && lengthSeconds >= LONG_SECONDS) return { type: "video", uri: parsed.link, processing: { type: "static", fps: 0.25 } };
  return { type: "video", uri: parsed.link };
}

// Uploads a file, gives its video item to `use`, and deletes the copy at Google in every end once it has a name.
export async function withUpload(config, parsed, source, use) {
  const uploaded = await uploadFile(config, parsed, source);
  try {
    const uri = await waitActive(config, uploaded, source);
    return await use({ type: "video", uri, mime_type: parsed.mime });
  } finally {
    await deleteUpload(config, uploaded.name);
  }
}

// S-19: a video token is an entry whose modality is video in any letter case with tokens above 0, in any key of
// usage that ends `_tokens_by_modality`.
function countsVideo(usage) {
  return Object.entries(usage ?? {}).some(
    ([key, list]) =>
      key.endsWith("_tokens_by_modality") &&
      Array.isArray(list) &&
      list.some((e) => e !== null && typeof e === "object" && typeof e.modality === "string" && e.modality.toLowerCase() === "video" && e.tokens > 0),
  );
}

// The model check, then the call through the order of AC-14, or of AC-35 when `again` is true (the names of `best`
// above `upTo`; a call fails here when there is none), then AC-13's check. Gives `{text, model, attempts, notice}`: `attempts` holds the record of
// each attempt of the call, in the order made (AC-20); `notice` is AC-26's line, read against the stored `best`
// order, or null.
export async function ask(config, { wish, again = false, upTo, parts, source, keepProviderText, notify }) {
  if (typeof again !== "boolean") throw new Error(`again must be true or false, got ${again}`);
  let state;
  try {
    state = await ensureChecked(config);
  } catch (error) {
    if (error instanceof StateFault) throw new Failure({ step: "gemini", source, detail: detail(error.message, config.key) });
    throw error;
  }
  const order = again ? againOrder(state, upTo) : orderFor(state, config.plentyFirst, wish);
  if (again && order.length === 0) {
    // AC-35: the kept note is by the first name of the checked `best` order, so no better model can be asked.
    const why = `${upTo} wrote the kept note and stands first in the best order: no better model can write it again. To have it written again, delete the note's file.`;
    throw new Failure({ step: "gemini", source, detail: detail(why, config.key) });
  }
  const result = await callModels(config, { order, parts, limitMs: config.limits.attemptMs, keepProviderText, onAttempt: notify });
  if (!result.ok) {
    // A key that Google refuses fails at step key, which names no source (AC-16, AC-28).
    const detailText = mask(result.detail, config.key);
    throw result.step === "key" ? new Failure({ step: "key", detail: detailText }) : new Failure({ step: result.step, source, detail: detailText });
  }
  if (!countsVideo(result.usage)) {
    throw new Failure({ step: "check", source, detail: detail(`the answer of ${result.model} counts no video token: the model did not see the video`, config.key) });
  }
  return { text: result.text, model: result.model, attempts: attemptRecords(result), notice: noticeText(result, state.best) };
}
