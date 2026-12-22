import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync, mkdirSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { searchNotes, readNote } from "../server/find.js";
import { Refusal, failureText } from "../server/failure.js";
import { CAN_SYMLINK, NO_POSIX_MODES } from "./platform.js";

const root = mkdtempSync(join(tmpdir(), "vidnote-find-"));
let counter = 0;
test.after(() => rmSync(root, { recursive: true, force: true }));

function plant(files) {
  const folder = join(root, `f${counter++}`);
  mkdirSync(folder);
  for (const [name, content] of Object.entries(files)) {
    if (content === "dir") mkdirSync(join(folder, name));
    else if (typeof content === "object") symlinkSync(content.link, join(folder, name));
    else writeFileSync(join(folder, name), content);
  }
  return folder;
}

const note = (title, project, body) =>
  `---\ntitle: ${JSON.stringify(title)}\nlink: "https://www.youtube.com/watch?v=abcDEF_-123"\nabsorbed: "2026-12-20"\nmodel: "m"\n${project === undefined ? "" : `project: ${JSON.stringify(project)}\n`}---\n\n${body}\n`;

const refusal = (promise, fault) =>
  assert.rejects(promise, (e) => {
    assert.ok(e instanceof Refusal, `a Refusal, got ${e}`);
    assert.match(e.fault, fault);
    return true;
  });

test("absorb-addon-v1 AC-31: a match in any letter case, with the name, title, project, line and its number", async () => {
  const folder = plant({ "2026-12-20-a.md": note("Cooking", "steward", "## Summary\n\nHow to boil an EGG\nand an egg again") });
  for (const query of ["egg", "EGG", "Egg", "boil an egg"]) {
    assert.deepEqual(await searchNotes(folder, query, 10), [
      { name: "2026-12-20-a.md", title: "Cooking", project: "steward", line: 11, text: "How to boil an EGG" },
    ], query);
  }
});

test("absorb-addon-v1 AC-31: the header is searched too, and the first matching line counts", async () => {
  const folder = plant({ "n.md": note("Needle title", "p", "needle below\nneedle again") });
  const [hit] = await searchNotes(folder, "needle", 10);
  assert.equal(hit.line, 2);
  assert.equal(hit.text, 'title: "Needle title"');
});

test("absorb-addon-v1 AC-31: the query is fixed text, not a pattern", async () => {
  const folder = plant({ "n.md": "a.b\naxb\n[x\n(y\n" });
  assert.deepEqual((await searchNotes(folder, "a.b", 10)).map((n) => n.line), [1]);
  assert.deepEqual((await searchNotes(folder, "[x", 10)).map((n) => n.line), [3]);
  assert.deepEqual((await searchNotes(folder, "(y", 10)).map((n) => n.line), [4]);
});

test("absorb-addon-v1 AC-31: the order is descending by name and the limit stops the list", async () => {
  const folder = plant({
    "2026-12-18-c.md": "word",
    "2026-12-20-a.md": "word",
    "2026-12-19-b.md": "word",
    "2026-12-21-no.md": "nothing here",
  });
  assert.deepEqual((await searchNotes(folder, "word", 10)).map((n) => n.name), ["2026-12-20-a.md", "2026-12-19-b.md", "2026-12-18-c.md"]);
  assert.deepEqual((await searchNotes(folder, "word", 2)).map((n) => n.name), ["2026-12-20-a.md", "2026-12-19-b.md"]);
  assert.deepEqual((await searchNotes(folder, "word", 1)).map((n) => n.name), ["2026-12-20-a.md"]);
});

test("absorb-addon-v1 AC-31: a file that does not end .md, a sub-folder and a symbolic link are not read", async () => {
  const outside = join(root, "outside-target.md");
  writeFileSync(outside, "word in a target");
  const folder = plant({
    "a.txt": "word",
    "b.md.tmp": "word",
    ".c.tmp": "word",
    "d.MD": "word",
    "sub.md": "dir",
    ...(CAN_SYMLINK ? { "link.md": { link: outside } } : {}),
    "real.md": "word",
  });
  assert.deepEqual((await searchNotes(folder, "word", 10)).map((n) => n.name), ["real.md"]);
  const nested = plant({ "inner": "dir" });
  writeFileSync(join(nested, "inner", "deep.md"), "word");
  assert.deepEqual(await searchNotes(nested, "word", 10), []);
});

test("absorb-addon-v1 AC-31: a note with no header, or a header without a project, has no title or project", async () => {
  const folder = plant({ "a.md": "plain word", "b.md": note("Only title", undefined, "word") });
  const [b, a] = await searchNotes(folder, "word", 10);
  assert.deepEqual(a, { name: "a.md", line: 1, text: "plain word" });
  assert.equal(Object.hasOwn(a, "title") || Object.hasOwn(a, "project"), false);
  assert.equal(b.title, "Only title");
  assert.equal(Object.hasOwn(b, "project"), false);
});

