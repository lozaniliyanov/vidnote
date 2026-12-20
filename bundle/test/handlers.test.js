import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const entry = fileURLToPath(new URL("../server/index.js", import.meta.url));
const home = mkdtempSync(join(tmpdir(), "vidnote-handlers-"));
test.after(() => rmSync(home, { recursive: true, force: true }));

async function withServer(extraEnv, run) {
  const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, ...extraEnv };
  const client = new Client({ name: "t", version: "0.0.0" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [entry], env, stderr: "pipe" }));
  try {
    return await run(client);
  } finally {
    await client.close();
  }
}

test("absorb-addon-v1 AC-31: search_notes and read_note work on the notes folder of the setting", async () => {
  const folder = join(home, "notes");
  mkdirSync(folder);
  writeFileSync(join(folder, "2026-12-20-a.md"), '---\ntitle: "T"\n---\n\nthe Needle line\n');
  await withServer({ VIDNOTE_NOTES_FOLDER: folder }, async (client) => {
    const found = await client.callTool({ name: "search_notes", arguments: { query: "needle" } });
    assert.deepEqual(found.structuredContent, { notes: [{ name: "2026-12-20-a.md", title: "T", line: 5, text: "the Needle line" }] });
    const read = await client.callTool({ name: "read_note", arguments: { name: "2026-12-20-a.md" } });
    assert.equal(read.structuredContent.text, '---\ntitle: "T"\n---\n\nthe Needle line\n');
    const refused = await client.callTool({ name: "read_note", arguments: { name: "../x.md" } });
    assert.equal(refused.isError, true);
    assert.match(refused.content[0].text, /^read_note refused: /);
  });
});

test("absorb-addon-v1 S-12: a notes folder that is not absolute refuses search_notes and read_note and names the setting", async () => {
  await withServer({ VIDNOTE_NOTES_FOLDER: "relative/notes" }, async (client) => {
    for (const [name, args] of [["search_notes", { query: "x" }], ["read_note", { name: "a.md" }]]) {
      const r = await client.callTool({ name, arguments: args });
      assert.equal(r.isError, true, name);
      assert.match(r.content[0].text, new RegExp(`^${name} refused: .*notes_folder`), name);
    }
  });
});

test("absorb-addon-v1 AC-31: a missing notes folder gives an empty list", async () => {
  await withServer({}, async (client) => {
    const r = await client.callTool({ name: "search_notes", arguments: { query: "x" } });
    assert.deepEqual(r.structuredContent, { notes: [] });
  });
});

test("absorb-addon-v1 AC-31: with no limit given the list holds 10 notes", async () => {
  const folder = join(home, "many");
  mkdirSync(folder);
  for (let i = 10; i < 22; i++) writeFileSync(join(folder, `2026-12-${i}-n.md`), "word\n");
  await withServer({ VIDNOTE_NOTES_FOLDER: folder }, async (client) => {
    const r = await client.callTool({ name: "search_notes", arguments: { query: "word" } });
    assert.equal(r.structuredContent.notes.length, 10);
    assert.equal(r.structuredContent.notes[0].name, "2026-12-21-n.md");
  });
});
