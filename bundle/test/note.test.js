import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  mkdirSync,
  symlinkSync,
  chmodSync,
  readdirSync,
  readFileSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import {
  noteName,
  header,
  noteText,
  checkBody,
  findNoteOfLink,
  readHeader,
  replaceNote,
  writeNote,
} from "../server/note.js";
import { Failure } from "../server/failure.js";
import { localDate } from "../server/util.js";
import { CAN_SYMLINK, NO_POSIX_MODES, blockReplace, withFs } from "./platform.js";

const ID = "abcDEF_-123";
const root = mkdtempSync(join(tmpdir(), "vidnote-note-"));
let counter = 0;
const fresh = () => {
  const folder = join(root, `f${counter++}`);
  mkdirSync(folder);
  return folder;
};
test.after(() => {
  for (const name of readdirSync(root)) chmodSync(join(root, name), 0o755);
  rmSync(root, { recursive: true, force: true });
});

const link = { kind: "link", id: ID, link: `https://www.youtube.com/watch?v=${ID}` };
const fileSource = (path) => ({ kind: "file", path, mime: "video/mp4" });

test("the date is the local date of the given time", () => {
  const was = process.env.TZ;
  try {
    process.env.TZ = "Pacific/Auckland";
    assert.equal(localDate(new Date(Date.UTC(2026, 11, 20, 23, 0))), "2026-12-21");
    process.env.TZ = "America/Los_Angeles";
    assert.equal(localDate(new Date(Date.UTC(2026, 11, 20, 3, 0))), "2026-12-19");
  } finally {
    if (was === undefined) delete process.env.TZ;
    else process.env.TZ = was;
  }
  assert.equal(localDate(new Date(2026, 0, 5, 0, 0, 0)), "2026-01-05");
  assert.equal(localDate(new Date(2026, 11, 31, 23, 59, 59)), "2026-12-31");
});

test("the name of a note is the date, then the video id or the cleaned file name", () => {
  const now = new Date(2026, 11, 20, 12, 0, 0);
  const rows = [
    ["a link", link, "2026-12-20-abcDEF_-123.md"],
    ["a file", fileSource("/v/clip.mp4"), "2026-12-20-clip.md"],
    ["a space", fileSource("/v/my clip.mp4"), "2026-12-20-my-clip.md"],
    ["a dot", fileSource("/v/a.b.mp4"), "2026-12-20-a-b.md"],
    ["a letter outside ASCII", fileSource("/v/caf\u00E9.mov"), "2026-12-20-caf\u00E9.md"],
    ["the same letter in two parts, as macOS can give it", fileSource("/v/cafe\u0301.mov"), "2026-12-20-caf\u00E9.md"],
    ["Cyrillic", fileSource("/v/урок 1.mp4"), "2026-12-20-урок-1.md"],
    ["another Cyrillic name of the same length", fileSource("/v/клип 2.mp4"), "2026-12-20-клип-2.md"],
    ["a vowel sign, which is a mark and no letter", fileSource("/v/हिन्दी.mp4"), "2026-12-20-हिन्दी.md"],
    ["a sign outside the first plane is one character", fileSource("/v/a\u{1D11E}b.webm"), "2026-12-20-a-b.md"],
    ["the characters that stay", fileSource("/v/Ab_-09.MOV"), "2026-12-20-Ab_-09.md"],
    ["a folder with a dot is not in the stem", fileSource("/v.x/clip.mp4"), "2026-12-20-clip.md"],
  ];
  for (const [name, source, want] of rows) assert.equal(noteName(source, now), want, name);
});

const full = {
  title: "A title",
  link: link.link,
  author: "An Author",
  published: "2026-12-01",
  absorbed: "2026-12-20",
  lengthSeconds: 563,
  model: "gemini-3.8-flash",
  project: "my-project",
};

test("the header of a link with every value, in the order of the keys", () => {
  assert.equal(
    header(full),
    [
      "---",
      'title: "A title"',
      `link: "${link.link}"`,
      'author: "An Author"',
      'published: "2026-12-01"',
      'absorbed: "2026-12-20"',
      'length: "563 s"',
      'model: "gemini-3.8-flash"',
      'project: "my-project"',
      "---",
      "",
    ].join("\n"),
  );
});

