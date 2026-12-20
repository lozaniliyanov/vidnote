// The four tools: their schemas, their descriptions and the shape of a result. The logic of each tool is a handler
// that the caller passes in.
import { z } from "zod";
import { Failure, Refusal, failureText } from "./failure.js";

const text = (name) => z.string({ invalid_type_error: `${name} must be a text` }).refine((s) => s.trim() !== "", { message: `${name} must not be blank` });
const seconds = (name) => z.number({ invalid_type_error: `${name} must be a whole number of seconds` }).int(`${name} must be a whole number of seconds`).min(0, `${name} must be 0 or more`);
const order = z.enum(["best", "plenty"], { errorMap: () => ({ message: "model must be best or plenty" }) });

// A closed object: an unknown argument is refused and its name is in the message.
const closed = (shape) => z.object(shape).strict();

const TOOLS = [
  {
    name: "absorb",
    description:
      "Turn a YouTube link or the absolute path of a video file (.mp4, .mov, .webm) into a kept Markdown note in the notes folder. " +
      "The video goes to Google's Gemini with your own key. Returns the note's file name, its text, the model that answered and attempts: " +
      "each model tried, in order, with its result (answered, or why it did not answer) and its seconds. " +
      "A note of the same link that is already kept is returned with no request and an empty attempts list. " +
      "again: true writes the note of a link again: it asks only the models at or above the one that wrote the kept note, in the best order, " +
      "and replaces the kept note only when a new note is written. " +
      "When a better model was tried and did not answer, the result also holds notice: one line to tell the user. " +
      "project: the name of the project the note belongs to.",
    schema: closed({
      source: text("source").describe("A YouTube link, or the absolute path of a video file"),
      project: text("project").optional().describe("The project the note belongs to, written to its header as given"),
      model: order.optional().describe("The order of models for this call: best (the best notes) or plenty (the most free calls a day)"),
      again: z.boolean({ invalid_type_error: "again must be true or false" }).optional().describe("true writes the kept note of a link again; only on the user's word"),
    }),
  },
  {
    name: "look",
    description:
      "Describe a YouTube link or the absolute path of a video file: what is on the screen, with timestamps, and an answer to a question when one is given. " +
      "The video goes to Google's Gemini with your own key. Nothing is kept: no note is written. Returns the description, the model that answered " +
      "and attempts, as absorb gives them. " +
      "from and to are whole seconds and work on a link only.",
    schema: closed({
      source: text("source").describe("A YouTube link, or the absolute path of a video file"),
      question: text("question").optional().describe("A question to answer from what the video shows"),
      from: seconds("from").optional().describe("The start of the range, in whole seconds; comes with to"),
      to: seconds("to").optional().describe("The end of the range, in whole seconds; comes with from"),
      model: order.optional().describe("The order of models for this call: best or plenty"),
    }),
  },
  {
    name: "search_notes",
    description:
      "Find the kept notes that hold a fixed text, in any letter case. Returns per note its file name, its title and project, " +
      "and its first matching line with the line's number, the newest file name first.",
    schema: closed({
      query: text("query").describe("The fixed text to find"),
      limit: z
        .number({ invalid_type_error: "limit must be a whole number from 1 to 50" })
        .int("limit must be a whole number from 1 to 50")
        .min(1, "limit must be a whole number from 1 to 50")
        .max(50, "limit must be a whole number from 1 to 50")
        .default(10)
        .describe("The most notes to return, 1 to 50"),
    }),
  },
  {
    name: "read_note",
    description: "Read one kept note by its file name, as search_notes or absorb gave it. Returns its whole text.",
    schema: closed({
      name: text("name").describe("The note's file name, ending .md"),
    }),
  },
];

function success(data) {
  return { structuredContent: data, content: [{ type: "text", text: JSON.stringify(data) }] };
}

function failure(tool, error) {
  return { isError: true, content: [{ type: "text", text: failureText(tool, error) }] };
}

export const TOOL_NAMES = TOOLS.map((t) => t.name);

export function registerTools(server, handlers) {
  for (const tool of TOOLS) {
    const handler = handlers[tool.name];
    if (typeof handler !== "function") throw new Error(`no handler for the tool ${tool.name}`);
    server.registerTool(tool.name, { description: tool.description, inputSchema: tool.schema }, async (args, extra) => {
      try {
        return success(await handler(args, extra));
      } catch (error) {
        if (error instanceof Failure || error instanceof Refusal) return failure(tool.name, error);
        throw error;
      }
    });
  }
}
