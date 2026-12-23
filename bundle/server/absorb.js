// The tool absorb: turns a link or a video file into a note in the notes folder. Every check that needs no network
// comes before the first request, so no Gemini request is spent on a call that cannot succeed.
import { lstat, readFile, stat } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { Failure } from "./failure.js";
import { checkBody, findNoteOfLink, header, noteName, noteText, readHeader, replaceNote, writeNote } from "./note.js";
import { readOembed, readWatchPage } from "./youtube.js";
import { ask, linkItem, readPrompt, readSource, requireSettings, withUpload } from "./call.js";
import { detail } from "./mask.js";
import { endSentence, localDate, whyUnreachable } from "./util.js";

// Makes the handler for a failed read of `what`.
const cannotRead = (what, fail) => (error) => {
  throw fail(`${what} cannot be read: ${error.code ?? error.message}`);
};

// Reads a saved note. `model` is left out when the note's header names none.
async function readSaved(folder, name, fail) {
  const text = await readFile(join(folder, name), "utf8").catch(
    cannotRead(`the note ${name} in the notes folder ${folder}`, fail),
  );
  const model = readHeader(text)?.model;
  return model === undefined ? { file_name: name, text } : { file_name: name, text, model };
}

// Another process can write a note under our name while the models work. That note is returned only when it is a
// regular file whose header names this link: a symbolic link could point to a file outside the folder. The failure
// shows no text of any other file.
async function inPlace(folder, name, link, fail) {
  const notThis = () =>
    fail(`the name ${name} in the notes folder ${folder} is taken by something that is not the note of this link`);
  const info = await lstat(join(folder, name)).catch(
    cannotRead(`the note ${name} in the notes folder ${folder}`, fail),
  );
  if (!info.isFile()) throw notThis();
  const note = await readSaved(folder, name, fail);
  if (readHeader(note.text)?.link !== link) throw notThis();
  return note;
}

async function taken(folder, name, fail) {
  try {
    await stat(join(folder, name));
    return true;
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return false;
    return cannotRead(`the notes folder ${folder}`, fail)(error);
  }
}

// Runs before any request, so that no Gemini request is spent on a note that cannot be written. A missing folder is
// fine, because the write makes it, unless its drive is not connected.
async function checkFolder(folder, fail) {
  let info;
  try {
    info = await stat(folder);
  } catch (error) {
    const why = error.code === "ENOENT" ? await whyUnreachable(folder) : (error.code ?? error.message);
    if (why === null) return;
    throw fail(`the notes folder ${folder} cannot be looked at: ${why}`);
  }
  if (!info.isDirectory()) throw fail(`the notes folder ${folder} is not a folder`);
}

// `again` works on a link only: a file's note is known by date and file name alone, so two videos named video.mp4
// would replace each other. It asks only better models, which has a meaning in the best order only.
function checkAgain(parsed, order, refuse) {
  if (parsed.kind !== "link") throw refuse("again works on a link only");
  if (order === "plenty") throw refuse("again goes through the best order: leave out order, or give best");
}

// What the note's header says about the video itself.
async function describe(config, parsed, source) {
  if (parsed.kind === "link") {
    const { title, author } = await readOembed(config, parsed.link, source);
    return { title, link: parsed.link, author, ...(await readWatchPage(config, parsed.id)) };
  }
  const file = basename(parsed.path);
  // A file named " .mp4" has a blank stem, and a note needs a title.
  const stem = basename(file, extname(file));
  return { title: stem.trim() === "" ? file : stem, file };
}

// Has a model watch the video, and gives the note as the tool's result shows it, still without a file name. `about` is
// the result of describe, `video` the item of the request.
async function makeNote(config, { source, parsed, now, about, video, project, order, again, upTo }, notify) {
  const parts = [{ type: "text", text: readPrompt("absorb.md") }, video];
  const options = { orderChoice: order, again, upTo, parts, source, keepProviderText: true, notify };
  const { text: answer, model, attempts, notice } = await ask(config, options);
  const body = checkBody(answer, source);
  const text = noteText(header({ ...about, absorbed: localDate(now), project, model }), body);
  // The notice advises a call with `again`, which a file's note cannot have.
  return { text, model, attempts, ...(parsed.kind === "link" && notice !== null ? { notice } : {}) };
}

// `write` is writeNote or replaceNote. Its failure names the folder as the source, and the user gave the video.
async function save(write, folder, name, text, fail) {
  try {
    return (await write(folder, name, text)).status;
  } catch (error) {
    throw error instanceof Failure ? fail(error.detail) : error;
  }
}

// Replaces the saved note `name` by one of a better model. The new note keeps the project when the call gives none.
async function writeAgain(config, call, folder, name, fail, notify) {
  try {
    const old = readHeader((await readSaved(folder, name, fail)).text);
    const about = await describe(config, call.parsed, call.source);
    const video = linkItem(call.parsed, about);
    const project = call.project ?? old?.project;
    const note = await makeNote(config, { ...call, about, video, project, upTo: old?.model }, notify);
    await save(replaceNote, folder, name, note.text, fail);
    return { file_name: name, ...note };
  } catch (error) {
    if (!(error instanceof Failure)) throw error;
    throw new Failure({
      step: error.step,
      source: error.source,
      detail: `${endSentence(error.detail)} The saved note ${name} stays.`,
    });
  }
}

export async function absorb(config, { source, project, order, again = false }, notify) {
  requireSettings(config, source);
  // The clock is read once, so the file name and the header give the same date also when midnight passes.
  const now = config.now();
  const failAt = (step) => (why) => new Failure({ step, source, detail: detail(why, config.key) });
  const refuse = failAt("source");
  const fail = failAt("write");

  const parsed = readSource(source);
  const isLink = parsed.kind === "link";
  if (again) checkAgain(parsed, order, refuse);
  const folder = config.notesFolder;
  if (folder === null) throw fail(config.notesFolderError);
  const call = { source, parsed, now, project, order, again };

  const saved = isLink
    ? await findNoteOfLink(folder, parsed.id).catch(cannotRead(`the notes folder ${folder}`, fail))
    : null;
  if (saved !== null && again) return writeAgain(config, call, folder, saved, fail, notify);
  if (saved !== null) return { ...(await readSaved(folder, saved, fail)), attempts: [] };

  const name = noteName(parsed, now);
  if (!isLink && (await taken(folder, name, fail)))
    throw refuse(`the note ${name} is already in the notes folder ${folder}`);
  await checkFolder(folder, fail);
  const about = await describe(config, parsed, source);
  const writeNew = async (video, lengthSeconds) => {
    const note = await makeNote(config, { ...call, about: { ...about, lengthSeconds }, video }, notify);
    if ((await save(writeNote, folder, name, note.text, fail)) === "written") return { file_name: name, ...note };
    // The name was taken during the call. For a link, the note there is about the same video, so it is returned.
    if (isLink) return { ...(await inPlace(folder, name, parsed.link, fail)), attempts: note.attempts };
    throw fail(`the note ${name} was put in the notes folder ${folder} during the call; nothing was replaced`);
  };
  // The note is written before the copy at Google is deleted: a slow delete cannot lose it.
  return isLink ? writeNew(linkItem(parsed, about), about.lengthSeconds) : withUpload(config, parsed, source, writeNew);
}
