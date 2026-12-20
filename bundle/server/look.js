// The tool look: describes a link or a file and keeps nothing (AC-27). The order of S-1, without the notes folder:
// the key, the source and its range, the length of a link, the upload, the model check and the attempts, the check
// of AC-13, and the delete of the upload in every end. Nothing of the question or the description is logged, and a
// failed attempt carries no text of the provider's answer.
import { readWatchPage } from "./youtube.js";
import { checkRange } from "./source.js";
import { ask, linkItem, readPrompt, readSource, requireKey, withUpload } from "./call.js";

export async function look(config, { source, question, from, to, model: wish }, notify) {
  requireKey(config);
  const parsed = readSource(source);
  const range = checkRange(parsed.kind, from, to, source);
  // S-7: the question follows the prompt as the engine writes it.
  const prompt = readPrompt("look.md");
  const text = question === undefined ? prompt : `${prompt}\n## Question\n\n${question}\n`;
  const run = async (item) => {
    const answer = await ask(config, { wish, parts: [{ type: "text", text }, item], source, providerText: "left_out", notify });
    return { description: answer.text, model: answer.model, attempts: answer.attempts };
  };
  if (parsed.kind === "file") return withUpload(config, parsed, source, run);
  // S-6: a range replaces the sampling, so only a look with no range needs the length.
  const lengthSeconds = range === null ? (await readWatchPage(config, parsed.id)).lengthSeconds : null;
  return run(linkItem(parsed, { lengthSeconds, range }));
}
