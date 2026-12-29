// The tool absorb: turns a link or a video file into a note in the notes folder. Every check that needs no network
// comes before the first request, so no Gemini request is spent on a call that cannot succeed.
import { lstat, readFile, stat } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { Failure, extended } from "./failure.js";
import {
  checkBody,
  findNoteOfFile,
  findNoteOfLink,
  header,
  noteName,
  noteText,
  readHeader,
  replaceNote,
  writeNote,
} from "./note.js";
import { readOembed, readWatchPage } from "./youtube.js";
import { ask, chooseModels, linkItem, readPrompt, readSource, requireSettings, withUpload } from "./call.js";
import { answeredText } from "./gemini.js";
import { detail } from "./mask.js";
import { stopIfCancelled } from "./http.js";
import { localDate, whyUnreachable } from "./util.js";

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
    if (error.code !== "ENOENT")
      throw fail(`the notes folder ${folder} cannot be looked at: ${error.code ?? error.message}`);
    const why = await whyUnreachable(folder);
    if (why === null) return;
    throw fail(`no notes folder: ${why}`);
  }
  if (!info.isDirectory()) throw fail(`the notes folder ${folder} is not a folder`);
}

// Two videos can have the same file name, and the note of one must not replace the note of the other. So the length of
// this video, known after its upload, must be the length in the saved note's header.
function checkSameVideo(savedLength, lengthSeconds, refuse) {
  const length = lengthSeconds === null ? undefined : `${lengthSeconds} s`;
  if (length !== undefined && savedLength === length) return;
  const words = (text) => text ?? "unknown length";
  throw refuse(
    `this file can be another video than the saved note's: the note's has ${words(savedLength)}, this one ${words(length)}. To have a new note all the same, delete the note's file`,
  );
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

// Has the models watch the video and gives `write` the note as the tool's result shows it, still without a file name.
// `about` is the result of describe. A file is at Google only while this runs. `write` ends before the copy there is
// deleted, so that a slow delete cannot lose the note.
async function makeNote(config, { source, parsed, now, about, project, models, checkLength }, notify, write) {
  const use = async (video, lengthSeconds) => {
    checkLength?.(lengthSeconds);
    const parts = [{ type: "text", text: readPrompt("absorb.md") }, video];
    const options = { models, parts, source, keepProviderText: true, notify };
    const { text: answer, model, attempts, notice } = await ask(config, options);
    stopIfCancelled(config.signal);
    try {
      const body = checkBody(answer, source);
      const text = noteText(header({ ...about, lengthSeconds, absorbed: localDate(now), project, model }), body);
      return await write({ text, model, attempts, ...(notice === null ? {} : { notice }) });
    } catch (error) {
      throw error instanceof Failure ? extended(error, answeredText(attempts)) : error;
    }
  };
  return parsed.kind === "link"
    ? use(linkItem(parsed, about), about.lengthSeconds)
    : withUpload(config, parsed, source, use);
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
async function writeAgain(config, call, folder, name, { refuse, fail }, notify) {
  const { parsed, source } = call;
  try {
    const old = readHeader((await readSaved(folder, name, fail)).text);
    const about = await describe(config, parsed, source);
    const models = await chooseModels(config, { again: true, upTo: old?.model, source }, notify);
    const project = call.project ?? old?.project ?? config.project;
    const checkLength = parsed.kind === "file" ? (seconds) => checkSameVideo(old?.length, seconds, refuse) : undefined;
    return await makeNote(config, { ...call, about, project, models, checkLength }, notify, async (note) => {
      await save(replaceNote, folder, name, note.text, fail);
      return { file_name: name, ...note };
    });
  } catch (error) {
    throw error instanceof Failure ? extended(error, `The saved note ${name} stays.`) : error;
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
  // Only the best order says which models are better than the one that wrote the saved note.
  if (again && order === "plenty") throw refuse("again goes through the best order: leave out order, or give best");
  const folder = config.notesFolder;
  if (folder === null) throw fail(config.notesFolderError);
  const call = { source, parsed, now, project };

  const find = async () => {
    if (isLink) return findNoteOfLink(folder, parsed.id);
    return again ? findNoteOfFile(folder, parsed.path) : null;
  };
  const saved = await find().catch(cannotRead(`the notes folder ${folder}`, fail));
  if (saved !== null && again) return writeAgain(config, call, folder, saved, { refuse, fail }, notify);
  if (saved !== null) return { ...(await readSaved(folder, saved, fail)), attempts: [] };

  const name = noteName(parsed, now);
  if (!isLink && (await taken(folder, name, fail)))
    throw refuse(`the note ${name} is already in the notes folder ${folder}`);
  await checkFolder(folder, fail);
  const about = await describe(config, parsed, source);
  const models = await chooseModels(config, { orderChoice: order, again, source }, notify);
  return makeNote(config, { ...call, project: project ?? config.project, about, models }, notify, async (note) => {
    if ((await save(writeNote, folder, name, note.text, fail)) === "written") return { file_name: name, ...note };
    // The name was taken during the call. For a link, the note there is about the same video, so it is returned.
    if (isLink) return { ...(await inPlace(folder, name, parsed.link, fail)), attempts: note.attempts };
    throw fail(`the note ${name} was put in the notes folder ${folder} during the call; nothing was replaced`);
  });
}