test("a value with a quote, a colon and a line break stays one JSON string", () => {
  const nasty = { ...full, title: 'He said "hi": ok\nnext\r\n---\\ end', author: "a: b" };
  const text = header(nasty);
  assert.equal(text.split("\n").length, 11);
  assert.ok(text.includes('title: "He said \\"hi\\": ok\\nnext\\r\\n---\\\\ end"'));
  assert.deepEqual(readHeader(text + "\nbody\n"), {
    title: nasty.title,
    link: full.link,
    author: "a: b",
    published: "2026-12-01",
    absorbed: "2026-12-20",
    length: "563 s",
    model: "gemini-3.8-flash",
    project: "my-project",
  });
});

test("each unknown value leaves its key out", () => {
  const rows = [
    ["author", { author: undefined }, "author"],
    ["published", { published: null }, "published"],
    ["length", { lengthSeconds: undefined }, "length"],
    ["project", { project: undefined }, "project"],
  ];
  for (const [name, change, key] of rows) {
    const text = header({ ...full, ...change });
    assert.ok(!new RegExp(`^${key}:`, "m").test(text), name);
    assert.equal(text.split("\n").length, 10, name);
  }
  const bare = header({ title: "t", link: link.link, absorbed: "2026-12-20", model: "m" });
  assert.equal(bare, `---\ntitle: "t"\nlink: "${link.link}"\nabsorbed: "2026-12-20"\nmodel: "m"\n---\n`);
});

test("a file's header has file and no link", () => {
  const text = header({ title: "clip", file: "clip.mp4", absorbed: "2026-12-20", model: "m" });
  assert.equal(text, '---\ntitle: "clip"\nfile: "clip.mp4"\nabsorbed: "2026-12-20"\nmodel: "m"\n---\n');
});

test("readHeader reads the keys of a written header and nothing else", () => {
  assert.deepEqual(readHeader(header({ title: "t", file: "f.mp4", absorbed: "2026-12-20", model: "m" }) + "\nbody"), {
    title: "t",
    file: "f.mp4",
    absorbed: "2026-12-20",
    model: "m",
  });
  const rows = [
    ["no header", "## Summary\n\ntext\n"],
    ["a horizontal rule and prose", "---\nsome prose\n---\n"],
    ["a header never closed", '---\ntitle: "t"\n'],
    ["a value that is not a JSON string", "---\ntitle: t\n---\n"],
    ["a number", "---\ntitle: 5\n---\n"],
    ["an unknown key", '---\ntitle: "t"\nextra: "x"\n---\n'],
    ["keys out of order", '---\nmodel: "m"\ntitle: "t"\n---\n'],
    ["a key twice", '---\ntitle: "t"\ntitle: "u"\n---\n'],
    ["an empty text", ""],
    ["no keys", "---\n---\n"],
  ];
  for (const [name, text] of rows) assert.equal(readHeader(text), null, name);
  assert.deepEqual(readHeader('---\r\ntitle: "t"\r\n---\r\nbody'), { title: "t" });
});

const SECTIONS = ["Summary", "Points", "Names", "Unclear", "Exact text"];
const section = (name) => `## ${name}\n\ntext of ${name}\n`;
const goodBody = SECTIONS.map(section).join("\n");
const without = (name) =>
  SECTIONS.filter((s) => s !== name)
    .map(section)
    .join("\n");
const bodyOf = (...names) => names.map(section).join("\n");

function checkFails(body, fault) {
  assert.throws(
    () => checkBody(body, "src"),
    (e) => {
      assert.ok(e instanceof Failure);
      assert.equal(e.step, "check");
      assert.equal(e.source, "src");
      assert.match(e.detail, fault);
      return true;
    },
  );
}

test("a good body passes and comes back normalised", () => {
  assert.equal(checkBody(goodBody, "src"), goodBody.replace(/\n$/, ""));
  assert.equal(checkBody(goodBody.replace(/\n$/, ""), "src"), goodBody.replace(/\n$/, ""));
  assert.equal(checkBody(goodBody + "\n", "src"), goodBody.replace(/\n$/, "") + "\n");
  assert.equal(checkBody(goodBody.replaceAll("\n", "\r\n"), "src"), goodBody.replace(/\n$/, ""));
  assert.equal(
    checkBody("## Summary  \n## Points\n## Names\n## Unclear\n## Exact text", "src"),
    "## Summary  \n## Points\n## Names\n## Unclear\n## Exact text",
  );
  assert.equal(
    checkBody("\n## Summary\n## Points\n## Names\n## Unclear\n## Exact text", "src").startsWith("\n## Summary"),
    true,
  );
  assert.doesNotThrow(() => checkBody(goodBody.replace("## Names", "   ## Names"), "src"));
});

