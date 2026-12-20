import { test } from "node:test";
import assert from "node:assert/strict";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { registerTools } from "../server/tools.js";
import { Failure, Refusal } from "../server/failure.js";

// A client and a server in one process; every handler records its calls and answers a fixed value.
async function harness(overrides = {}) {
  const calls = [];
  const answer = {
    absorb: { note: "2026-12-20-abcdefghijk.md", text: "text", model: "m" },
    look: { description: "d", model: "m" },
    search_notes: { notes: [] },
    read_note: { name: "a.md", text: "t" },
  };
  const handlers = {};
  for (const name of Object.keys(answer)) {
    handlers[name] = overrides[name] ?? (async (args) => {
      calls.push({ name, args });
      return answer[name];
    });
  }
  const server = new McpServer({ name: "vidnote", version: "0.0.0" });
  registerTools(server, handlers);
  const client = new Client({ name: "t", version: "0.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  // Either shape of a refusal (a protocol error or an error result) comes back as { refused, text }.
  async function call(name, args) {
    try {
      const r = await client.callTool({ name, arguments: args });
      return { refused: r.isError === true, text: r.content.map((c) => c.text).join("\n"), result: r };
    } catch (e) {
      return { refused: true, text: String(e.message) };
    }
  }
  return { client, call, calls, close: () => client.close() };
}

const VALID = {
  absorb: { source: "https://youtu.be/abcdefghijk" },
  look: { source: "https://youtu.be/abcdefghijk" },
  search_notes: { query: "x" },
  read_note: { name: "a.md" },
};

test("absorb-addon-v1 AC-4: the server offers the four tools and no other", async () => {
  const h = await harness();
  const { tools } = await h.client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), ["absorb", "look", "read_note", "search_notes"]);
  for (const t of tools) {
    assert.equal(t.inputSchema.additionalProperties, false, `${t.name} closed`);
    assert.ok(t.description.length > 20, `${t.name} described`);
  }
  assert.match(tools.find((t) => t.name === "absorb").description, /Gemini/);
  assert.match(tools.find((t) => t.name === "look").description, /Gemini/);
  assert.match(tools.find((t) => t.name === "look").description, /nothing is (kept|written)/i);
  // absorb-addon-v1 AC-26, AC-27: both descriptions name the attempts of the result.
  assert.match(tools.find((t) => t.name === "absorb").description, /attempts.*model tried.*seconds/);
  assert.match(tools.find((t) => t.name === "look").description, /attempts/);
  await h.close();
});

test("absorb-addon-v1 AC-35: the schema takes again true and false and refuses another type naming again", async () => {
  const h = await harness();
  for (const again of ["yes", 1, null]) {
    const r = await h.call("absorb", { source: "s", again });
    assert.equal(r.refused, true, JSON.stringify(again));
    assert.match(r.text, /\bagain\b/, r.text);
  }
  assert.equal(h.calls.length, 0);
  await h.call("absorb", { source: "s", again: true });
  await h.call("absorb", { source: "s", again: false });
  assert.deepEqual(h.calls.map((c) => c.args), [{ source: "s", again: true }, { source: "s", again: false }]);
  await h.close();
});

test("absorb-addon-v1 AC-26: the description of absorb names again and notice", async () => {
  const h = await harness();
  const { tools } = await h.client.listTools();
  const absorb = tools.find((t) => t.name === "absorb");
  for (const sentence of [
    "again: true writes the note of a link again: it asks only the models at or above the one that wrote the kept note, in the best order, and replaces the kept note only when a new note is written.",
    "When a better model was tried and did not answer, the result also holds notice: one line to tell the user.",
  ]) {
    assert.ok(absorb.description.includes(sentence), `the description lacks: ${sentence}`);
  }
  assert.equal(absorb.inputSchema.properties.again.type, "boolean");
  await h.close();
});

test("absorb-addon-v1 AC-4: each tool refuses an unknown argument, names it, and its handler is not called", async () => {
  const h = await harness();
  for (const name of Object.keys(VALID)) {
    const r = await h.call(name, { ...VALID[name], bogus_arg: 1 });
    assert.equal(r.refused, true, name);
    assert.match(r.text, /bogus_arg/, name);
  }
  assert.equal(h.calls.length, 0);
  await h.close();
});

