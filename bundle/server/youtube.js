// Reads the title and the author of a link from YouTube's oEmbed, and the length and the publish date from the watch
// page, because oEmbed does not give them. A note needs a title; the length and the date may stay unknown.
import { request } from "./http.js";
import { detail, mask } from "./mask.js";
import { Failure } from "./failure.js";
import { parseJson } from "./util.js";

const DURATION = /itemprop="duration"\s+content="PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?"/;
const PUBLISHED = /itemprop="datePublished"\s+content="([^"]*)"/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const get = (config, path) =>
  request(
    { method: "GET", url: config.youtubeBaseUrl + path, limitMs: config.limits.youtubeMs, signal: config.signal },
    [config.youtubeBaseUrl],
  );

// The page gives the length as `PT<h>H<m>M<s>S`. Null when it is missing, unreadable or 0.
export function readLength(page) {
  const m = DURATION.exec(page);
  if (m === null || (m[1] === undefined && m[2] === undefined && m[3] === undefined)) return null;
  const seconds = Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
  return seconds > 0 && Number.isSafeInteger(seconds) ? seconds : null;
}

// The date as the page writes it, with no change of time zone, or null.
export function readPublished(page) {
  const m = PUBLISHED.exec(page);
  if (m === null) return null;
  const date = m[1].slice(0, 10);
  return DATE.test(date) ? date : null;
}

// `link` is the canonical link; `source` is the text that the user gave, for the failure.
export async function readOembed(config, link, source) {
  const fail = (why) =>
    new Failure({ step: "source", source, detail: detail(`YouTube gives no title for ${link}: ${why}`, config.key) });
  let response;
  try {
    response = await get(config, `/oembed?url=${encodeURIComponent(link)}&format=json`);
  } catch (error) {
    throw fail(`the oEmbed request failed (${error.message})`);
  }
  if (response.status !== 200) throw fail(`oEmbed answered ${response.status}`);
  const body = parseJson(response.text);
  if (body === null) throw fail("the oEmbed answer is not JSON");
  const { title } = body;
  if (typeof title !== "string" || title.trim() === "") throw fail("the oEmbed answer has no title");
  const author = typeof body.author_name === "string" && body.author_name.trim() !== "" ? body.author_name : null;
  return { title, author };
}

export async function readWatchPage(config, id) {
  const unknown = { lengthSeconds: null, published: null };
  let response;
  try {
    response = await get(config, `/watch?v=${id}`);
  } catch (error) {
    config.log(mask(`watch page of ${id}: ${error.message}; length and date unknown`, config.key));
    return unknown;
  }
  if (response.status !== 200) {
    config.log(`watch page of ${id}: ${response.status}; length and date unknown`);
    return unknown;
  }
  return { lengthSeconds: readLength(response.text), published: readPublished(response.text) };
}