test("each fault fails at step check and is named", () => {
  const rows = [];
  for (const name of SECTIONS) rows.push([`missing ${name}`, without(name), new RegExp(`missing heading ${name}`)]);
  rows.push([
    "Names twice",
    bodyOf("Summary", "Points", "Names", "Names", "Unclear", "Exact text"),
    /heading Names twice/,
  ]);
  rows.push(["Summary twice", "## Summary\n\n" + goodBody, /heading Summary twice/]);
  rows.push([
    "two headings out of order",
    bodyOf("Summary", "Names", "Points", "Unclear", "Exact text"),
    /Names before Points/,
  ]);
  rows.push([
    "the last two swapped",
    bodyOf("Summary", "Points", "Names", "Exact text", "Unclear"),
    /missing heading Unclear/,
  ]);
  rows.push(["a title line", "# A title\n\n" + goodBody, /title heading at line 1/]);
  rows.push(["a title line late", goodBody.replace("## Unclear", "# Late\n## Unclear"), /title heading at line \d+/]);
  rows.push(["another heading", goodBody.replace("## Unclear", "## Extra\n## Unclear"), /unknown heading Extra at/]);
  rows.push(["a heading with another case", goodBody.replace("## Points", "## points"), /unknown heading points/]);
  rows.push(["a fence that never closes", "```\n" + goodBody, /missing heading Summary/]);
  rows.push([
    "a fence closed by another character",
    "## Summary\n```\n~~~\n## Points\n## Names\n## Unclear\n## Exact text\n",
    /missing heading Points/,
  ]);
  rows.push([
    "a short fence does not close a long one",
    "## Summary\n````\n```\n## Points\n## Names\n## Unclear\n## Exact text\n",
    /missing heading Points/,
  ]);
  // CommonMark: one to three spaces before the hashes still make a heading, four make a code block.
  rows.push(["an extra heading after 3 spaces", "   ## Extra\n" + goodBody, /unknown heading Extra/]);
  rows.push([
    "a heading after 4 spaces is code",
    goodBody.replace("## Names", "    ## Names"),
    /missing heading Names/,
  ]);
  rows.push(["the first of two faults by line", "## Extra\n# T\n" + goodBody, /unknown heading Extra at line 1/]);
  for (const [, body, fault] of rows) checkFails(body, fault);
});

test("a heading inside a backtick fence or a tilde fence counts as nothing", () => {
  const inSummary = (text) => goodBody.replace("text of Summary", text);
  const rows = [
    ["a fenced extra heading and a title", inSummary("```\n## Extra\n# Title\n```")],
    ["a tilde fence", inSummary("~~~\n## Extra\n~~~")],
    ["a fence with a language", inSummary("```js\n## Extra\n```")],
    ["a longer closing fence", inSummary("```\n## Extra\n`````")],
    [
      "a fenced real heading is not counted but another is",
      "## Summary\n```\n## Points\n```\n## Points\n## Names\n## Unclear\n## Exact text\n",
    ],
    ["a fence inside prose before the first heading", "```\n## Extra\n```\n" + goodBody],
    ["a different fence inside a fence", inSummary("```\n~~~\n## Extra\n```")],
  ];
  for (const [name, body] of rows) assert.doesNotThrow(() => checkBody(body, "src"), name);
  checkFails(goodBody.replace("## Names", "```\n## Names\n```"), /missing heading Names/);
  checkFails(goodBody.replace("## Names", "~~~\n## Names\n~~~"), /missing heading Names/);
});

