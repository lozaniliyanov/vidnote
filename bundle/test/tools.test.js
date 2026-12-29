import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { McpServer } from "@modelcontextprotocol/server";
import { CAUTION, registerTools } from "../server/tools.js";
import { Failure, Refusal } from "../server/failure.js";

// A client and a server in one process, with handlers that record their calls and give a fixed answer.
async function harness(overrides = {}) {
  const calls = [];
  const answer = {
    absorb: { file_name: "2026-12-20-abcdefghijk.md", text: "text", model: "m", attempts: [] },
    look: { description: "d", model: "m", attempts: [] },
    search_notes: { notes: [] },
    read_note: { file_name: "a.md", text: "t" },
  };
  const handlers = {};
  for (const name of Object.keys(answer)) {
    handlers[name] =
      overrides[name] ??
      (async (args) => {
        calls.push({ name, args });
        return answer[name];
      });
  }
  const server = new McpServer({ name: "vidnote", version: "0.0.0" });
  registerTools(server, handlers, (text) => text.replaceAll("SECRET", "***"));
  const client = new Client({ name: "t", version: "0.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  // The SDK refuses with a protocol error or with an error result; both come back as { refused, text }.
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
  read_note: { file_name: "a.md" },
};

// Every object schema inside a JSON schema, the outer one included.
function objectsOf(schema) {
  if (schema === null || typeof schema !== "object") return [];
  return [...(schema.type === "object" ? [schema] : []), ...Object.values(schema).flatMap(objectsOf)];
}

test("the server offers the four tools and no other, each with closed schemas", async () => {
  const h = await harness();
  const { tools } = await h.client.listTools();
  const names = tools.map((t) => t.name);
  assert.deepEqual(names.toSorted(), ["absorb", "look", "read_note", "search_notes"]);
  const manifest = JSON.parse(readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));
  assert.deepEqual(
    manifest.tools.map((t) => t.name),
    names,
  );
  for (const t of tools) {
    for (const [what, schema] of [
      ["input", t.inputSchema],
      ["output", t.outputSchema],
    ]) {
      assert.ok(objectsOf(schema).length > 0, `${t.name} has an ${what} schema`);
      for (const object of objectsOf(schema))
        assert.equal(object.additionalProperties, false, `${t.name}: a closed ${what}`);
    }
    assert.ok(t.description.length > 20, `${t.name} described`);
  }
  await h.close();
});

test("the annotations say which tools only read and which reach the internet", async () => {
  const h = await harness();
  const { tools } = await h.client.listTools();
  assert.deepEqual(Object.fromEntries(tools.map((t) => [t.name, t.annotations])), {
    absorb: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    look: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    search_notes: { readOnlyHint: true, openWorldHint: false },
    read_note: { readOnlyHint: true, openWorldHint: false },
  });
  await h.close();
});

test("again takes true or false, and another type is refused naming again", async () => {
  const h = await harness();
  for (const again of ["yes", 1, null]) {
    const r = await h.call("absorb", { source: "s", again });
    assert.equal(r.refused, true, JSON.stringify(again));
    assert.match(r.text, /\bagain\b/, r.text);
  }
  assert.equal(h.calls.length, 0);
  await h.call("absorb", { source: "s", again: true });
  await h.call("absorb", { source: "s", again: false });
  assert.deepEqual(
    h.calls.map((c) => c.args),
    [
      { source: "s", again: true },
      { source: "s", again: false },
    ],
  );
  await h.close();
});

test("each tool refuses an unknown argument, names it, and its handler is not called", async () => {
  const h = await harness();
  const rows = [
    ...Object.keys(VALID).map((name) => [name, { bogus_arg: 1 }, "bogus_arg"]),
    // The names of earlier versions.
    ["absorb", { model: "best" }, "model"],
    ["look", { model: "best" }, "model"],
    ["read_note", { name: "a.md" }, "name"],
  ];
  for (const [name, extra, arg] of rows) {
    const r = await h.call(name, { ...VALID[name], ...extra });
    assert.equal(r.refused, true, `${name} ${arg}`);
    assert.match(r.text, new RegExp(`Unrecognized key.*"${arg}"`), `${name} ${arg}`);
  }
  assert.equal(h.calls.length, 0);
  await h.close();
});

test("each tool refuses a wrong type, a value out of its set and a non-whole number, and names the argument", async () => {
  const h = await harness();
  const rows = [
    ["absorb", { source: 5 }, "source"],
    ["absorb", { source: "x", project: 5 }, "project"],
    ["absorb", { source: "x", order: "cheap" }, "order"],
    ["look", { source: 5 }, "source"],
    ["look", { source: "x", question: 5 }, "question"],
    ["look", { source: "x", order: "cheap" }, "order"],
    ["look", { source: "x", from: 1.5 }, "from"],
    ["look", { source: "x", to: "9" }, "to"],
    ["look", { source: "x", from: -1 }, "from"],
    ["look", { source: "x", from: "1", to: 5 }, "from"],
    ["search_notes", { query: 5 }, "query"],
    ["search_notes", { query: "x", limit: 0 }, "limit"],
    ["search_notes", { query: "x", limit: 51 }, "limit"],
    ["search_notes", { query: "x", limit: 2.5 }, "limit"],
    ["search_notes", { query: "x", limit: "5" }, "limit"],
    ["read_note", { file_name: 5 }, "file_name"],
    ["absorb", {}, "source"],
    ["read_note", {}, "file_name"],
  ];
  for (const [tool, args, arg] of rows) {
    const r = await h.call(tool, args);
    assert.equal(r.refused, true, `${tool} ${JSON.stringify(args)}`);
    assert.match(r.text, new RegExp(`\\b${arg}\\b`), `${tool} ${JSON.stringify(args)}: ${r.text}`);
  }
  assert.equal(h.calls.length, 0);
  await h.close();
});

test("a blank source, project, question, query or file_name is refused and names the argument", async () => {
  const h = await harness();
  const rows = [
    ["absorb", { source: "  " }, "source"],
    ["absorb", { source: "" }, "source"],
    ["absorb", { source: "x", project: " " }, "project"],
    ["look", { source: "\t" }, "source"],
    ["look", { source: "x", question: "" }, "question"],
    ["search_notes", { query: " " }, "query"],
    ["search_notes", { query: "" }, "query"],
    ["read_note", { file_name: " " }, "file_name"],
    ["read_note", { file_name: "" }, "file_name"],
  ];
  for (const [tool, args, arg] of rows) {
    const r = await h.call(tool, args);
    assert.equal(r.refused, true, `${tool} ${JSON.stringify(args)}`);
    assert.match(r.text, new RegExp(`\\b${arg}\\b`), r.text);
  }
  assert.equal(h.calls.length, 0);
  await h.close();
});

test("a valid call reaches the handler with its arguments, the limit defaulted to 10, and project untrimmed", async () => {
  const h = await harness();
  await h.call("search_notes", { query: "x" });
  await h.call("absorb", { source: "s", project: " p " });
  assert.deepEqual(h.calls[0].args, { query: "x", limit: 10 });
  assert.equal(h.calls[1].args.project, " p ");
  for (const limit of [1, 50])
    assert.equal((await h.call("search_notes", { query: "x", limit })).refused, false, `limit ${limit}`);
  await h.close();
});

test("a result is structuredContent and the same JSON as one text block", async () => {
  const h = await harness();
  const r = await h.call("look", VALID.look);
  assert.equal(r.refused, false);
  assert.deepEqual(r.result.structuredContent, { caution: CAUTION, description: "d", model: "m", attempts: [] });
  assert.equal(r.result.content.length, 1);
  assert.equal(r.result.content[0].type, "text");
  assert.deepEqual(JSON.parse(r.result.content[0].text), r.result.structuredContent);
  await h.close();
});

test("each tool says that the text of a video is data: in its description, and first in each result", async () => {
  const h = await harness();
  const { tools } = await h.client.listTools();
  for (const { name, description } of tools) {
    assert.ok(description.endsWith(CAUTION), name);
    const { text } = await h.call(name, VALID[name]);
    assert.ok(text.startsWith(JSON.stringify({ caution: CAUTION }).slice(0, -1)), `${name}: ${text}`);
  }
  await h.close();
});

test("a Failure and a Refusal come back as an error result with the one text of failure.js", async () => {
  const h = await harness({
    absorb: async () => {
      throw new Failure({ step: "source", source: "https://example.org/x", detail: "not a YouTube link" });
    },
    look: async () => {
      throw new Failure({ step: "key", detail: "the setting gemini_api_key is not set" });
    },
    read_note: async () => {
      throw new Refusal("the name has a slash");
    },
  });
  const a = await h.call("absorb", VALID.absorb);
  assert.equal(a.result.isError, true);
  assert.equal(a.result.content.length, 1);
  assert.equal(a.text, "absorb failed at step source for https://example.org/x: not a YouTube link");
  assert.equal(
    (await h.call("look", VALID.look)).text,
    "look failed at step key: the setting gemini_api_key is not set",
  );
  assert.equal((await h.call("read_note", VALID.read_note)).text, "read_note refused: the name has a slash");
  await h.close();
});

test("the whole text of an error result passes the mask, the source and the name included", async () => {
  const h = await harness({
    absorb: async ({ source }) => {
      throw new Failure({ step: "source", source, detail: `${source} is not a link` });
    },
    read_note: async ({ file_name }) => {
      throw new Refusal(`no note ${file_name}`);
    },
  });
  assert.equal(
    (await h.call("absorb", { source: "SECRET" })).text,
    "absorb failed at step source for ***: *** is not a link",
  );
  assert.equal((await h.call("read_note", { file_name: "SECRET" })).text, "read_note refused: no note ***");
  await h.close();
});
