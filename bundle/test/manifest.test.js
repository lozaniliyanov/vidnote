import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { NAME } from "../server/config.js";

const read = (rel) => JSON.parse(readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8"));
const manifest = read("../manifest.json");

test("the manifest declares exactly the four settings with type, sensitive, required, default and range", () => {
  assert.deepEqual(Object.keys(manifest.user_config).sort(), [
    "gemini_api_key",
    "minutes_per_model",
    "notes_folder",
    "plenty_first",
  ]);
  const {
    gemini_api_key: key,
    notes_folder: folder,
    plenty_first: plenty,
    minutes_per_model: minutes,
  } = manifest.user_config;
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
  assert.deepEqual([minutes.type, minutes.default, minutes.min, minutes.max], ["number", 5, 1, 10]);
  assert.notEqual(minutes.required, true);
  for (const [name, s] of Object.entries(manifest.user_config)) {
    assert.equal(typeof s.title, "string", `${name}.title`);
    assert.equal(typeof s.description, "string", `${name}.description`);
  }
});

test("no name holds claude, anthropic, official, plugin, mcp or test in any letter case", () => {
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