test("a whole answer inside one code fence is the note without that fence", () => {
  const inner = goodBody.replace("text of Summary", "```bash\n## not a heading\n```").replace(/\n$/, "");
  const rows = [
    ["backticks", `\`\`\`\n${inner}\n\`\`\``],
    ["a language", `\`\`\`markdown\n${inner}\n\`\`\`\n`],
    ["tildes", `~~~\n${inner}\n~~~`],
    ["a longer fence and blank lines around it", `\n\n\`\`\`\`md\n${inner}\n\`\`\`\`\n\n`],
    ["a sentence before it", `Here is the note:\n\n\`\`\`markdown\n${inner}\n\`\`\``],
    ["a sentence on each side", `Here is the note:\n\`\`\`\n${inner}\n\`\`\`\n\nThat is all.\n`],
    ["CRLF", `\`\`\`markdown\n${inner}\n\`\`\``.replaceAll("\n", "\r\n")],
  ];
  for (const [what, body] of rows) assert.equal(checkBody(body, "src"), inner, what);
  // A note that starts and ends with a fence of its own keeps both.
  const own = `\`\`\`\nx\n\`\`\`\n${inner}\n\`\`\`\ny\n\`\`\``;
  assert.equal(checkBody(own, "src"), own);
  // The fault inside a fence is the one that is named.
  checkFails(`\`\`\`\n${without("Names")}\n\`\`\``, /missing heading Names/);
});

// A README on the screen comes as a fence with fences inside, and the first inner fence closes the outer one. The note of
// a real video (2026-12-20) had this form.
test("no line of the exact text is a fault, also a heading of a Markdown file that the video shows", () => {
  const readme = "```markdown\n# Live Translate\n\n```bash\npnpm install\n```\n\n## Run\n\n## Summary\n# Title\n```\n";
  assert.doesNotThrow(() => checkBody(`${goodBody}\n${readme}`, "src"));
});

test("text before Summary, a bare --- line and a hash without a space are not faults", () => {
  assert.doesNotThrow(() => checkBody("Some words first.\n\n" + goodBody, "src"));
  assert.doesNotThrow(() => checkBody("---\n" + goodBody + "\n---\n", "src"));
  assert.doesNotThrow(() => checkBody(goodBody + "\n#tag\n### Sub\n##Names\n", "src"));
});

test("the file is the header, one empty line, the body and one newline", () => {
  const head = header({ title: "t", link: link.link, absorbed: "2026-12-20", model: "m" });
  assert.equal(noteText(head, "body"), head + "\nbody\n");
});

function plant(files) {
  const folder = fresh();
  for (const [name, content] of Object.entries(files)) {
    if (content === "dir") mkdirSync(join(folder, name));
    else if (typeof content === "object") symlinkSync(content.link, join(folder, name));
    else writeFileSync(join(folder, name), content);
  }
  return folder;
}

test("a note of the link is found under any date", async () => {
  const rows = [
    ["today", { [`2026-12-20-${ID}.md`]: "x" }],
    ["long ago", { [`2020-01-01-${ID}.md`]: "x" }],
    ["among others", { [`2026-12-20-${ID}.md`]: "x", "2026-12-20-other-clip.md": "x", "notes.txt": "x" }],
  ];
  for (const [name, files] of rows)
    assert.equal(
      await findNoteOfLink(plant(files), ID),
      Object.keys(files).find((n) => n.includes(ID)),
      name,
    );
  assert.equal(
    await findNoteOfLink(plant({ [`2020-01-01-${ID}.md`]: "x", [`2026-12-20-${ID}.md`]: "x" }), ID),
    `2026-12-20-${ID}.md`,
  );
});

test("a name that is not the note of the link is not found", async () => {
  const rows = [
    ["a longer name", `2026-12-20-${ID}x.md`],
    ["a name with a prefix", `x2026-12-20-${ID}.md`],
    ["another id", "2026-12-20-abcDEF_-124.md"],
    ["the id inside a longer stem", `2026-12-20-a${ID}.md`],
    ["another ending", `2026-12-20-${ID}.txt`],
    ["the ending in capitals", `2026-12-20-${ID}.MD`],
    ["a temporary file", `.abc.tmp`],
    ["a date that is not a date", `20261-12-20-${ID}.md`],
    ["no date", `${ID}.md`],
    ["a short date", `26-12-20-${ID}.md`],
    ["a file with another id of different case", `2026-12-20-${ID.toUpperCase()}.md`],
  ];
  for (const [name, file] of rows) assert.equal(await findNoteOfLink(plant({ [file]: "x" }), ID), null, name);
  assert.equal(await findNoteOfLink(plant({ [`2026-12-20-${ID}.md`]: "dir" }), ID), null, "a folder of that name");
  const target = join(fresh(), "t.md");
  writeFileSync(target, "x");
  if (CAN_SYMLINK)
    assert.equal(
      await findNoteOfLink(plant({ [`2026-12-20-${ID}.md`]: { link: target } }), ID),
      null,
      "a symbolic link",
    );
  assert.equal(await findNoteOfLink(join(root, "nothing-here"), ID), null, "a missing folder");
  assert.equal(await findNoteOfLink(plant({ "a.md": "x" }), ID), null, "an unrelated folder");
});

