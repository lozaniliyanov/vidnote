// Starts the server as the manifest says and reads its stdout line by line. The SDK's client would hide a line that is
// not MCP.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/server";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/server/validators/ajv";
import { FILE_NAME, ID, INTERACTIONS, UPLOAD, KEY, LINK, OEMBED, WATCH, answer, flow, freshState } from "./flow.js";

const bundle = dirname(dirname(fileURLToPath(import.meta.url)));
const manifest = JSON.parse(readFileSync(join(bundle, "manifest.json"), "utf8"));

// Fills the placeholders of the manifest as an MCP host does. The placeholder of a setting that is not given stays.
function launch(settings, extraEnv) {
  const fill = (text) =>
    text
      .replace("${__dirname}", bundle)
      .replace(/\$\{user_config\.(\w+)\}/g, (placeholder, name) => settings[name] ?? placeholder);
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
      const timer = setTimeout(
        () => reject(new Error(`no answer to ${id}; stdout: ${lines.join("\n")}; stderr: ${err}`)),
        5000,
      );
      const look = () => {
        const found = lines
          .map((l) => {
            try {
              return JSON.parse(l);
            } catch {
              return null;
            }
          })
          .find((m) => m?.id === id);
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
  const open = async () => {
    const params = {
      protocolVersion: LATEST_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "t", version: "0" },
    };
    send({ id: 1, method: "initialize", params });
    assert.equal((await answerTo(1)).result.serverInfo.name, "vidnote");
    send({ method: "notifications/initialized" });
  };
  let id = 1;
  const ask = async (method, params) => {
    id += 1;
    send({ id, method, params });
    return (await answerTo(id)).result;
  };
  const call = (name, args, meta) => ask("tools/call", { name, arguments: args, _meta: meta });
  const listTools = async () => (await ask("tools/list", {})).tools;
  // A tool call whose answer is not waited for. Gives its id.
  const start = (name, args, meta) => {
    id += 1;
    send({ id, method: "tools/call", params: { name, arguments: args, _meta: meta } });
    return id;
  };
  const cancel = (requestId) => send({ method: "notifications/cancelled", params: { requestId } });
  return { child, open, call, start, cancel, listTools, end, lines, stderr: () => err, rest: () => out };
}

// A temporary home folder, so that no test reads the state or the notes of the person who runs it.
const home = mkdtempSync(join(tmpdir(), "vidnote-process-"));
test.after(() => rmSync(home, { recursive: true, force: true }));
const HOME_ENV = { HOME: home, USERPROFILE: home };

test("the server, started as the manifest says, absorbs a link with progress and writes only MCP to stdout", async () => {
  await flow(
    async (ctx) => {
      ctx.youtube.queue("GET", "/oembed", { body: OEMBED });
      ctx.youtube.queue("GET", "/watch", { body: WATCH });
      ctx.gemini.queue("POST", INTERACTIONS, {
        status: 503,
        body: { error: { code: "service_unavailable", message: "busy" } },
      });
      ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-b"));
      const server = launch(
        { gemini_api_key: KEY, notes_folder: ctx.folder, plenty_first: "false" },
        {
          HOME: ctx.home,
          USERPROFILE: ctx.home,
          VIDNOTE_GEMINI_BASE_URL: ctx.gemini.baseUrl,
          VIDNOTE_YOUTUBE_BASE_URL: ctx.youtube.baseUrl,
        },
      );
      try {
        await server.open();
        const called = await server.call("absorb", { source: LINK }, { progressToken: "p1" });
        assert.equal(called.isError, undefined, JSON.stringify(called));
        // The date comes from the server's own clock, so only its form is known.
        assert.match(called.structuredContent.file_name, new RegExp(`^\\d{4}-\\d\\d-\\d\\d-${ID}\\.md$`));
        assert.equal(called.structuredContent.model, "gemini-b");
        const { attempts } = called.structuredContent;
        assert.ok(Array.isArray(attempts), JSON.stringify(called.structuredContent));
        assert.deepEqual(
          attempts.map((a) => [a.model, a.result]),
          [
            ["gemini-a", "busy"],
            ["gemini-b", "answered"],
          ],
        );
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
        for (const line of server.stderr().trim().split("\n"))
          assert.match(line, /^\[vidnote \d{4}-\d\d-\d\dT[^\]]+\] /);
      } finally {
        await server.end();
      }
      // A fresh check by the server's own clock, so that it runs no model check.
    },
    { state: freshState({ checked_at: new Date().toISOString() }) },
  );
});

