import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { checkBody } from "../server/note.js";

const prompt = (name) => readFileSync(new URL(`../prompts/${name}.md`, import.meta.url), "utf8");

test("the sections that absorb.md asks for are the sections that the check of a note's body takes", () => {
  const asked = [...prompt("absorb").matchAll(/^- `(## [^`]+)`/gm)].map((m) => m[1]);
  const body = asked.join("\n\nnone\n\n");
  assert.equal(checkBody(body, "s"), body);
});

test("model-order.md holds {{names}} once and shows the two lists; no other prompt holds a placeholder", () => {
  const order = prompt("model-order");
  assert.deepEqual(order.match(/\{\{[^}]*\}\}/g), ["{{names}}"]);
  assert.match(order, /\{"best": \[.*\], "plenty": \[.*\]\}/);
  for (const name of ["absorb", "look", "model-check"]) assert.doesNotMatch(prompt(name), /\{\{/, name);
});
