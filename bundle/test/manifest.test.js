import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { NAME } from "../server/config.js";

const read = (rel) => JSON.parse(readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8"));
const manifest = read("../manifest.json");

test("absorb-addon-v1 AC-1: the manifest declares exactly the three settings with type, sensitive, required and default", () => {
  assert.deepEqual(Object.keys(manifest.user_config).sort(), ["gemini_api_key", "notes_folder", "plenty_first"]);
  const { gemini_api_key: key, notes_folder: folder, plenty_first: plenty } = manifest.user_config;
  assert.equal(key.type, "string");
  assert.equal(key.sensitive, true);
  assert.equal(key.required, true);
  assert.equal("default" in key, false);
  assert.equal(folder.type, "directory");
  assert.equal(folder.default, "${HOME}/vidnote-notes");
  assert.notEqual(folder.required, true);
  assert.equal(plenty.type, "boolean");
  assert.equal(plenty.default, false);
  assert.notEqual(plenty.required, true);
  for (const [name, s] of Object.entries(manifest.user_config)) {
    assert.equal(typeof s.title, "string", `${name}.title`);
    assert.equal(typeof s.description, "string", `${name}.description`);
  }
});

test("absorb-addon-v1 AC-1: the manifest passes each setting to its variable", () => {
  assert.deepEqual(manifest.server.mcp_config.env, {
    GEMINI_API_KEY: "${user_config.gemini_api_key}",
    VIDNOTE_NOTES_FOLDER: "${user_config.notes_folder}",
    VIDNOTE_PLENTY_FIRST: "${user_config.plenty_first}",
  });
  assert.equal(manifest.server.type, "node");
  assert.equal(manifest.server.entry_point, "server/index.js");
  assert.equal(manifest.server.mcp_config.command, "node");
  assert.deepEqual(manifest.server.mcp_config.args, ["${__dirname}/server/index.js"]);
  assert.deepEqual(manifest.tools.map((t) => t.name).sort(), ["absorb", "look", "read_note", "search_notes"]);
  assert.equal(manifest.compatibility.runtimes.node, ">=22.0.0");
  assert.deepEqual([...manifest.compatibility.platforms].sort(), ["darwin", "linux", "win32"]);
});

test("absorb-addon-v1 AC-2: no name holds claude, anthropic, official, plugin, mcp or test in any letter case", () => {
  const plugin = read("../../.claude-plugin/plugin.json");
  const market = read("../../.claude-plugin/marketplace.json");
  const names = {
    "manifest name": manifest.name,
    "manifest display_name": manifest.display_name,
    "package name": read("../package.json").name,
    "server name": NAME,
    "plugin name": plugin.name,
    "marketplace name": market.name,
    "marketplace entry name": market.plugins[0].name,
  };
  for (const [what, value] of Object.entries(names)) {
    assert.equal(typeof value, "string", what);
    assert.doesNotMatch(value, /claude|anthropic|official|plugin|mcp|test/i, what);
  }
});
