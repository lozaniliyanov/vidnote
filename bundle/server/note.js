// The note: its name, its header, the check of its body, the look for a link's note, the write that never replaces,
// and the replace of a note written again.
import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, link as fsLink, lstat, mkdir, readdir, rename as fsRename, rm, writeFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { Failure } from "./failure.js";

const pad = (n, width) => String(n).padStart(width, "0");

// The machine's local date of a time: one read of the clock gives the date of a whole call.
export function localDate(now) {
  return `${pad(now.getFullYear(), 4)}-${pad(now.getMonth() + 1, 2)}-${pad(now.getDate(), 2)}`;
}

// `source` is the result of parseSource.
export function noteName(source, now) {
  const date = localDate(now);
  if (source.kind === "link") return `${date}-${source.id}.md`;
  const stem = basename(source.path, extname(source.path)).replace(/[^A-Za-z0-9_-]/gu, "-");
  return `${date}-${stem}.md`;
}

const KEYS = ["title", "link", "file", "author", "published", "absorbed", "length", "model", "project"];

function required(fields, key) {
  if (typeof fields[key] !== "string" || fields[key].trim() === "") throw new Error(`header: ${key} must be a non-blank text`);
}

// The header is written by code: front matter whose values are JSON strings, so no text can break it. A key whose
// value is unknown is left out. `lengthSeconds` is a whole number of seconds.
export function header(fields) {
  for (const key of ["title", "absorbed", "model"]) required(fields, key);
  const hasLink = fields.link !== undefined && fields.link !== null;
  const hasFile = fields.file !== undefined && fields.file !== null;
  if (hasLink === hasFile) throw new Error("header: give link or file, one of the two");
  required(fields, hasLink ? "link" : "file");
  const lines = [];
  const put = (key, value) => lines.push(`${key}: ${JSON.stringify(value)}`);
  const optional = (key) => {
    const value = fields[key];
    if (value === undefined || value === null || (typeof value === "string" && value.trim() === "")) return;
    if (typeof value !== "string") throw new Error(`header: ${key} must be a text`);
    put(key, value);
  };
  put("title", fields.title);
  put(hasLink ? "link" : "file", hasLink ? fields.link : fields.file);
  optional("author");
  optional("published");
  put("absorbed", fields.absorbed);
  if (fields.lengthSeconds !== undefined && fields.lengthSeconds !== null) {
    if (!Number.isInteger(fields.lengthSeconds) || fields.lengthSeconds < 0) throw new Error("header: length must be a whole number of seconds, 0 or more");
    put("length", `${fields.lengthSeconds} s`);
  }
  put("model", fields.model);
  optional("project");
  return ["---", ...lines, "---", ""].join("\n");
}

// The file is the header, one empty line, the body and one newline.
export function noteText(headerText, body) {
  return `${headerText}\n${body}\n`;
}

// The keys of a written header, or null when the text has no such header: the keys come in the order of KEYS, each
// once, each value a JSON string.
export function readHeader(text) {
  const lines = text.split(/\r?\n/);
  if (lines[0] !== "---") return null;
  const found = {};
  let last = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i] === "---") return Object.keys(found).length === 0 ? null : found;
    const colon = lines[i].indexOf(": ");
    if (colon < 0) return null;
    const key = lines[i].slice(0, colon);
    const at = KEYS.indexOf(key);
    if (at <= last) return null;
    let value;
    try {
      value = JSON.parse(lines[i].slice(colon + 2));
    } catch {
      return null;
    }
    if (typeof value !== "string") return null;
    found[key] = value;
    last = at;
  }
  return null;
}

const SECTIONS = ["Summary", "Points", "Names", "Unclear", "Exact text"];

const fenceRun = (bare) => {
  let n = 0;
  while (n < bare.length && bare[n] === bare[0]) n++;
  return n;
};

