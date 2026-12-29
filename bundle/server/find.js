// Searches the saved notes and reads one of them. Only regular .md files directly in the notes folder are opened: a
// symbolic link could point to a file outside it.
import { lstat, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { Refusal } from "./failure.js";
import { readHeader } from "./note.js";
import { oneLine, whyUnreachable } from "./util.js";

async function listing(folder) {
  try {
    return await readdir(folder);
  } catch (error) {
    const why = error.code === "ENOENT" ? await whyUnreachable(folder) : (error.code ?? error.message);
    if (why === null) return [];
    throw new Refusal(`the notes folder ${folder} cannot be read: ${why}`);
  }
}

// Finds the notes that contain a text, in any letter case. File names start with the date, so descending order
// gives the newest first. Gives `{notes, not_read}`; `not_read` names the notes that could not be read, and is left out when
// there is none.
export async function searchNotes(folder, query, limit) {
  if (query.includes("\u0000") || oneLine(query) !== query)
    throw new Refusal("the query must not hold a line break or a NUL character");
  const wanted = query.toLowerCase();
  const names = (await listing(folder))
    .filter((n) => n.endsWith(".md"))
    .sort()
    .reverse();
  const found = [];
  const notRead = [];
  for (const name of names) {
    if (found.length === limit) break;
    const path = join(folder, name);
    let text;
    try {
      if (!(await lstat(path)).isFile()) continue;
      text = await readFile(path, "utf8");
    } catch (error) {
      notRead.push(`${name} (${error.code ?? error.message})`);
      continue;
    }
    const lines = text.split(/\r?\n/);
    const at = lines.findIndex((l) => l.toLowerCase().includes(wanted));
    if (at < 0) continue;
    const head = readHeader(text) ?? {};
    const hit = { file_name: name };
    if (head.title !== undefined) hit.title = head.title;
    if (head.project !== undefined) hit.project = head.project;
    found.push({ ...hit, line: at + 1, text: lines[at] });
  }
  return { notes: found, ...(notRead.length === 0 ? {} : { not_read: notRead }) };
}

// The name comes from the caller, so everything that could lead out of the notes folder is refused.
export async function readNote(folder, name) {
  const fault = (why) => new Refusal(`the file_name "${name}" is refused: ${why}`);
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
  return { file_name: name, text: await readFile(path, "utf8") };
}
