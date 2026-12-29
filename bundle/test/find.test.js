import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { searchNotes, readNote } from "../server/find.js";
import { Refusal } from "../server/failure.js";
import { CAN_SYMLINK, withFs } from "./platform.js";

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

const hits = async (...args) => (await searchNotes(...args)).notes;

const refusal = (promise, fault) =>
  assert.rejects(promise, (e) => {
    assert.ok(e instanceof Refusal, `a Refusal, got ${e}`);
    assert.match(e.fault, fault);
    return true;
  });

test("a match in any letter case, with the file name, title, project, line and its number", async () => {
  const folder = plant({
    "2026-12-20-a.md": note("Cooking", "recipes", "## Summary\n\nHow to boil an EGG\nand an egg again"),
  });
  for (const query of ["egg", "EGG", "Egg", "boil an egg"]) {
    assert.deepEqual(
      await hits(folder, query, 10),
      [{ file_name: "2026-12-20-a.md", title: "Cooking", project: "recipes", line: 11, text: "How to boil an EGG" }],
      query,
    );
  }
});

test("the header is searched too, and the first matching line counts", async () => {
  const folder = plant({ "n.md": note("Needle title", "p", "needle below\nneedle again") });
  const [hit] = await hits(folder, "needle", 10);
  assert.equal(hit.line, 2);
  assert.equal(hit.text, 'title: "Needle title"');
});

test("the query is text, not a pattern", async () => {
  const folder = plant({ "n.md": "a.b\naxb\n[x\n(y\n" });
  assert.deepEqual(
    (await hits(folder, "a.b", 10)).map((n) => n.line),
    [1],
  );
  assert.deepEqual(
    (await hits(folder, "[x", 10)).map((n) => n.line),
    [3],
  );
  assert.deepEqual(
    (await hits(folder, "(y", 10)).map((n) => n.line),
    [4],
  );
});

test("the order is descending by name and the limit stops the list", async () => {
  const folder = plant({
    "2026-12-18-c.md": "word",
    "2026-12-20-a.md": "word",
    "2026-12-19-b.md": "word",
    "2026-12-21-no.md": "nothing here",
  });
  assert.deepEqual(
    (await hits(folder, "word", 10)).map((n) => n.file_name),
    ["2026-12-20-a.md", "2026-12-19-b.md", "2026-12-18-c.md"],
  );
  assert.deepEqual(
    (await hits(folder, "word", 2)).map((n) => n.file_name),
    ["2026-12-20-a.md", "2026-12-19-b.md"],
  );
  assert.deepEqual(
    (await hits(folder, "word", 1)).map((n) => n.file_name),
    ["2026-12-20-a.md"],
  );
});

test("a file that does not end .md, a sub-folder and a symbolic link are not read", async () => {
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
  assert.deepEqual(
    (await hits(folder, "word", 10)).map((n) => n.file_name),
    ["real.md"],
  );
  // None of them is a note that could not be read.
  assert.equal((await searchNotes(folder, "word", 10)).not_read, undefined);
  const nested = plant({ inner: "dir" });
  writeFileSync(join(nested, "inner", "deep.md"), "word");
  assert.deepEqual(await hits(nested, "word", 10), []);
});

test("a note with no header, or a header without a project, has no title or project", async () => {
  const folder = plant({ "a.md": "plain word", "b.md": note("Only title", undefined, "word") });
  const [b, a] = await hits(folder, "word", 10);
  assert.deepEqual(a, { file_name: "a.md", line: 1, text: "plain word" });
  assert.equal(Object.hasOwn(a, "title") || Object.hasOwn(a, "project"), false);
  assert.equal(b.title, "Only title");
  assert.equal(Object.hasOwn(b, "project"), false);
});

test("a query with a line break or a NUL character is refused", async () => {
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
  ];
  for (const [name, query] of rows) await refusal(searchNotes(folder, query, 10), /query/);
});

test("a missing notes folder gives an empty list, a folder that is a file is refused", async () => {
  assert.deepEqual(await hits(join(root, "nothing-here"), "x", 10), []);
  // With the folder above it missing too, a drive or a share is not connected: an empty list would hide the notes.
  await refusal(searchNotes(join(root, "no-drive", "notes"), "x", 10), /no-drive does not exist/);
  const folder = plant({ "a-file": "x" });
  await refusal(searchNotes(join(folder, "a-file"), "x", 10), /notes folder/);
});

test("a good name gives its text", async () => {
  const text = '---\ntitle: "t"\n---\n\nbody \u00e9\n';
  const folder = plant({ "2026-12-20-a.md": text, "b.md": "other" });
  assert.deepEqual(await readNote(folder, "2026-12-20-a.md"), { file_name: "2026-12-20-a.md", text });
  assert.deepEqual(await readNote(folder, "b.md"), { file_name: "b.md", text: "other" });
});

test("each refused name is refused and the fault is named", async () => {
  const outside = join(plant({ "t.md": "secret" }), "t.md");
  const folder = plant({
    "good.md": "x",
    ...(CAN_SYMLINK ? { "link.md": { link: outside } } : {}),
    "folder.md": "dir",
    "a.txt": "x",
    noending: "x",
  });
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

test("the refusal of a name that is not a note names the name", async () => {
  await assert.rejects(
    readNote(plant({}), "../secret.txt"),
    (e) => e instanceof Refusal && e.fault.startsWith('the file_name "../secret.txt" is refused: '),
  );
});

test("a note that cannot be read does not stop the search and is named with its error code", async () => {
  const folder = plant({ "2026-12-20-a.md": "word", "2026-12-19-locked.md": "word", "2026-12-18-b.md": "word" });
  await withFs(
    "readFile",
    (real) =>
      async (path, ...rest) => {
        if (String(path).endsWith("locked.md")) throw Object.assign(new Error("locked"), { code: "EACCES" });
        return real(path, ...rest);
      },
    async () => {
      const { notes, not_read } = await searchNotes(folder, "word", 10);
      assert.deepEqual(
        notes.map((n) => n.file_name),
        ["2026-12-20-a.md", "2026-12-18-b.md"],
      );
      assert.deepEqual(not_read, ["2026-12-19-locked.md (EACCES)"]);
    },
  );
});
