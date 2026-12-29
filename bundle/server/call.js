// The steps that the tools absorb and look share, from the key check to the check that the model saw the video.
import { readFileSync } from "node:fs";
import { Failure, extended } from "./failure.js";
import { checkFile, parseSource } from "./source.js";
import { answeredText, attemptRecords, callModels, noticeText } from "./gemini.js";
import { againOrder, ensureChecked, orderFor, StateFault } from "./models.js";
import { deleteUpload, uploadFile, waitActive } from "./files.js";
import { detail, mask } from "./mask.js";
import { isObject } from "./util.js";

const LONG_SECONDS = 600;

// A long video is sampled at 0.25 frames a second, so that it costs fewer tokens. A length of null is unknown.
const sampling = (lengthSeconds) =>
  lengthSeconds !== null && lengthSeconds >= LONG_SECONDS ? { processing: { type: "static", fps: 0.25 } } : {};

export function readPrompt(name) {
  return readFileSync(new URL(`../prompts/${name}`, import.meta.url), "utf8");
}

const WHERE_TO_SET =
  "in the plugin's settings: in Claude Code, /plugin, the Installed tab, vidnote, Configure; in the Claude desktop app, Settings, Extensions, vidnote.";

// Runs before anything else in absorb and look, so that a wrong setting costs no request.
export function requireSettings(config, source) {
  if (typeof config.key !== "string" || config.key === "") {
    throw new Failure({
      step: "key",
      detail: `the setting gemini_api_key is not set. Make a key at https://aistudio.google.com/apikey, then set it ${WHERE_TO_SET}`,
    });
  }
  if (config.minutesPerModelError !== null) {
    throw new Failure({ step: "gemini", source, detail: `${config.minutesPerModelError}. Change it ${WHERE_TO_SET}` });
  }
}

export function readSource(source) {
  const parsed = parseSource(source);
  return parsed.kind === "file" ? checkFile(parsed) : parsed;
}

// The video item of a link. A range replaces the sampling by length.
export function linkItem(parsed, { lengthSeconds = null, range = null } = {}) {
  if (range !== null) return { type: "video", uri: parsed.link, processing: { type: "static", ...range } };
  return { type: "video", uri: parsed.link, ...sampling(lengthSeconds) };
}

// Uploads a file and gives its video item and its length to `use`. The copy at Google is deleted also when `use` fails.
// A file is often a screen recording, and Google asks for the high resolution to read small text in a video. At that
// resolution a long file at the default 1 frame a second passes the free limit of tokens a minute.
export async function withUpload(config, parsed, source, use) {
  const uploaded = await uploadFile(config, parsed, source);
  try {
    const { uri, lengthSeconds } = await waitActive(config, uploaded, source);
    const video = { type: "video", uri, mime_type: parsed.mime, resolution: "high", ...sampling(lengthSeconds) };
    return await use(video, lengthSeconds);
  } finally {
    await deleteUpload(config, uploaded.name);
  }
}

// Google splits its token counts over several lists of `usage` (input, cached and so on), and a video entry in any of
// them shows that the model saw the video.
function countsVideo(usage) {
  return Object.entries(usage).some(
    ([key, list]) =>
      key.endsWith("_tokens_by_modality") &&
      Array.isArray(list) &&
      list.some(
        (e) => isObject(e) && typeof e.modality === "string" && e.modality.toLowerCase() === "video" && e.tokens > 0,
      ),
  );
}

// Gives the models of a call as `{order, best}`: `order` as they are asked, `best` the best order. With `again`, only the
// models above `upTo` in the best order are asked. It comes before the upload of a file, so that a call that no model can
// answer uploads nothing.
export async function chooseModels(config, { orderChoice, again = false, upTo, source }, notify) {
  let state;
  try {
    state = await ensureChecked(config, notify);
  } catch (error) {
    if (error instanceof StateFault)
      throw new Failure({ step: "gemini", source, detail: detail(error.message, config.key) });
    throw error;
  }
  const order = again ? againOrder(state, upTo) : orderFor(state, config.plentyFirst, orderChoice);
  if (again && order.length === 0) {
    const why = `${upTo} wrote the saved note and stands first in the best order: no better model can write it again. To have it written again, delete the note's file.`;
    throw new Failure({ step: "gemini", source, detail: detail(why, config.key) });
  }
  return { order, best: state.best };
}

// Asks the chosen models in order until one answers. Gives `{text, model, attempts, notice}`; `notice` is null when there
// is nothing to tell the user. An answer that counts no video token is refused: a model that could not open the video
// can still answer, with an invented text.
export async function ask(config, { models, parts, source, keepProviderText, notify }) {
  const result = await callModels(config, {
    order: models.order,
    parts,
    limitMs: config.limits.attemptMs,
    keepProviderText,
    onAttempt: notify,
  });
  if (!result.ok) {
    // A failure at step key names no source: the key is wrong for every source.
    const detailText = mask(result.detail, config.key);
    throw result.step === "key"
      ? new Failure({ step: "key", detail: detailText })
      : new Failure({ step: result.step, source, detail: detailText });
  }
  const attempts = attemptRecords(result);
  if (!countsVideo(result.usage)) {
    const why = "the answer counts no video token: the model did not see the video";
    throw extended({ step: "check", source, detail: why }, answeredText(attempts));
  }
  return { text: result.text, model: result.model, attempts, notice: noticeText(result, models.best) };
}
