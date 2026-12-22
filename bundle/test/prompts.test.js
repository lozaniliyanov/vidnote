import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const prompt = (name) => readFileSync(fileURLToPath(new URL(`../prompts/${name}.md`, import.meta.url)), "utf8");

test("absorb.md asks for the body of the note only, in five sections, and holds no caption or placeholder", () => {
  const p = prompt("absorb");
  assert.ok(p.includes("You write the BODY of a note about the attached video. Code writes the header of the note, so you write no header."));
  assert.doesNotMatch(p, /Caption/);
  assert.doesNotMatch(p, /caption of the post/);
  assert.doesNotMatch(p, /\{\{/);
  for (const h of ["Summary", "Points", "Names", "Unclear", "Exact text"]) assert.ok(p.includes(`\`## ${h}\``), h);
});

// The prompt may wrap its lines anywhere, so a line break counts as a space.
const flat = (text) => text.replace(/\s+/g, " ");

test("absorb.md asks for a Seen line and a Heard line under each point, and for every text on screen", () => {
  const p = flat(prompt("absorb"));
  assert.ok(
    p.includes(
      "- `## Points`: in time order. For a video, give a timestamp for each point. Cover what is shown, any on-screen text or code, and what is said. Separate what is seen from what is heard: under each point, a line `Seen:` (the pictures: slides, diagrams, animations, code, demos, and what they show) and a line `Heard:` (what is said).",
    ),
    "the Points line",
  );
  assert.ok(
    p.includes(
      "- `## Exact text`: the last section. Every piece of text shown on screen, copied character for character, each in its original language: slide text, commands, code, headers, request and response blocks, links and numbers. Put commands and code in fenced code blocks.",
    ),
    "the Exact text line",
  );
  assert.doesNotMatch(p, /Merge what is shown and what is said/);
  assert.doesNotMatch(p, /Only commands, code, links, numbers and slide text/);
});

test("model-order.md holds {{names}} exactly once", () => {
  const p = prompt("model-order");
  assert.equal(p.split("{{names}}").length - 1, 1);
  assert.match(p, /"best"/);
  assert.match(p, /"plenty"/);
});

test("look.md and model-check.md start with their headings and hold no placeholder", () => {
  assert.match(prompt("look"), /^# Describe a screen recording/);
  assert.match(prompt("model-check"), /^# Read the word in the video/);
  assert.doesNotMatch(prompt("look"), /\{\{/);
  assert.doesNotMatch(prompt("model-check"), /\{\{/);
});
