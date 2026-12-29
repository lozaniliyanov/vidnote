// Small helpers that several modules use.
import { randomBytes } from "node:crypto";
import { mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

export const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

// Null when the text is not JSON.
export function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

// One space for each line break.
export const oneLine = (text) => text.replace(/\r\n|[\n\u000B\u000C\r\u0085\u2028\u2029]/g, " ");

// Adds a full stop when the text has none, so that a sentence can follow it.
export const endSentence = (text) => (text.endsWith(".") ? text : `${text}.`);

const pad = (n, width) => String(n).padStart(width, "0");

// yyyy-mm-dd in the time zone of this computer.
export function localDate(date) {
  return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1, 2)}-${pad(date.getDate(), 2)}`;
}

// Says why a missing notes folder cannot be made with the first note, or gives null when it can. With the folder above it
// missing too, its drive or network share is probably not connected. The path stands last: a long text is cut at its end.
export async function whyUnreachable(folder) {
  const parent = dirname(folder);
  const missing = await stat(parent).then(
    () => false,
    (error) => error.code === "ENOENT",
  );
  return missing
    ? `the folder above it does not exist. Connect the drive or the share, or change the setting notes_folder. Missing: ${parent}`
    : null;
}

// Writes the text to a temporary file beside `path`, so nobody sees a half-written file. `place` gets the temporary
// file's path and puts it in place.
export async function writeWhole(path, text, place) {
  const folder = dirname(path);
  await mkdir(folder, { recursive: true });
  const temporary = join(folder, `.${randomBytes(8).toString("hex")}.tmp`);
  try {
    await writeFile(temporary, text, { flag: "wx" });
    return await place(temporary);
  } finally {
    // The write has its result by now: a temporary file that another program holds must not change it.
    await rm(temporary, { force: true }).catch(() => {});
  }
}

// On Windows a rename fails while another program, such as an antivirus, has the file open for a moment. So it is tried
// again for about 1 s in total. The error codes and the growing pause are those of npm's graceful-fs.
async function renameWhenFree(from, to) {
  for (let pause = 10; ; pause += 10) {
    try {
      return await rename(from, to);
    } catch (error) {
      const blocked = process.platform === "win32" && ["EACCES", "EPERM", "EBUSY"].includes(error.code);
      if (!blocked || pause > 140) throw error;
    }
    await sleep(pause);
  }
}

// A rename is one step, so the old file stays whole until the new one is there.
export function replaceFile(path, text) {
  return writeWhole(path, text, (temporary) => renameWhenFree(temporary, path));
}