test("the progress of a first call counts on from the model check to the attempts", async () => {
  await flow(
    async (ctx) => {
      ctx.gemini.queue("GET", "/v1beta/models", {
        body: { models: [{ name: "models/m", supportedGenerationMethods: ["generateContent"] }] },
      });
      ctx.gemini.queue("POST", INTERACTIONS, answer("m", "PELICAN"));
      ctx.gemini.queue("POST", INTERACTIONS, answer("m", "A screen."));
      const server = launch(
        { gemini_api_key: KEY, notes_folder: ctx.folder },
        { HOME: ctx.home, USERPROFILE: ctx.home, VIDNOTE_GEMINI_BASE_URL: ctx.gemini.baseUrl },
      );
      try {
        await server.open();
        const called = await server.call("look", { source: LINK, from: 0, to: 5 }, { progressToken: "p" });
        assert.equal(called.isError, undefined, JSON.stringify(called));
        const progress = server.lines
          .map((l) => JSON.parse(l))
          .filter((m) => m.method === "notifications/progress")
          .map(({ params: { progress, total, message } }) => [progress, total, message]);
        assert.deepEqual(progress, [
          [1, 2, "first a check of the models: testing m"],
          [2, 2, "trying m"],
        ]);
      } finally {
        await server.end();
      }
    },
    { state: null },
  );
});

test("each tool's result meets the output schema that the tool declares", async () => {
  await flow(
    async (ctx) => {
      mkdirSync(ctx.folder);
      writeFileSync(join(ctx.folder, "2026-01-01-abcdefghijk.md"), "a needle and no header\n");
      writeFileSync(join(ctx.folder, "2026-01-02-b.md"), '---\ntitle: "T"\nproject: "p"\n---\n\na needle\n');
      ctx.queueLink();
      ctx.gemini.queue("POST", INTERACTIONS, {
        status: 503,
        body: { error: { code: "service_unavailable", message: "busy" } },
      });
      ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-b"));
      ctx.queueUpload({ chunks: 1 });
      ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-a"));
      ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-a", "A screen."));
      // The fields that each row must hold show that the row covers its case.
      const rows = [
        [
          "absorb with a notice",
          "absorb",
          { source: LINK },
          ["attempts", "caution", "file_name", "model", "notice", "text"],
        ],
        [
          "absorb of a file, with no notice",
          "absorb",
          { source: ctx.videoFile() },
          ["attempts", "caution", "file_name", "model", "text"],
        ],
        [
          "absorb of a saved note that names no model",
          "absorb",
          { source: "https://youtu.be/abcdefghijk" },
          ["attempts", "caution", "file_name", "text"],
        ],
        ["look", "look", { source: LINK, from: 0, to: 5 }, ["attempts", "caution", "description", "model"]],
        ["search_notes", "search_notes", { query: "needle" }, ["caution", "notes"]],
        ["read_note", "read_note", { file_name: "2026-01-02-b.md" }, ["caution", "file_name", "text"]],
      ];
      const server = launch(
        { gemini_api_key: KEY, notes_folder: ctx.folder, plenty_first: "false" },
        {
          HOME: ctx.home,
          USERPROFILE: ctx.home,
          VIDNOTE_GEMINI_BASE_URL: ctx.gemini.baseUrl,
          VIDNOTE_YOUTUBE_BASE_URL: ctx.youtube.baseUrl,
        },
      );
      try {
        await server.open();
        const tools = await server.listTools();
        for (const [what, tool, args, fields] of rows) {
          const { outputSchema } = tools.find((t) => t.name === tool);
          assert.ok(outputSchema, `${tool} declares an output schema`);
          const { isError, structuredContent, content } = await server.call(tool, args);
          assert.equal(isError, undefined, `${what}: ${content[0].text}`);
          const checked = new AjvJsonSchemaValidator().getValidator(outputSchema)(structuredContent);
          assert.ok(checked.valid, `${what}: ${checked.errorMessage}`);
          assert.deepEqual(Object.keys(structuredContent).sort(), fields, what);
          if (tool === "search_notes") {
            assert.deepEqual(
              structuredContent.notes.map((n) => Object.keys(n).sort()),
              [
                ["file_name", "line", "project", "text", "title"],
                ["file_name", "line", "text"],
              ],
            );
          }
        }
      } finally {
        await server.end();
      }
    },
    { state: freshState({ checked_at: new Date().toISOString() }) },
  );
});

