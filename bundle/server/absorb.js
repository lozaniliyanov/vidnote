// The tool absorb: a link or a file becomes a kept note, in the order of S-1: the key, the source, the note already
// there, the notes folder's early look, the metadata, the upload, the model check and the attempts, the two checks,
// the write, and the delete of the upload in every end.
import { lstat, readFile, stat } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { Failure } from "./failure.js";
import { checkBody, findNoteOfLink, header, localDate, noteName, noteText, readHeader, writeNote } from "./note.js";
import { readOembed, readWatchPage } from "./youtube.js";
import { ask, linkItem, readPrompt, readSource, requireKey, withUpload } from "./call.js";
import { detail } from "./mask.js";

// A note that is already kept: its name, its text, and the model of its header when it names one (S-27).
async function kept(folder, name, fail) {
  let text;
  try {
    text = await readFile(join(folder, name), "utf8");
  } catch (error) {
    throw fail(`the note ${name} in the notes folder ${folder} cannot be read: ${error.code ?? error.message}`);
  }
  const model = readHeader(text)?.model;
  return model === undefined ? { note: name, text } : { note: name, text, model };
}

// AC-25: the note in place at a name taken during a link's call, returned only when it is a regular file (never a
// symbolic link, which would read a file outside the folder) whose header names this link. Nothing of any other file
// is read into the failure.
async function inPlace(folder, name, link, fail) {
  const notThis = () => fail(`the name ${name} in the notes folder ${folder} is taken by something that is not the note of this link`);
  let info;
  try {
    info = await lstat(join(folder, name));
  } catch (error) {
    throw fail(`the note ${name} in the notes folder ${folder} cannot be read: ${error.code ?? error.message}`);
  }
  if (!info.isFile()) throw notThis();
  const note = await kept(folder, name, fail);
  if (readHeader(note.text)?.link !== link) throw notThis();
  return note;
}

// True when a file of that name is in the folder. A folder that is missing or is not a folder holds none.
async function taken(path, fail, folder) {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return false;
    throw fail(`the notes folder ${folder} cannot be read: ${error.code ?? error.message}`);
  }
}

// S-14: a path that is there and is not a folder fails before any request; a missing folder is made at the write.
async function earlyLook(folder, fail) {
  let info;
  try {
    info = await stat(folder);
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw fail(`the notes folder ${folder} cannot be looked at: ${error.code ?? error.message}`);
  }
  if (!info.isDirectory()) throw fail(`the notes folder ${folder} is not a folder`);
}

export async function absorb(config, { source, project, model: wish }, notify) {
  requireKey(config);
  // S-13: one read of the clock gives the note's date and its absorbed date.
  const now = config.now();
  const parsed = readSource(source);
  const fail = (why) => new Failure({ step: "write", source, detail: detail(why, config.key) });
  if (config.notesFolder === null) throw fail(config.notesFolderError);
  const folder = config.notesFolder;
  const name = noteName(parsed, now);

  if (parsed.kind === "link") {
    let found;
    try {
      found = await findNoteOfLink(folder, parsed.id);
    } catch (error) {
      throw fail(`the notes folder ${folder} cannot be read: ${error.code ?? error.message}`);
    }
    // AC-26: this call makes no request, so its list of attempts is empty.
    if (found !== null) return { ...(await kept(folder, found, fail)), attempts: [] };
  } else if (await taken(join(folder, name), fail, folder)) {
    throw new Failure({ step: "source", source, detail: detail(`the note ${name} is already in the notes folder ${folder}`, config.key) });
  }
  await earlyLook(folder, fail);

  const fields = { absorbed: localDate(now), project };
  if (parsed.kind === "link") {
    const { title, author } = await readOembed(config, parsed.link, source);
    const { lengthSeconds, published } = await readWatchPage(config, parsed.id);
    Object.assign(fields, { title, link: parsed.link, author, published, lengthSeconds });
  } else {
    Object.assign(fields, { title: basename(parsed.path, extname(parsed.path)), file: basename(parsed.path) });
  }

  const prompt = readPrompt("absorb.md");
  const run = async (item) => {
    const answer = await ask(config, { wish, parts: [{ type: "text", text: prompt }, item], source, providerText: "kept", notify });
    const body = checkBody(answer.text, source);
    const text = noteText(header({ ...fields, model: answer.model }), body);
    let written;
    try {
      written = await writeNote(folder, name, text);
    } catch (error) {
      if (error instanceof Failure) throw fail(error.detail);
      throw error;
    }
    if (written.status === "written") return { note: name, text, model: answer.model, attempts: answer.attempts };
    // AC-25: the name was taken during the call. A link's note in place is the note of the same video; it comes
    // back with the attempts that this call made (S-32).
    if (parsed.kind === "link") return { ...(await inPlace(folder, name, parsed.link, fail)), attempts: answer.attempts };
    throw fail(`the note ${name} was put in the notes folder ${folder} during the call; nothing was replaced`);
  };
  if (parsed.kind === "link") return run(linkItem(parsed, { lengthSeconds: fields.lengthSeconds }));
  return withUpload(config, parsed, source, run);
}
