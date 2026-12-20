// The mask of every text that leaves the server but a note (a result, a failure, a log line): the key's value and any
// text that starts "AIza" are hidden. A detail is also one line and at most 200 code points.
const GOOGLE_KEY = /AIza[^\s"'\\]*/g;
const MASKED_GOOGLE_KEY = "AIza***";
const MASKED_KEY = "***";
const LINE_BREAK = /\r\n|[\n\u000B\u000C\r\u0085\u2028\u2029]/g;
const MAX_DETAIL = 200;

function checkText(text) {
  if (typeof text !== "string") throw new TypeError(`text must be a string, got ${typeof text}`);
}

// The text as a list of pieces; a masked piece is already hidden and is never cut, so a cut cannot leave the start of
// a key that a second mask would grow back.
function pieces(text, key) {
  checkText(text);
  const out = [];
  const plain = (part) => {
    let at = 0;
    for (const match of part.matchAll(GOOGLE_KEY)) {
      if (match.index > at) out.push({ text: part.slice(at, match.index), masked: false });
      out.push({ text: MASKED_GOOGLE_KEY, masked: true });
      at = match.index + match[0].length;
    }
    if (at < part.length) out.push({ text: part.slice(at), masked: false });
  };
  if (typeof key !== "string" || key === "") {
    plain(text);
    return out;
  }
  const parts = text.split(key);
  parts.forEach((part, index) => {
    if (index > 0) out.push({ text: MASKED_KEY, masked: true });
    plain(part);
  });
  return out;
}

export function mask(text, key) {
  return pieces(text, key).map((p) => p.text).join("");
}

export function detail(text, key) {
  checkText(text);
  const oneLine = text.replaceAll("\u0000", "\uFFFD").replace(LINE_BREAK, " ");
  let room = MAX_DETAIL;
  let out = "";
  for (const piece of pieces(oneLine, key)) {
    const points = [...piece.text];
    if (points.length <= room) {
      out += piece.text;
      room -= points.length;
    } else {
      if (!piece.masked) out += points.slice(0, room).join("");
      break;
    }
  }
  return out;
}
