// YouTube's two answers for a link (AC-9, S-16): oEmbed for the title and the author, the watch page for the length
// and the publish date. oEmbed must answer; the watch page may not, and its values are then unknown.
import { request } from "./http.js";
import { detail, mask } from "./mask.js";
import { Failure } from "./failure.js";

const DURATION = /itemprop="duration"\s+content="PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?"/;
const PUBLISHED = /itemprop="datePublished"\s+content="([^"]*)"/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const get = (config, path) => request({ method: "GET", url: config.youtubeBaseUrl + path, limitMs: config.limits.youtubeMs }, [config.youtubeBaseUrl]);

// Whole seconds of `PT<h>H<m>M<s>S`, or null when the tag is missing, unreadable or 0.
export function readLength(page) {
  const m = DURATION.exec(page);
  if (m === null || (m[1] === undefined && m[2] === undefined && m[3] === undefined)) return null;
  const seconds = Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
  return seconds > 0 ? seconds : null;
}

// The first 10 characters of the date when they are yyyy-mm-dd, or null.
export function readPublished(page) {
  const m = PUBLISHED.exec(page);
  if (m === null) return null;
  const date = m[1].slice(0, 10);
  return DATE.test(date) ? date : null;
}

// `{title, author}` of the canonical link; author is null when oEmbed names none. Any answer but a 200 with a title
// fails at step source, naming the link; `source` is the call's source as given.
export async function readOembed(config, link, source) {
  const fail = (why) => new Failure({ step: "source", source, detail: detail(`YouTube gives no title for ${link}: ${why}`, config.key) });
  let response;
  try {
    response = await get(config, `/oembed?url=${encodeURIComponent(link)}&format=json`);
  } catch (error) {
    throw fail(`the oEmbed request failed (${error.message})`);
  }
  if (response.status !== 200) throw fail(`oEmbed answered ${response.status}`);
  let body;
  try {
    body = JSON.parse(response.text);
  } catch {
    throw fail("the oEmbed answer is not JSON");
  }
  const title = body !== null && typeof body === "object" ? body.title : undefined;
  if (typeof title !== "string" || title.trim() === "") throw fail("the oEmbed answer has no title");
  const author = typeof body.author_name === "string" && body.author_name.trim() !== "" ? body.author_name : null;
  return { title, author };
}

// `{lengthSeconds, published}`, each null when unknown. A watch page that does not answer 200 leaves both unknown and
// the call goes on.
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
