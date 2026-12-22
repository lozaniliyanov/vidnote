// The entry point: reads the settings, registers the tools and connects over stdio. Only MCP messages may go to
// stdout, so the log goes to stderr.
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
import { oneLine } from "./util.js";

let key = null;

function log(text) {
  process.stderr.write(`[${NAME} ${new Date().toISOString()}] ${oneLine(mask(String(text), key))}\n`);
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

// A bad notes folder does not stop the server: `look` works without one.
function notesFolder() {
  if (config.notesFolder === null) throw new Refusal(config.notesFolderError);
  return config.notesFolder;
}

// MCP allows progress messages only to a client that sent a progress token.
function progress(extra) {
  const token = extra?._meta?.progressToken;
  if (token === undefined) return () => {};
  return ({ model, number, total }) => {
    extra
      .sendNotification({
        method: "notifications/progress",
        params: { progressToken: token, progress: number, total, message: `trying ${model}` },
      })
      .catch((error) => log(`a progress message was not sent: ${error.message}`));
  };
}

const handlers = {
  absorb: async (args, extra) => absorb(config, args, progress(extra)),
  look: async (args, extra) => look(config, args, progress(extra)),
  search_notes: async ({ query, limit }) => ({ notes: await searchNotes(notesFolder(), query, limit) }),
  read_note: async ({ file_name }) => readNote(notesFolder(), file_name),
};

const server = new McpServer({ name: NAME, version: VERSION });
registerTools(server, handlers, (text) => mask(text, config.key));
await server.connect(new StdioServerTransport());
log(`started, node ${process.version}, key ${config.key === null ? "not set" : "set"}`);
