// The search of the kept notes and the read of one note. Both read regular files directly in the notes folder and
// nothing else: a symbolic link, a sub-folder and a file that does not end .md are never opened.
import { lstat, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { Refusal } from "./failure.js";
import { readHeader } from "./note.js";

const LINE_BREAK_OR_NUL = /[\u0000\n\r\u000B\u000C\u0085\u2028\u2029]/;

async function listing(folder) {
  try {
    return await readdir(folder);
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw new Refusal(`the notes folder ${folder} cannot be read (${error.code ?? error.message})`);
  }
}

// The notes that hold the fixed text, in any letter case: per note its name, its title and project when the header has
// them, and its first matching line with the line's number; descending by name, at most `limit` notes.
export async function searchNotes(folder, query, limit) {
  if (typeof query !== "string" || query.trim() === "") throw new Refusal("the query must not be blank");
  if (LINE_BREAK_OR_NUL.test(query)) throw new Refusal("the query must not hold a line break or a NUL character");
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new Refusal("limit must be a whole number from 1 to 50");
  const wanted = query.toLowerCase();
  const names = (await listing(folder)).filter((n) => n.endsWith(".md")).sort().reverse();
  const found = [];
  for (const name of names) {
    if (found.length === limit) break;
    const path = join(folder, name);
    let text;
    try {
      if (!(await lstat(path)).isFile()) continue;
      text = await readFile(path, "utf8");
    } catch (error) {
      throw new Refusal(`the note ${name} cannot be read (${error.code ?? error.message})`);
    }
    const lines = text.split(/\r?\n/);
    const at = lines.findIndex((l) => l.toLowerCase().includes(wanted));
    if (at < 0) continue;
    const head = readHeader(text) ?? {};
    const hit = { name };
    if (head.title !== undefined) hit.title = head.title;
    if (head.project !== undefined) hit.project = head.project;
    found.push({ ...hit, line: at + 1, text: lines[at] });
  }
  return found;
}

// One kept note by its file name: ends .md, holds no /, no \ and no .., is a regular file and no symbolic link.
export async function readNote(folder, name) {
  const fault = (why) => new Refusal(`the name "${name}" is refused: ${why}`);
  if (typeof name !== "string" || name === "") throw new Refusal("the name must not be blank");
  if (name.includes("\u0000")) throw fault("it holds a NUL character");
  if (name.includes("/")) throw fault("it holds a /");
  if (name.includes("\\")) throw fault("it holds a \\");
  if (name.includes("..")) throw fault("it holds ..");
  if (!name.endsWith(".md")) throw fault("it does not end .md");
  const path = join(folder, name);
  let stat;
  try {
    stat = await lstat(path);
  } catch (error) {
    if (error.code === "ENOENT") throw fault("no such note");
    throw fault(`it cannot be looked at (${error.code ?? error.message})`);
  }
  if (stat.isSymbolicLink()) throw fault("it is a symbolic link");
  if (stat.isDirectory()) throw fault("it is a folder");
  if (!stat.isFile()) throw fault("it is not a regular file");
  return { name, text: await readFile(path, "utf8") };
}
