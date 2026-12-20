// The tool absorb: a link or a file becomes a kept note, in the order of S-1: the key, the source and the rule of
// `again`, the note already there (with `again`, the kept note to replace), the notes folder's early look, the
// metadata, the upload, the model check and the attempts, the two checks, the write, and the delete of the upload in
// every end.
import { lstat, readFile, stat } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { Failure } from "./failure.js";
import { checkBody, findNoteOfLink, header, localDate, noteName, noteText, readHeader, replaceNote, writeNote } from "./note.js";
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

// AC-35: `again` true works on a link only, and through the best order. Each refusal comes before any request (S-33:
// after the source is read, before the look for a kept note).
function checkAgain(again, parsed, wish, source, key) {
  if (again !== true) return;
  const refuse = (why) => new Failure({ step: "source", source, detail: detail(why, key) });
  if (parsed.kind !== "link") throw refuse("again works on a link only");
  if (wish === "plenty") throw refuse("again goes through the best order: leave out model, or give best");
}

// `rename` is a parameter so that a test can make the replace of a note written again fail (as writeNote's `link`).
export async function absorb(config, { source, project, model: wish, again = false }, notify, rename) {
  requireKey(config);
  // S-13: one read of the clock gives the note's date and its absorbed date.
  const now = config.now();
  const parsed = readSource(source);
  checkAgain(again, parsed, wish, source, config.key);
  const fail = (why) => new Failure({ step: "write", source, detail: detail(why, config.key) });
  if (config.notesFolder === null) throw fail(config.notesFolderError);
  const folder = config.notesFolder;
  const name = noteName(parsed, now);

  // AC-35: the kept note that a note written again replaces, the model of its header, which cuts the order, and its
  // project.
  let replaced = null;
  if (parsed.kind === "link") {
    let found;
    try {
      found = await findNoteOfLink(folder, parsed.id);
    } catch (error) {
      throw fail(`the notes folder ${folder} cannot be read: ${error.code ?? error.message}`);
    }
    if (found !== null && again === true) {
      const note = await kept(folder, found, fail);
      replaced = { name: found, model: note.model, project: readHeader(note.text)?.project };
    } else if (found !== null) {
      // AC-26: this call makes no request, so its list of attempts is empty.
      return { ...(await kept(folder, found, fail)), attempts: [] };
    }
  } else if (await taken(join(folder, name), fail, folder)) {
    throw new Failure({ step: "source", source, detail: detail(`the note ${name} is already in the notes folder ${folder}`, config.key) });
  }
  // AC-35: a failure after the kept note is found says that the kept note stays.
  try {
    await earlyLook(folder, fail);

    // AC-35: a note written again by a call that gives no project keeps the project of the kept note.
    const fields = { absorbed: localDate(now), project: project ?? replaced?.project };
    if (parsed.kind === "link") {
      const { title, author } = await readOembed(config, parsed.link, source);
      const { lengthSeconds, published } = await readWatchPage(config, parsed.id);
      Object.assign(fields, { title, link: parsed.link, author, published, lengthSeconds });
    } else {
      Object.assign(fields, { title: basename(parsed.path, extname(parsed.path)), file: basename(parsed.path) });
    }

    const prompt = readPrompt("absorb.md");
    const run = async (item) => {
      const answer = await ask(config, {
        wish, again: again === true, upTo: replaced?.model, parts: [{ type: "text", text: prompt }, item], source, providerText: "kept", notify,
      });
      const body = checkBody(answer.text, source);
      const text = noteText(header({ ...fields, model: answer.model }), body);
      // AC-26: the notice goes with a link's note that this call wrote, never with a file's note or a note in place.
      const notice = parsed.kind === "link" && answer.notice !== null ? { notice: answer.notice } : {};
      const target = replaced === null ? name : replaced.name;
      let written;
      try {
        written = replaced === null ? await writeNote(folder, name, text) : await replaceNote(folder, replaced.name, text, rename);
      } catch (error) {
        if (error instanceof Failure) throw fail(error.detail);
        throw error;
      }
      if (written.status === "written") return { note: target, text, model: answer.model, attempts: answer.attempts, ...notice };
      // AC-25: the name was taken during the call. A link's note in place is the note of the same video; it comes
      // back with the attempts that this call made (S-32).
      if (parsed.kind === "link") return { ...(await inPlace(folder, name, parsed.link, fail)), attempts: answer.attempts };
      throw fail(`the note ${name} was put in the notes folder ${folder} during the call; nothing was replaced`);
    };
    if (parsed.kind === "link") return await run(linkItem(parsed, { lengthSeconds: fields.lengthSeconds }));
    return await withUpload(config, parsed, source, run);
  } catch (error) {
    if (replaced === null || !(error instanceof Failure)) throw error;
    const text = `${error.detail} The kept note ${replaced.name} stays.`;
    throw error.step === "key" ? new Failure({ step: "key", detail: text }) : new Failure({ step: error.step, source: error.source, detail: text });
  }
}