test("absorb-addon-v1 AC-4: each tool refuses a wrong type, a value out of its set and a non-whole number, and names the argument", async () => {
  const h = await harness();
  const rows = [
    ["absorb", { source: 5 }, "source"],
    ["absorb", { source: "x", project: 5 }, "project"],
    ["absorb", { source: "x", model: "cheap" }, "model"],
    ["look", { source: 5 }, "source"],
    ["look", { source: "x", question: 5 }, "question"],
    ["look", { source: "x", model: "cheap" }, "model"],
    ["look", { source: "x", from: 1.5 }, "from"],
    ["look", { source: "x", to: "9" }, "to"],
    ["look", { source: "x", from: -1 }, "from"],
    ["search_notes", { query: 5 }, "query"],
    ["search_notes", { query: "x", limit: 0 }, "limit"],
    ["search_notes", { query: "x", limit: 51 }, "limit"],
    ["search_notes", { query: "x", limit: 2.5 }, "limit"],
    ["read_note", { name: 5 }, "name"],
    ["absorb", {}, "source"],
    ["read_note", {}, "name"],
  ];
  for (const [tool, args, arg] of rows) {
    const r = await h.call(tool, args);
    assert.equal(r.refused, true, `${tool} ${JSON.stringify(args)}`);
    assert.match(r.text, new RegExp(`\\b${arg}\\b`), `${tool} ${JSON.stringify(args)}: ${r.text}`);
  }
  assert.equal(h.calls.length, 0);
  await h.close();
});

test("absorb-addon-v1 S-15: a blank source, project, question or query is refused and names the argument", async () => {
  const h = await harness();
  const rows = [
    ["absorb", { source: "  " }, "source"],
    ["absorb", { source: "" }, "source"],
    ["absorb", { source: "x", project: " " }, "project"],
    ["look", { source: "\t" }, "source"],
    ["look", { source: "x", question: "" }, "question"],
    ["search_notes", { query: " " }, "query"],
    ["search_notes", { query: "" }, "query"],
  ];
  for (const [tool, args, arg] of rows) {
    const r = await h.call(tool, args);
    assert.equal(r.refused, true, `${tool} ${JSON.stringify(args)}`);
    assert.match(r.text, new RegExp(`\\b${arg}\\b`), r.text);
  }
  assert.equal(h.calls.length, 0);
  await h.close();
});

test("absorb-addon-v1 AC-4: a valid call reaches the handler with its arguments, the limit defaulted to 10, and project untrimmed", async () => {
  const h = await harness();
  await h.call("search_notes", { query: "x" });
  await h.call("absorb", { source: "s", project: " p " });
  assert.deepEqual(h.calls[0].args, { query: "x", limit: 10 });
  assert.equal(h.calls[1].args.project, " p ");
  await h.close();
});

test("absorb-addon-v1 AC-4: a result is structuredContent and the same JSON as one text block", async () => {
  const h = await harness();
  const r = await h.call("look", VALID.look);
  assert.equal(r.refused, false);
  assert.deepEqual(r.result.structuredContent, { description: "d", model: "m" });
  assert.equal(r.result.content.length, 1);
  assert.equal(r.result.content[0].type, "text");
  assert.deepEqual(JSON.parse(r.result.content[0].text), r.result.structuredContent);
  await h.close();
});

test("absorb-addon-v1 AC-28: a Failure and a Refusal come back as an error result with the one text of failure.js", async () => {
  const h = await harness({
    absorb: async () => { throw new Failure({ step: "source", source: "https://example.org/x", detail: "not a YouTube link" }); },
    look: async () => { throw new Failure({ step: "key", detail: "the setting gemini_api_key is not set" }); },
    read_note: async () => { throw new Refusal("the name has a slash"); },
  });
  const a = await h.call("absorb", VALID.absorb);
  assert.equal(a.result.isError, true);
  assert.equal(a.result.content.length, 1);
  assert.equal(a.text, "absorb failed at step source for https://example.org/x: not a YouTube link");
  assert.equal((await h.call("look", VALID.look)).text, "look failed at step key: the setting gemini_api_key is not set");
  assert.equal((await h.call("read_note", VALID.read_note)).text, "read_note refused: the name has a slash");
  await h.close();
});
