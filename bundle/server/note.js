// The note file: its name, its header, the check of its body, and the ways to find, write and replace it.
import { constants } from "node:fs";
import { copyFile, link, lstat, readdir, readFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { Failure } from "./failure.js";
import { localDate, parseJson, replaceFile, writeWhole } from "./util.js";

// Letters, their marks and digits of every script stay, so that two names in Cyrillic do not become one row of dashes.
// NFC, because macOS can give a letter and its accent as two characters.
const fileStem = (path) =>
  basename(path, extname(path))
    .normalize("NFC")
    .replace(/[^\p{L}\p{M}\p{N}_-]/gu, "-");

// The stem that versions before 0.4.0 gave: their notes still have it in their names.
const oldFileStem = (path) => basename(path, extname(path)).replace(/[^A-Za-z0-9_-]/gu, "-");

// `source` is the result of parseSource.
export function noteName(source, now) {
  return `${localDate(now)}-${source.kind === "link" ? source.id : fileStem(source.path)}.md`;
}

const KEYS = ["title", "link", "file", "author", "published", "absorbed", "length", "model", "project"];

// The header is YAML front matter whose values are JSON strings, so a title with quotes or line breaks cannot break it.
// A key whose value is unknown is left out.
export function header(fields) {
  const lines = [];
  const put = (key, value) => lines.push(`${key}: ${JSON.stringify(value)}`);
  const optional = (key) => {
    const value = fields[key];
    if (value === undefined || value === null || value.trim() === "") return;
    put(key, value);
  };
  put("title", fields.title);
  optional("link");
  optional("file");
  optional("author");
  optional("published");
  put("absorbed", fields.absorbed);
  if (fields.lengthSeconds !== undefined && fields.lengthSeconds !== null) {
    put("length", `${fields.lengthSeconds} s`);
  }
  put("model", fields.model);
  optional("project");
  return ["---", ...lines, "---", ""].join("\n");
}

export function noteText(headerText, body) {
  return `${headerText}\n${body}\n`;
}

// Reads only a header in the form that `header` writes. Other front matter, such as one written by hand, gives null.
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
    const value = parseJson(lines[i].slice(colon + 2));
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

// The section Exact text is the last one, and it holds what the screen showed: a heading there is that of a file in the
// video, so the look for faults ends at it.
function firstFault(lines) {
  const found = [];
  let fence = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const bare = line.trim();
    if (fence !== null) {
      if (bare !== "" && bare[0] === fence.char && fenceRun(bare) === bare.length && bare.length >= fence.length)
        fence = null;
      continue;
    }
    if (bare.startsWith("```") || bare.startsWith("~~~")) {
      fence = { char: bare[0], length: fenceRun(bare) };
      continue;
    }
    // CommonMark: one to three spaces before the hashes still make a heading, four make a code block.
    const head = line.replace(/^ {1,3}/, "");
    if (head.startsWith("# ")) return `title heading at line ${i + 1}`;
    if (head.startsWith("## ")) {
      const name = head.slice(3).trim();
      if (!SECTIONS.includes(name)) return `unknown heading ${name} at line ${i + 1}`;
      found.push(name);
      if (name === "Exact text") break;
    }
  }
  for (const name of SECTIONS) if (!found.includes(name)) return `missing heading ${name}`;
  for (const name of SECTIONS) if (found.indexOf(name) !== found.lastIndexOf(name)) return `heading ${name} twice`;
  for (let i = 0; i < found.length; i++) if (found[i] !== SECTIONS[i]) return `${found[i]} before ${SECTIONS[i]}`;
  return null;
}

// A model can put the note in one code fence, also with a sentence before or after it. Gives the text inside it, or null
// when there is no such fence.
const unfenced = (body) => /^(`{3,}|~{3,})[^\n`]*\n(\s*## Summary[ \t]*\n[\s\S]*)\n\1[ \t]*$/m.exec(body)?.[2] ?? null;

// Gives the body with LF line ends and without one final newline.
export function checkBody(text, source) {
  let body = text.replaceAll("\r\n", "\n");
  if (body.endsWith("\n")) body = body.slice(0, -1);
  let fault = firstFault(body.split("\n"));
  const inside = fault === null ? null : unfenced(body);
  if (inside !== null) {
    body = inside;
    fault = firstFault(body.split("\n"));
  }
  if (fault !== null) throw new Failure({ step: "check", source, detail: `the answer is not a note: ${fault}` });
  return body;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

// The regular files of the folder that are named `<date>-<stem>.md`, the newest date first.
async function notesNamed(folder, stem) {
  let names;
  try {
    names = await readdir(folder);
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return [];
    throw error;
  }
  const ending = `-${stem}.md`;
  const matching = names
    .filter((n) => n.length === 10 + ending.length && DATE.test(n.slice(0, 10)) && n.slice(10) === ending)
    .sort()
    .reverse();
  const files = [];
  for (const name of matching) if ((await lstat(join(folder, name))).isFile()) files.push(name);
  return files;
}

// Finds the note of a link under any date, the newest when there are several, or gives null.
export async function findNoteOfLink(folder, id) {
  return (await notesNamed(folder, id))[0] ?? null;
}

// The same for a video file. Two file names can give one note name, so the header must name this file.
export async function findNoteOfFile(folder, path) {
  for (const stem of new Set([fileStem(path), oldFileStem(path)])) {
    for (const name of await notesNamed(folder, stem)) {
      if (readHeader(await readFile(join(folder, name), "utf8"))?.file === basename(path)) return name;
    }
  }
  return null;
}

function checkName(name) {
  if (name === "" || name !== basename(name) || name.includes("\\") || name.startsWith(".") || !name.endsWith(".md")) {
    throw new Error(
      `the note name must be a plain file name that ends .md and does not start with a dot, got "${name}"`,
    );
  }
}

const writeFailure = (folder, error) =>
  new Failure({
    step: "write",
    source: folder,
    detail: `the notes folder ${folder} cannot be written: ${error.code ?? error.message}`,
  });

// Never replaces a file. A hard link puts the note in place, because a link fails when the name is taken, where a rename
// would replace the file. A file system without hard links gets a copy with COPYFILE_EXCL, which refuses a taken name
// too.
export async function writeNote(folder, name, text) {
  checkName(name);
  const target = join(folder, name);
  const place = async (temporary) => {
    try {
      await link(temporary, target).catch((error) => {
        if (error.code === "EEXIST") throw error;
        return copyFile(temporary, target, constants.COPYFILE_EXCL);
      });
      return { status: "written", name };
    } catch (error) {
      if (error.code === "EEXIST") return { status: "taken", name };
      throw error;
    }
  };
  try {
    return await writeWhole(target, text, place);
  } catch (error) {
    throw writeFailure(folder, error);
  }
}

// The only write that replaces a note.
export async function replaceNote(folder, name, text) {
  checkName(name);
  try {
    await replaceFile(join(folder, name), text);
    return { status: "written", name };
  } catch (error) {
    throw writeFailure(folder, error);
  }
}
