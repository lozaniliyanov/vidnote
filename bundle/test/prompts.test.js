import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const prompt = (name) => readFileSync(fileURLToPath(new URL(`../prompts/${name}.md`, import.meta.url)), "utf8");

test("absorb-addon-v1 AC-10: absorb.md has the new first sentence and the header sentence, and no caption line or placeholder", () => {
  const p = prompt("absorb");
  assert.ok(p.includes("You write the BODY of a note about the attached video. Code writes the header of the note, so you write no header."));
  assert.doesNotMatch(p, /Caption/);
  assert.doesNotMatch(p, /caption of the post/);
  assert.doesNotMatch(p, /\{\{/);
  for (const h of ["Summary", "Points", "Names", "Unclear", "Exact text"]) assert.ok(p.includes(`\`## ${h}\``), h);
});

test("absorb-addon-v1 AC-18: model-order.md holds {{names}} exactly once", () => {
  const p = prompt("model-order");
  assert.equal(p.split("{{names}}").length - 1, 1);
  assert.match(p, /"best"/);
  assert.match(p, /"plenty"/);
});

test("absorb-addon-v1 AC-12: look.md and model-check.md are the engine's prompts and hold no placeholder", () => {
  assert.match(prompt("look"), /^# Describe a screen recording/);
  assert.match(prompt("model-check"), /^# Read the word in the video/);
  assert.doesNotMatch(prompt("look"), /\{\{/);
  assert.doesNotMatch(prompt("model-check"), /\{\{/);
});