const tmpFiles = (folder) => readdirSync(folder).filter((n) => n.endsWith(".tmp"));

test("a missing folder is made at the write", async () => {
  const folder = join(fresh(), "a", "b");
  const result = await writeNote(folder, "n.md", "text");
  assert.equal(result.status, "written");
  assert.equal(readFileSync(join(folder, "n.md"), "utf8"), "text");
});

test("a path that is a file fails at step write and names the path", async () => {
  const folder = fresh();
  const asFile = join(folder, "a-file");
  writeFileSync(asFile, "x");
  for (const path of [asFile, join(asFile, "inside")]) {
    await assert.rejects(writeNote(path, "n.md", "text"), (e) => {
      assert.ok(e instanceof Failure);
      assert.equal(e.step, "write");
      assert.ok(e.detail.includes(path), e.detail);
      return true;
    });
  }
  assert.deepEqual(readdirSync(folder), ["a-file"]);
});

test(
  "a folder that cannot be written fails at step write, names the path and leaves no file",
  { skip: NO_POSIX_MODES },
  async () => {
    assert.notEqual(
      process.getuid(),
      0,
      "this test cannot hold as root: chmod does not stop root from writing; run the suite as a normal user",
    );
    const folder = fresh();
    chmodSync(folder, 0o555);
    await assert.rejects(writeNote(folder, "n.md", "text"), (e) => {
      assert.ok(e instanceof Failure);
      assert.equal(e.step, "write");
      assert.ok(e.detail.includes(folder), e.detail);
      return true;
    });
    chmodSync(folder, 0o755);
    assert.deepEqual(readdirSync(folder), []);
  },
);

test("the note is in place with its text and no temporary file stays", async () => {
  const folder = fresh();
  const result = await writeNote(folder, "2026-12-20-x.md", "line one\nline two\n");
  assert.deepEqual(result, { status: "written", name: "2026-12-20-x.md" });
  assert.equal(readFileSync(join(folder, "2026-12-20-x.md"), "utf8"), "line one\nline two\n");
  assert.deepEqual(readdirSync(folder), ["2026-12-20-x.md"]);
});

test("a taken name is not replaced and gives taken", async () => {
  const folder = plant({ "n.md": "old" });
  const result = await writeNote(folder, "n.md", "new");
  assert.deepEqual(result, { status: "taken", name: "n.md" });
  assert.equal(readFileSync(join(folder, "n.md"), "utf8"), "old");
  assert.deepEqual(readdirSync(folder), ["n.md"]);
});

test("when link is refused the copy writes, and does not replace either", async () => {
  const refusing = async () => {
    throw Object.assign(new Error("not permitted"), { code: "EPERM" });
  };
  const folder = fresh();
  await withFs(
    "link",
    () => refusing,
    async () => {
      assert.deepEqual(await writeNote(folder, "n.md", "new"), { status: "written", name: "n.md" });
      assert.equal(readFileSync(join(folder, "n.md"), "utf8"), "new");
      assert.deepEqual(readdirSync(folder), ["n.md"]);
      assert.deepEqual(await writeNote(folder, "n.md", "newer"), { status: "taken", name: "n.md" });
      assert.equal(readFileSync(join(folder, "n.md"), "utf8"), "new");
      assert.deepEqual(readdirSync(folder), ["n.md"]);
    },
  );
});

