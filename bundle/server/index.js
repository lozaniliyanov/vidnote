// The entry: reads the settings, registers the tools, connects stdio. Only MCP messages go to stdout; the log is stderr.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { homedir } from "node:os";
import { NAME, VERSION, readConfig } from "./config.js";
import { registerTools } from "./tools.js";
import { Refusal } from "./failure.js";
import { readNote, searchNotes } from "./find.js";
import { mask } from "./mask.js";
import { absorb } from "./absorb.js";
import { look } from "./look.js";

let key = null;

// S-29: one line each, masked (S-25).
function log(text) {
  process.stderr.write(`[${NAME} ${new Date().toISOString()}] ${mask(String(text), key).replace(/[\r\n]+/g, " ")}\n`);
}

let settings;
try {
  settings = readConfig(process.env, homedir());
} catch (error) {
  log(error.message);
  process.exit(1);
}
key = settings.key;
const config = { ...settings, now: () => new Date(), log };

// A notes folder that is not an absolute path refuses the tools that read it, naming the setting.
function notesFolder() {
  if (config.notesFolder === null) throw new Refusal(config.notesFolderError);
  return config.notesFolder;
}

// AC-20, S-23: when the client gave a progress token, one message at the start of each attempt, naming the model.
function progress(extra) {
  const token = extra?._meta?.progressToken;
  if (token === undefined) return () => {};
  return ({ model, number, total }) => {
    extra
      .sendNotification({ method: "notifications/progress", params: { progressToken: token, progress: number, total, message: `trying ${model}` } })
      .catch((error) => log(`a progress message was not sent: ${error.message}`));
  };
}

const handlers = {
  absorb: async (args, extra) => absorb(config, args, progress(extra)),
  look: async (args, extra) => look(config, args, progress(extra)),
  search_notes: async ({ query, limit }) => ({ notes: await searchNotes(notesFolder(), query, limit) }),
  read_note: async ({ name }) => readNote(notesFolder(), name),
};

const server = new McpServer({ name: NAME, version: VERSION });
registerTools(server, handlers);
await server.connect(new StdioServerTransport());
log(`started, node ${process.version}, key ${config.key === null ? "not set" : "set"}`);