test("absorb-addon-v1 AC-31: a query with a line break, a NUL character or nothing is refused", async () => {
  const folder = plant({ "a.md": "x" });
  const rows = [
    ["a line feed", "a\nb"],
    ["a carriage return", "a\rb"],
    ["a NUL character", "a\u0000b"],
    ["only a line feed", "\n"],
    ["a line separator", "a\u2028b"],
    ["a paragraph separator", "a\u2029b"],
    ["a vertical tab", "a\u000Bb"],
    ["a form feed", "a\u000Cb"],
    ["a next line", "a\u0085b"],
    ["blank", "   "],
    ["empty", ""],
  ];
  for (const [name, query] of rows) await refusal(searchNotes(folder, query, 10), /query/);
});

test("absorb-addon-v1 AC-31: a limit outside 1 to 50 or not whole is refused; the edges pass", async () => {
  const folder = plant({ "a.md": "x" });
  for (const limit of [0, 51, 1.5, -1, "5", undefined]) await refusal(searchNotes(folder, "x", limit), /limit/);
  assert.equal((await searchNotes(folder, "x", 1)).length, 1);
  assert.equal((await searchNotes(folder, "x", 50)).length, 1);
});

test("absorb-addon-v1 AC-31: a missing notes folder gives an empty list, a folder that is a file is refused", async () => {
  assert.deepEqual(await searchNotes(join(root, "nothing-here"), "x", 10), []);
  const folder = plant({ "a-file": "x" });
  await refusal(searchNotes(join(folder, "a-file"), "x", 10), /notes folder/);
});

test("absorb-addon-v1 AC-32: a good name gives its text", async () => {
  const text = "---\ntitle: \"t\"\n---\n\nbody \u00e9\n";
  const folder = plant({ "2026-12-20-a.md": text, "b.md": "other" });
  assert.deepEqual(await readNote(folder, "2026-12-20-a.md"), { name: "2026-12-20-a.md", text });
  assert.deepEqual(await readNote(folder, "b.md"), { name: "b.md", text: "other" });
});

test("absorb-addon-v1 AC-32: each refused name is refused and the fault is named", async () => {
  const outside = join(plant({ "t.md": "secret" }), "t.md");
  const folder = plant({ "good.md": "x", ...(CAN_SYMLINK ? { "link.md": { link: outside } } : {}), "folder.md": "dir", "a.txt": "x", "noending": "x" });
  const rows = [
    ["no .md ending", "a.txt", /\.md/],
    ["no ending at all", "noending", /\.md/],
    ["the ending in capitals", "good.MD", /\.md/],
    ["a slash", "sub/good.md", /: it holds a \/$/],
    ["a leading slash", "/etc/x.md", /: it holds a \/$/],
    ["a backslash", "sub\\good.md", /: it holds a \\$/],
    ["two dots", "..md", /: it holds \.\.$/],
    ["a parent folder", "../good.md", /: it holds a \/$/],
    ["two dots inside", "a..b.md", /: it holds \.\.$/],
    ...(CAN_SYMLINK ? [["a symbolic link", "link.md", /symbolic link/]] : []),
    ["a missing file", "missing.md", /no such note/],
    ["a folder", "folder.md", /folder/],
    ["a NUL character", "good\u0000.md", /NUL/],
  ];
  for (const [name, given, fault] of rows) {
    await assert.rejects(readNote(folder, given), (e) => {
      assert.ok(e instanceof Refusal, `${name}: a Refusal, got ${e}`);
      assert.match(e.fault, fault, name);
      return true;
    });
  }
  assert.equal((await readNote(folder, "good.md")).text, "x");
});

test("absorb-addon-v1 AC-32: the refusal of a name that is not a note names the name", async () => {
  await assert.rejects(readNote(plant({}), "../secret.txt"), (e) => e instanceof Refusal && e.fault.includes("../secret.txt"));
});

test("absorb-addon-v1 AC-31: a note that cannot be read is refused by name and code, not raised as a raw error", { skip: NO_POSIX_MODES }, async () => {
  assert.notEqual(process.getuid(), 0, "this test cannot hold as root: chmod does not stop root from reading; run the suite as a normal user");
  const folder = plant({ "2026-12-20-a.md": "word", "2026-12-19-locked.md": "word" });
  chmodSync(join(folder, "2026-12-19-locked.md"), 0o000);
  await assert.rejects(searchNotes(folder, "word", 10), (e) => {
    assert.ok(e instanceof Refusal, `a Refusal, got ${e}`);
    const text = failureText("search_notes", e);
    assert.match(text, /^search_notes refused: /);
    assert.ok(text.includes("2026-12-19-locked.md"), text);
    assert.match(text, /EACCES/);
    assert.ok(!text.includes(folder), `no path of the folder: ${text}`);
    return true;
  });
});