test("a link that fails with EEXIST means taken, with no copy", async () => {
  const taken = async () => {
    throw Object.assign(new Error("exists"), { code: "EEXIST" });
  };
  const folder = fresh();
  assert.deepEqual(
    await withFs(
      "link",
      () => taken,
      () => writeNote(folder, "n.md", "new"),
    ),
    { status: "taken", name: "n.md" },
  );
  assert.deepEqual(readdirSync(folder), []);
});

test("no temporary file stays after a failed copy either", async () => {
  const folder = fresh();
  const refusing = async () => {
    throw Object.assign(new Error("not permitted"), { code: "EPERM" });
  };
  // The final name is a folder: the copy fails with a code other than EEXIST on some systems and EEXIST on others.
  mkdirSync(join(folder, "n.md"));
  let outcome;
  try {
    outcome = await withFs(
      "link",
      () => refusing,
      () => writeNote(folder, "n.md", "new"),
    );
  } catch (e) {
    assert.ok(e instanceof Failure);
    assert.equal(e.step, "write");
  }
  if (outcome) assert.equal(outcome.status, "taken");
  assert.deepEqual(tmpFiles(folder), []);
  assert.ok(existsSync(join(folder, "n.md")));
});

test("replaceNote writes through a temporary file and leaves none, in success and in failure", async () => {
  // Success. The rename is recorded, then really done.
  const folder = plant({ "2026-01-02-x.md": "old\n" });
  const renamed = [];
  const watching = (rename) => async (from, to) => {
    renamed.push({ from, to, text: readFileSync(from, "utf8") });
    await rename(from, to);
  };
  const replaced = await withFs("rename", watching, () => replaceNote(folder, "2026-01-02-x.md", "new\n"));
  assert.deepEqual(replaced, { status: "written", name: "2026-01-02-x.md" });
  assert.equal(renamed.length, 1);
  assert.equal(dirname(renamed[0].from), folder);
  assert.match(basename(renamed[0].from), /^\..+\.tmp$/);
  assert.equal(renamed[0].to, join(folder, "2026-01-02-x.md"));
  assert.equal(renamed[0].text, "new\n");
  assert.equal(readFileSync(join(folder, "2026-01-02-x.md"), "utf8"), "new\n");
  assert.deepEqual(readdirSync(folder), ["2026-01-02-x.md"]);
  // The old note can be deleted during the call; the new one is written all the same.
  assert.deepEqual(await replaceNote(folder, "2026-01-03-y.md", "other\n"), {
    status: "written",
    name: "2026-01-03-y.md",
  });
  assert.deepEqual(readdirSync(folder).sort(), ["2026-01-02-x.md", "2026-01-03-y.md"]);

  // Failure. The saved note stays byte for byte.
  const saved = plant({ "2026-01-02-x.md": "old\n" });
  const failure = (folder) => (e) => {
    assert.ok(e instanceof Failure);
    assert.equal(e.step, "write");
    assert.match(e.detail, /: E[A-Z]+/);
    assert.ok(e.detail.includes(folder), e.detail);
    return true;
  };
  // The name is a folder that is not empty, so the rename itself fails on every system.
  const full = fresh();
  mkdirSync(join(full, "n.md"));
  writeFileSync(join(full, "n.md", "inside"), "x");
  await assert.rejects(replaceNote(full, "n.md", "new\n"), failure(full));
  assert.deepEqual(readdirSync(full), ["n.md"]);
  const unblock = blockReplace(saved, "2026-01-02-x.md");
  await assert.rejects(replaceNote(saved, "2026-01-02-x.md", "new\n"), failure(saved)).finally(unblock);
  assert.equal(readFileSync(join(saved, "2026-01-02-x.md"), "utf8"), "old\n");
  assert.deepEqual(readdirSync(saved), ["2026-01-02-x.md"]);
  for (const name of ["", "a/b.md", ".hidden.md", "a.txt"])
    await assert.rejects(replaceNote(saved, name, "x"), /name/, name);
  assert.deepEqual(readdirSync(saved), ["2026-01-02-x.md"]);
});

test("a name that is not a plain note name throws", async () => {
  const folder = fresh();
  for (const name of ["", "a/b.md", "a\\b.md", "..\\x.md", "a.txt", ".hidden.md", "../x.md"]) {
    await assert.rejects(writeNote(folder, name, "x"), /name/, name);
  }
  assert.deepEqual(readdirSync(folder), []);
});