// Starts the server on the fake services of `ctx`.
const launchOn = (ctx) =>
  launch(
    { gemini_api_key: KEY, notes_folder: ctx.folder },
    {
      HOME: ctx.home,
      USERPROFILE: ctx.home,
      VIDNOTE_GEMINI_BASE_URL: ctx.gemini.baseUrl,
      VIDNOTE_YOUTUBE_BASE_URL: ctx.youtube.baseUrl,
    },
  );
const CHECKED = () => ({ state: freshState({ checked_at: new Date().toISOString() }) });
const DELETE = `/v1beta/${FILE_NAME}`;

// Waits until `done` gives true, at most 5 s.
async function until(done, what) {
  for (let i = 0; i < 250; i++) {
    if (done()) return;
    await sleep(20);
  }
  assert.fail(`did not happen within 5 s: ${what}`);
}

test("a cancelled absorb asks no other model, writes no note and deletes the copy at Google", async () => {
  await flow(async (ctx) => {
    ctx.queueUpload({ chunks: 1 });
    // The first model fails after the cancel, and the next one would answer.
    ctx.gemini.queue("POST", INTERACTIONS, { delayMs: 600, status: 503, body: "" });
    ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-b"));
    const server = launchOn(ctx);
    try {
      await server.open();
      const id = server.start("absorb", { source: ctx.videoFile() });
      await until(() => ctx.sent().length === 1, "the first model is asked");
      server.cancel(id);
      await until(() => ctx.gemini.requestsFor("DELETE", DELETE).length === 1, "the copy is deleted");
      await sleep(800);
      assert.equal(ctx.sent().length, 1);
      assert.equal(existsSync(ctx.folder), false);
      // The server still answers.
      assert.equal((await server.call("search_notes", { query: "x" })).isError, undefined);
    } finally {
      await server.end();
    }
  }, CHECKED());
});

const NO_SIGNALS = process.platform === "win32" && "Windows ends a process at once, with no signal to it";

for (const [what, stop, skip] of [
  ["SIGTERM", (child) => child.kill("SIGTERM"), NO_SIGNALS],
  ["SIGINT", (child) => child.kill("SIGINT"), NO_SIGNALS],
  ["SIGHUP", (child) => child.kill("SIGHUP"), NO_SIGNALS],
  ["the end of stdin", (child) => child.stdin.end(), false],
]) {
  test(`at ${what} the server deletes the copy at Google, then ends`, { skip }, async () => {
    await flow(async (ctx) => {
      ctx.queueUpload({ chunks: 1, remove: { delayMs: 200, body: {} } });
      ctx.gemini.queue("POST", INTERACTIONS, { delayMs: 60_000, body: "" });
      const server = launchOn(ctx);
      try {
        await server.open();
        server.start("absorb", { source: ctx.videoFile() });
        await until(() => ctx.sent().length === 1, "the model is asked");
        stop(server.child);
        await until(() => server.child.exitCode !== null || server.child.signalCode !== null, "the process ends");
        assert.equal(server.child.exitCode, 0);
        assert.equal(ctx.gemini.requestsFor("DELETE", DELETE).length, 1);
        assert.ok(!server.stderr().includes("was not deleted"), server.stderr());
      } finally {
        if (server.child.exitCode === null && server.child.signalCode === null) await server.end();
      }
    }, CHECKED());
  });
}

