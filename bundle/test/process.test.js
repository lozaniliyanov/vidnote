// Starts the server as the manifest says and reads its stdout line by line. The SDK's client would hide a line that is
// not MCP.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/sdk/types.js";
import { ID, INTERACTIONS, KEY, LINK, OEMBED, WATCH, answer, flow, freshState } from "./flow.js";

const bundle = dirname(dirname(fileURLToPath(import.meta.url)));
const manifest = JSON.parse(readFileSync(join(bundle, "manifest.json"), "utf8"));

// Fills the placeholders of the manifest as an MCP host does.
function launch(settings, extraEnv) {
  const fill = (text) => text.replace("${__dirname}", bundle).replace(/\$\{user_config\.(\w+)\}/g, (_, name) => settings[name]);
  const { command, args, env } = manifest.server.mcp_config;
  const variables = Object.fromEntries(Object.entries(env).map(([k, v]) => [k, fill(v)]));
  const child = spawn(command === "node" ? process.execPath : command, args.map(fill), {
    env: { PATH: process.env.PATH, ...variables, ...extraEnv },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let out = "";
  let err = "";
  const lines = [];
  const waiting = [];
  child.stdout.on("data", (c) => {
    out += c;
    let at;
    while ((at = out.indexOf("\n")) >= 0) {
      const line = out.slice(0, at);
      out = out.slice(at + 1);
      lines.push(line);
      for (const w of [...waiting]) w();
    }
  });
  child.stderr.on("data", (c) => (err += c));
  const send = (message) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  // The answer to the request `id`, within 5 s.
  const answerTo = (id) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no answer to ${id}; stdout: ${lines.join("\n")}; stderr: ${err}`)), 5000);
      const look = () => {
        const found = lines.map((l) => { try { return JSON.parse(l); } catch { return null; } }).find((m) => m?.id === id);
        if (found) {
          clearTimeout(timer);
          waiting.splice(waiting.indexOf(look), 1);
          resolve(found);
        }
      };
      waiting.push(look);
      look();
    });
  const end = () =>
    new Promise((resolve) => {
      child.once("exit", resolve);
      child.stdin.end();
      child.kill();
    });
  return { send, answerTo, end, lines, stderr: () => err, rest: () => out };
}

test("the server, started as the manifest says, absorbs a link with progress and writes only MCP to stdout", async () => {
  await flow(async (ctx) => {
    ctx.youtube.queue("GET", "/oembed", { body: OEMBED });
    ctx.youtube.queue("GET", "/watch", { body: WATCH });
    ctx.gemini.queue("POST", INTERACTIONS, { status: 503, body: { error: { code: "service_unavailable", message: "busy" } } });
    ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-b"));
    const server = launch(
      { gemini_api_key: KEY, notes_folder: ctx.folder, plenty_first: "false" },
      { HOME: ctx.home, USERPROFILE: ctx.home, VIDNOTE_GEMINI_BASE_URL: ctx.gemini.baseUrl, VIDNOTE_YOUTUBE_BASE_URL: ctx.youtube.baseUrl },
    );
    try {
      server.send({ id: 1, method: "initialize", params: { protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "t", version: "0" } } });
      assert.equal((await server.answerTo(1)).result.serverInfo.name, "vidnote");
      server.send({ method: "notifications/initialized" });
      server.send({ id: 2, method: "tools/list" });
      assert.deepEqual((await server.answerTo(2)).result.tools.map((t) => t.name).sort(), ["absorb", "look", "read_note", "search_notes"]);
      server.send({ id: 3, method: "tools/call", params: { name: "absorb", arguments: { source: LINK }, _meta: { progressToken: "p1" } } });
      const called = (await server.answerTo(3)).result;
      assert.equal(called.isError, undefined, JSON.stringify(called));
      // The date comes from the server's own clock, so only its form is known.
      assert.match(called.structuredContent.note, new RegExp(`^\\d{4}-\\d\\d-\\d\\d-${ID}\\.md$`));
      assert.equal(called.structuredContent.model, "gemini-b");
      const { attempts } = called.structuredContent;
      assert.ok(Array.isArray(attempts), JSON.stringify(called.structuredContent));
      assert.deepEqual(attempts.map((a) => [a.model, a.result]), [["gemini-a", "busy"], ["gemini-b", "answered"]]);
      for (const a of attempts) assert.ok(Number.isInteger(a.seconds) && a.seconds >= 0, JSON.stringify(a));

      const messages = server.lines.map((l) => JSON.parse(l));
      const progress = messages.filter((m) => m.method === "notifications/progress").map((m) => m.params);
      assert.deepEqual(progress, [
        { progressToken: "p1", progress: 1, total: 2, message: "trying gemini-a" },
        { progressToken: "p1", progress: 2, total: 2, message: "trying gemini-b" },
      ]);
      for (const m of messages) assert.equal(m.jsonrpc, "2.0");
      assert.equal(server.rest(), "");
      assert.ok(server.stderr().length > 0);
      assert.ok(!server.stderr().includes(KEY));
      assert.ok(!server.lines.join("\n").includes(KEY));
      for (const line of server.stderr().trim().split("\n")) assert.match(line, /^\[vidnote \d{4}-\d\d-\d\dT[^\]]+\] /);
    } finally {
      await server.end();
    }
    // A fresh check by the server's own clock, so that it runs no model check.
  }, { state: freshState({ checked_at: new Date().toISOString() }) });
});
