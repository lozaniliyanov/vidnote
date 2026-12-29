// The tool look: describes a link or a video file and saves nothing. The question and the description are never logged,
// and a failure shows no text of Google's answer, because that text could repeat them.
import { readWatchPage } from "./youtube.js";
import { checkRange } from "./source.js";
import { mask } from "./mask.js";
import { ask, chooseModels, linkItem, readPrompt, readSource, requireSettings, withUpload } from "./call.js";

export async function look(config, { source, question, from, to, order: orderChoice }, notify) {
  requireSettings(config, source);
  const parsed = readSource(source);
  const range = checkRange(parsed.kind, from, to, source);
  const prompt = readPrompt("look.md");
  const text = question === undefined ? prompt : `${prompt}\n## Question\n\n${question}\n`;
  const models = await chooseModels(config, { orderChoice, source }, notify);
  const run = async (item) => {
    const answer = await ask(config, {
      models,
      parts: [{ type: "text", text }, item],
      source,
      keepProviderText: false,
      notify,
    });
    return { description: mask(answer.text, config.key), model: answer.model, attempts: answer.attempts };
  };
  if (parsed.kind === "file") return withUpload(config, parsed, source, run);
  // A range replaces the sampling by length, so only a look with no range needs the length.
  const lengthSeconds = range === null ? (await readWatchPage(config, parsed.id)).lengthSeconds : null;
  return run(linkItem(parsed, { lengthSeconds, range }));
}