test("a client that goes away during the last chunk leaves no copy at Google", async () => {
  await flow(async (ctx) => {
    let server;
    ctx.gemini.queue("POST", UPLOAD, {
      headers: { "x-goog-upload-url": `${ctx.gemini.baseUrl}${UPLOAD}?upload_id=u1` },
    });
    ctx.gemini.queue("POST", UPLOAD, () => {
      // All three pipes close, as when the client's process is killed: a later write to stdout or stderr fails.
      for (const pipe of ["stdin", "stdout", "stderr"]) server.child[pipe].destroy();
      return { delayMs: 300, body: { file: { name: FILE_NAME, uri: "https://x", state: "ACTIVE" } } };
    });
    ctx.gemini.queue("DELETE", DELETE, { body: {} });
    server = launchOn(ctx);
    try {
      await server.open();
      // With a token the server has a progress message to send after the chunk.
      server.start("absorb", { source: ctx.videoFile() }, { progressToken: "p" });
      await until(() => server.child.exitCode !== null || server.child.signalCode !== null, "the process ends");
      assert.equal(ctx.gemini.requestsFor("DELETE", DELETE).length, 1);
      assert.equal(server.child.exitCode, 0);
    } finally {
      if (server.child.exitCode === null && server.child.signalCode === null) server.child.kill("SIGKILL");
    }
  }, CHECKED());
});

test("the process searches and reads the notes folder of the setting", async () => {
  const folder = join(home, "notes");
  mkdirSync(folder);
  const text = '---\ntitle: "T"\n---\n\nthe Needle line\n';
  writeFileSync(join(folder, "2026-12-20-a.md"), text);
  const server = launch({ gemini_api_key: "", notes_folder: folder, plenty_first: "false" }, HOME_ENV);
  try {
    await server.open();
    const found = await server.call("search_notes", { query: "needle" });
    assert.deepEqual(found.structuredContent.notes, [
      { file_name: "2026-12-20-a.md", title: "T", line: 5, text: "the Needle line" },
    ]);
    const read = await server.call("read_note", { file_name: "2026-12-20-a.md" });
    assert.equal(read.structuredContent.text, text);
  } finally {
    await server.end();
  }
});

test("a key given as the source or as a file name does not come back in the refusal", async () => {
  // Not in the form of Google's keys, which the mask hides without knowing the user's key.
  const key = "another-form-of-key-0123456789";
  const server = launch({ gemini_api_key: key, notes_folder: join(home, "none"), plenty_first: "false" }, HOME_ENV);
  try {
    await server.open();
    for (const [name, args] of [
      ["absorb", { source: `https://example.org/${key}` }],
      ["look", { source: key }],
      ["read_note", { file_name: `${key}.md` }],
    ]) {
      const refused = await server.call(name, args);
      assert.equal(refused.isError, true, name);
      assert.ok(!refused.content[0].text.includes(key), refused.content[0].text);
    }
  } finally {
    await server.end();
  }
});

test("with a notes folder that is not absolute the process starts, and search_notes and read_note name the setting", async () => {
  const server = launch({ gemini_api_key: "", notes_folder: "relative/notes", plenty_first: "false" }, HOME_ENV);
  try {
    await server.open();
    for (const [name, args] of [
      ["search_notes", { query: "x" }],
      ["read_note", { file_name: "a.md" }],
    ]) {
      const refused = await server.call(name, args);
      assert.equal(refused.isError, true, name);
      assert.match(refused.content[0].text, new RegExp(`^${name} refused: .*notes_folder`), name);
    }
  } finally {
    await server.end();
  }
});

test("with a minutes_per_model out of its range the process starts, and a video tool names the setting and the range", async () => {
  // No server listens there: a call that is not refused reaches neither Google nor YouTube.
  const nowhere = { VIDNOTE_GEMINI_BASE_URL: "http://127.0.0.1:9", VIDNOTE_YOUTUBE_BASE_URL: "http://127.0.0.1:9" };
  const settings = { gemini_api_key: KEY, notes_folder: join(home, "none"), minutes_per_model: "60" };
  const server = launch(settings, { ...HOME_ENV, ...nowhere });
  try {
    await server.open();
    const refused = await server.call("look", { source: LINK });
    assert.equal(refused.isError, true);
    assert.match(refused.content[0].text, /minutes_per_model must be a number from 1 to 10, got "60"/);
  } finally {
    await server.end();
  }
});

test("a plenty_first that is not true or false ends the process with exit 1 and one stderr line that names it", async () => {
  const server = launch({ gemini_api_key: "", notes_folder: "", plenty_first: "yes" }, HOME_ENV);
  const [code] = await once(server.child, "close");
  assert.equal(code, 1);
  assert.deepEqual(server.lines, []);
  assert.match(server.stderr(), /^[^\n]*plenty_first[^\n]*\n$/);
});
