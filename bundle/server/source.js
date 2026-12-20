// The rules of a source: a YouTube link or a video file. Every refusal is a Failure at step source that names the
// source as given.
import { accessSync, constants, lstatSync } from "node:fs";
import { extname, isAbsolute } from "node:path";
import { Failure } from "./failure.js";

const HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be"]);
const ID = /^[A-Za-z0-9_-]{11}$/;
const SHORTS_OR_LIVE = /^\/(?:shorts|live)\/([^/]*)$/;
const MIME = Object.freeze({ ".mp4": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm" });

const refuse = (source, detail) => new Failure({ step: "source", source, detail });

// A link is a source that starts http:// or https:// in any letter case; anything else is a file path.
const isLink = (text) => /^https?:\/\//i.test(text);

function linkFault(text) {
  if (/[\s\\]/.test(text)) return "it holds a space or a backslash";
  let url;
  try {
    url = new URL(text);
  } catch {
    return "it is not a web address";
  }
  // The authority is read from the text: new URL drops a default port and keeps no trace of it.
  const authority = text.slice(text.indexOf("//") + 2).split(/[/?#]/)[0];
  if (authority.includes("@") || url.username !== "" || url.password !== "") return "it has a user part";
  if (authority.includes(":") || url.port !== "") return "it has a port";
  if (!HOSTS.has(url.hostname)) return `the host ${url.hostname} is not youtube.com, www.youtube.com, m.youtube.com or youtu.be`;
  let id;
  if (url.hostname === "youtu.be") {
    id = url.pathname.slice(1);
  } else if (url.pathname === "/watch") {
    const values = url.searchParams.getAll("v");
    if (values.length !== 1) return values.length === 0 ? "it has no v parameter" : "it has more than one v parameter";
    id = values[0];
  } else {
    const match = SHORTS_OR_LIVE.exec(url.pathname);
    if (match === null) return "its path is not /watch, /shorts/<id> or /live/<id>";
    id = match[1];
  }
  if (!ID.test(id)) return "its video id is not 11 characters of A-Z, a-z, 0-9, _ and -";
  return { id };
}

function fileFault(path) {
  if (!isAbsolute(path)) return "the path is not absolute";
  if (extname(path) === "") return "the file has no extension; .mp4, .mov and .webm are taken";
  if (!Object.hasOwn(MIME, extname(path).toLowerCase())) return `the extension ${extname(path)} is not .mp4, .mov or .webm`;
  return null;
}

// A link gives { kind: "link", id, link }; a file path gives { kind: "file", path, mime } by its extension. The disk is
// not read here: see checkFile.
export function parseSource(text) {
  if (typeof text !== "string") throw new TypeError("source must be a text");
  if (isLink(text)) {
    const result = linkFault(text);
    if (typeof result === "string") throw refuse(text, `${text} is not a link this add-on takes: ${result}`);
    return { kind: "link", id: result.id, link: `https://www.youtube.com/watch?v=${result.id}` };
  }
  const fault = fileFault(text);
  if (fault !== null) throw refuse(text, `${text} is not a video file this add-on takes: ${fault}`);
  return { kind: "file", path: text, mime: MIME[extname(text).toLowerCase()] };
}

// The file as it is on disk: a regular file that can be read, never a symbolic link (lstat does not follow one).
export function checkFile(path) {
  const fault = fileFault(path);
  if (fault !== null) throw refuse(path, `${path} is not a video file this add-on takes: ${fault}`);
  let stat;
  try {
    stat = lstatSync(path);
  } catch (error) {
    const why = error.code === "ENOENT" ? "the file does not exist" : `the file cannot be looked at (${error.code})`;
    throw refuse(path, `${path} is not a video file this add-on takes: ${why}`);
  }
  if (stat.isSymbolicLink()) throw refuse(path, `${path} is a symbolic link; give the path of the file itself`);
  if (stat.isDirectory()) throw refuse(path, `${path} is a folder, not a file`);
  if (!stat.isFile()) throw refuse(path, `${path} is not a regular file`);
  try {
    accessSync(path, constants.R_OK);
  } catch {
    throw refuse(path, `${path} cannot be read`);
  }
  return { kind: "file", path, mime: MIME[extname(path).toLowerCase()] };
}

const whole = (value) => Number.isInteger(value) && value >= 0;

// The range of a look: null when none is given, else the two offsets as strings. `source` is for the Failure.
export function checkRange(kind, from, to, source) {
  if (from === undefined && to === undefined) return null;
  if (from === undefined || to === undefined) throw refuse(source, "from and to come together: give both or neither");
  if (!whole(from) || !whole(to)) throw refuse(source, "from and to are whole seconds, 0 or more");
  if (!(from < to)) throw refuse(source, `from must be below to, got from ${from} and to ${to}`);
  if (kind !== "link") throw refuse(source, "a range works on a link only");
  return { start_offset: `${from}s`, end_offset: `${to}s` };
}
