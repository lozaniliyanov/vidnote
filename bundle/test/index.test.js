import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const entry = fileURLToPath(new URL("../server/index.js", import.meta.url));
const home = mkdtempSync(join(tmpdir(), "vidnote-index-"));
test.after(() => rmSync(home, { recursive: true, force: true }));
const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home };

test("absorb-addon-v1 AC-4: the started server speaks MCP on stdout, offers the four tools, and absorb with no key fails at step key", async () => {
  const transport = new StdioClientTransport({ command: process.execPath, args: [entry], env, stderr: "pipe" });
  const client = new Client({ name: "t", version: "0.0.0" });
  await client.connect(transport);
  try {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((t) => t.name).sort(), ["absorb", "look", "read_note", "search_notes"]);
    const r = await client.callTool({ name: "absorb", arguments: { source: "https://youtu.be/abcDEF_-123" } });
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /^absorb failed at step key: .*gemini_api_key/);
  } finally {
    await client.close();
  }
});

test("absorb-addon-v1 S-12: a plenty_first that is not true or false ends the server with one stderr line naming it and exit 1", () => {
  const r = spawnSync(process.execPath, [entry], { env: { ...env, VIDNOTE_PLENTY_FIRST: "yes" }, encoding: "utf8", timeout: 10_000 });
  assert.equal(r.status, 1);
  assert.equal(r.stdout, "");
  assert.equal(r.stderr.trim().split("\n").length, 1);
  assert.match(r.stderr, /plenty_first/);
});