function firstFault(lines) {
  const found = [];
  let fence = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const bare = line.trim();
    if (fence !== null) {
      if (bare !== "" && bare[0] === fence.char && fenceRun(bare) === bare.length && bare.length >= fence.length) fence = null;
      continue;
    }
    if (bare.startsWith("```") || bare.startsWith("~~~")) {
      fence = { char: bare[0], length: fenceRun(bare) };
      continue;
    }
    if (line.startsWith("# ")) return `title heading at line ${i + 1}`;
    if (line.startsWith("## ")) {
      const name = line.slice(3).trim();
      if (!SECTIONS.includes(name)) return `unknown heading ${name} at line ${i + 1}`;
      found.push(name);
    }
  }
  for (const name of SECTIONS) if (!found.includes(name)) return `missing heading ${name}`;
  for (const name of SECTIONS) if (found.indexOf(name) !== found.lastIndexOf(name)) return `heading ${name} twice`;
  for (let i = 0; i < found.length; i++) if (found[i] !== SECTIONS[i]) return `${found[i]} before ${SECTIONS[i]}`;
  return null;
}

// AC-23's faults only. The body is read with CRLF as LF and one final newline dropped; that text comes back.
export function checkBody(text, source) {
  let body = text.replaceAll("\r\n", "\n");
  if (body.endsWith("\n")) body = body.slice(0, -1);
  const fault = firstFault(body.split("\n"));
  if (fault !== null) throw new Failure({ step: "check", source, detail: `the answer is not a note: ${fault}` });
  return body;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

// The name of the note of a link under any date, the newest when there are several, or null. Only regular files count.
export async function findNoteOfLink(folder, id) {
  let names;
  try {
    names = await readdir(folder);
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
    throw error;
  }
  const ending = `-${id}.md`;
  const matching = names
    .filter((n) => n.length === 10 + ending.length && DATE.test(n.slice(0, 10)) && n.slice(10) === ending)
    .sort()
    .reverse();
  for (const name of matching) {
    const stat = await lstat(join(folder, name));
    if (stat.isFile()) return name;
  }
  return null;
}

function checkName(name) {
  if (name === "" || name !== basename(name) || name.includes("\\") || name.startsWith(".") || !name.endsWith(".md")) {
    throw new Error(`the note name must be a plain file name that ends .md and does not start with a dot, got "${name}"`);
  }
}

const writeFailure = (folder, why) => new Failure({ step: "write", source: folder, detail: `the notes folder ${folder} cannot be written: ${why}` });

// The note is written to a temporary file in the folder, then put in place with a hard link, which never replaces a
// file. A file system with no hard links gets a copy with COPYFILE_EXCL, which refuses a taken name the same way.
// `link` is a parameter so that a test can stand in for such a file system.
export async function writeNote(folder, name, text, link = fsLink) {
  checkName(name);
  try {
    await mkdir(folder, { recursive: true });
  } catch (error) {
    throw writeFailure(folder, `${error.code ?? error.message}`);
  }
  const temporary = join(folder, `.${randomBytes(8).toString("hex")}.tmp`);
  const target = join(folder, name);
  try {
    try {
      await writeFile(temporary, text, { flag: "wx" });
    } catch (error) {
      throw writeFailure(folder, `${error.code ?? error.message}`);
    }
    try {
      await link(temporary, target);
    } catch (error) {
      if (error.code === "EEXIST") return { status: "taken", name };
      try {
        await copyFile(temporary, target, constants.COPYFILE_EXCL);
      } catch (copyError) {
        if (copyError.code === "EEXIST") return { status: "taken", name };
        throw writeFailure(folder, `${copyError.code ?? copyError.message}`);
      }
    }
    return { status: "written", name };
  } finally {
    await rm(temporary, { force: true });
  }
}

// AC-35: the one write that replaces a file. The note is written to a temporary file in the folder, then renamed over
// the name in one step; a name that is not there yet is written the same way. The temporary file is removed in every
// end. `rename` is a parameter so that a test can make the rename fail.
export async function replaceNote(folder, name, text, rename = fsRename) {
  checkName(name);
  try {
    await mkdir(folder, { recursive: true });
  } catch (error) {
    throw writeFailure(folder, `${error.code ?? error.message}`);
  }
  const temporary = join(folder, `.${randomBytes(8).toString("hex")}.tmp`);
  try {
    try {
      await writeFile(temporary, text, { flag: "wx" });
      await rename(temporary, join(folder, name));
    } catch (error) {
      throw writeFailure(folder, `${error.code ?? error.message}`);
    }
    return { status: "written", name };
  } finally {
    await rm(temporary, { force: true });
  }
}
