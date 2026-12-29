// The entry point: reads the settings, registers the tools and connects over stdio. Only MCP messages may go to
// stdout, so the log goes to stderr.
import { McpServer } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { homedir } from "node:os";
import { NAME, VERSION, readConfig } from "./config.js";
import { registerTools } from "./tools.js";
import { Refusal } from "./failure.js";
import { readNote, searchNotes } from "./find.js";
import { mask } from "./mask.js";
import { absorb } from "./absorb.js";
import { look } from "./look.js";
import { oneLine } from "./util.js";

let key = null;

function log(text) {
  process.stderr.write(`[${NAME} ${new Date().toISOString()}] ${oneLine(mask(String(text), key))}\n`);
}

// When the client is gone, a log line fails. Without a listener that error would end the process before it has deleted a
// copy at Google.
process.stderr.on("error", () => {});

let settings;
try {
  settings = readConfig(process.env, homedir());
} catch (error) {
  log(error.message);
  process.exit(1);
}
key = settings.key;
const config = { ...settings, now: () => new Date(), log };

// A bad notes folder does not stop the server: `look` works without one.
function notesFolder() {
  if (config.notesFolder === null) throw new Refusal(config.notesFolderError);
  return config.notesFolder;
}

// MCP allows progress messages only to a client that sent a progress token, and the number must grow with each message:
// the attempts count on from the steps of a model check.
function progress({ mcpReq }) {
  const token = mcpReq._meta?.progressToken;
  if (token === undefined) return () => {};
  let checked = 0;
  return ({ check = false, model, number, total, message = `trying ${model}` }) => {
    const before = check ? 0 : checked;
    if (check) checked = number;
    mcpReq
      .notify({
        method: "notifications/progress",
        params: { progressToken: token, progress: before + number, total: before + total, message },
      })
      .catch((error) => log(`a progress message was not sent: ${error.message}`));
  };
}

// The settings with the signal of one call, which aborts when the user cancels it or the client goes away.
const forCall = ({ mcpReq }) => ({ ...config, signal: mcpReq.signal });

const handlers = {
  absorb: async (args, context) => absorb(forCall(context), args, progress(context)),
  look: async (args, context) => look(forCall(context), args, progress(context)),
  search_notes: async ({ query, limit }) => searchNotes(notesFolder(), query, limit),
  read_note: async ({ file_name }) => readNote(notesFolder(), file_name),
};

const server = new McpServer({ name: NAME, version: VERSION });
registerTools(server, handlers, (text) => mask(text, config.key));
await server.connect(new StdioServerTransport());
// A close aborts the calls that run and stops reading stdin. The process then ends by itself once each call has deleted
// its copy at Google. The same signal again ends it at once.
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) process.once(signal, () => server.close());
log(`started, node ${process.version}, key ${config.key === null ? "not set" : "set"}`);
