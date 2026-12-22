// The tool absorb: turns a link or a video file into a note in the notes folder. Every check that needs no network
// comes before the first request, so no Gemini request is spent on a call that cannot succeed.
import { lstat, readFile, stat } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { Failure } from "./failure.js";
import { checkBody, findNoteOfLink, header, noteName, noteText, readHeader, replaceNote, writeNote } from "./note.js";
import { readOembed, readWatchPage } from "./youtube.js";
import { ask, linkItem, readPrompt, readSource, requireKey, withUpload } from "./call.js";
import { detail } from "./mask.js";
import { localDate } from "./util.js";

// Reads a saved note. `model` is left out when the note's header names none.
async function readSaved(folder, name, fail) {
  let text;
  try {
    text = await readFile(join(folder, name), "utf8");
  } catch (error) {
    throw fail(`the note ${name} in the notes folder ${folder} cannot be read: ${error.code ?? error.message}`);
  }
  const model = readHeader(text)?.model;
  return model === undefined ? { file_name: name, text } : { file_name: name, text, model };
}

// Another process can write a note under our name while the models work. That note is returned only when it is a
// regular file whose header names this link: a symbolic link could point to a file outside the folder. The failure
// shows no text of any other file.
async function inPlace(folder, name, link, fail) {
  const notThis = () => fail(`the name ${name} in the notes folder ${folder} is taken by something that is not the note of this link`);
  let info;
  try {
    info = await lstat(join(folder, name));
  } catch (error) {
    throw fail(`the note ${name} in the notes folder ${folder} cannot be read: ${error.code ?? error.message}`);
  }
  if (!info.isFile()) throw notThis();
  const note = await readSaved(folder, name, fail);
  if (readHeader(note.text)?.link !== link) throw notThis();
  return note;
}

async function taken(path, fail, folder) {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return false;
    throw fail(`the notes folder ${folder} cannot be read: ${error.code ?? error.message}`);
  }
}

// Runs before any request, so that no Gemini request is spent on a note that cannot be written. A missing folder is
// fine: the write makes it.
async function checkFolder(folder, fail) {
  let info;
  try {
    info = await stat(folder);
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw fail(`the notes folder ${folder} cannot be looked at: ${error.code ?? error.message}`);
  }
  if (!info.isDirectory()) throw fail(`the notes folder ${folder} is not a folder`);
}

// `again` works on a link only: a file's note is known by date and file name alone, so two videos named video.mp4
// would replace each other. It asks only better models, which has a meaning in the best order only.
function checkAgain(again, parsed, orderChoice, source, key) {
  if (again !== true) return;
  const refuse = (why) => new Failure({ step: "source", source, detail: detail(why, key) });
  if (parsed.kind !== "link") throw refuse("again works on a link only");
  if (orderChoice === "plenty") throw refuse("again goes through the best order: leave out order, or give best");
}

export async function absorb(config, { source, project, order: orderChoice, again = false }, notify) {
  requireKey(config);
  // The clock is read once, so the file name and the header give the same date also when midnight passes.
  const now = config.now();
  const parsed = readSource(source);
  checkAgain(again, parsed, orderChoice, source, config.key);
  const fail = (why) => new Failure({ step: "write", source, detail: detail(why, config.key) });
  if (config.notesFolder === null) throw fail(config.notesFolderError);
  const folder = config.notesFolder;
  const name = noteName(parsed, now);

  // The saved note that `again` replaces. Only the models above its model in the best order are asked.
  let replaced = null;
  if (parsed.kind === "link") {
    let found;
    try {
      found = await findNoteOfLink(folder, parsed.id);
    } catch (error) {
      throw fail(`the notes folder ${folder} cannot be read: ${error.code ?? error.message}`);
    }
    if (found !== null && again === true) {
      const note = await readSaved(folder, found, fail);
      replaced = { name: found, model: note.model, project: readHeader(note.text)?.project };
    } else if (found !== null) {
      return { ...(await readSaved(folder, found, fail)), attempts: [] };
    }
  } else if (await taken(join(folder, name), fail, folder)) {
    throw new Failure({ step: "source", source, detail: detail(`the note ${name} is already in the notes folder ${folder}`, config.key) });
  }
  try {
    await checkFolder(folder, fail);

    // A note written again keeps its project when the call gives none.
    const fields = { absorbed: localDate(now), project: project ?? replaced?.project };
    if (parsed.kind === "link") {
      const { title, author } = await readOembed(config, parsed.link, source);
      const { lengthSeconds, published } = await readWatchPage(config, parsed.id);
      Object.assign(fields, { title, link: parsed.link, author, published, lengthSeconds });
    } else {
      const file = basename(parsed.path);
      // A file named " .mp4" has a blank stem, and a note needs a title.
      const stem = basename(file, extname(file));
      Object.assign(fields, { title: stem.trim() === "" ? file : stem, file });
    }

    const prompt = readPrompt("absorb.md");
    const run = async (item) => {
      const answer = await ask(config, {
        orderChoice, again: again === true, upTo: replaced?.model, parts: [{ type: "text", text: prompt }, item], source, keepProviderText: true, notify,
      });
      const body = checkBody(answer.text, source);
      const text = noteText(header({ ...fields, model: answer.model }), body);
      // The notice advises a call with `again`, which a file's note cannot have.
      const notice = parsed.kind === "link" && answer.notice !== null ? { notice: answer.notice } : {};
      const target = replaced === null ? name : replaced.name;
      let written;
      try {
        written = replaced === null ? await writeNote(folder, name, text) : await replaceNote(folder, replaced.name, text);
      } catch (error) {
        if (error instanceof Failure) throw fail(error.detail);
        throw error;
      }
      if (written.status === "written") return { file_name: target, text, model: answer.model, attempts: answer.attempts, ...notice };
      // The name was taken during the call. For a link, the note there is about the same video, so it is returned.
      if (parsed.kind === "link") return { ...(await inPlace(folder, name, parsed.link, fail)), attempts: answer.attempts };
      throw fail(`the note ${name} was put in the notes folder ${folder} during the call; nothing was replaced`);
    };
    if (parsed.kind === "link") return await run(linkItem(parsed, { lengthSeconds: fields.lengthSeconds }));
    return await withUpload(config, parsed, source, run);
  } catch (error) {
    if (replaced === null || !(error instanceof Failure)) throw error;
    const text = `${error.detail} The saved note ${replaced.name} stays.`;
    throw error.step === "key" ? new Failure({ step: "key", detail: text }) : new Failure({ step: error.step, source: error.source, detail: text });
  }
}
