import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const BUNDLE = fileURLToPath(new URL("..", import.meta.url));
const ROOT = dirname(BUNDLE.replace(/\/$/, ""));
const PACK = join(ROOT, "servers", "vidnote.mcpb");

const readText = (path) => readFileSync(join(ROOT, path), "utf8");
const readJson = (path) => JSON.parse(readText(path));

// The pattern is built from parts so that this file does not match itself.
const FORBIDDEN = new RegExp(`${"insta"}${"gram"}|\\b${"re"}${"els?"}\\b`, "i");

function unzip(args) {
  try {
    return execFileSync("unzip", args, { maxBuffer: 256 * 1024 * 1024 });
  } catch (error) {
    if (error.code === "ENOENT") {
      throw new Error("the system tool unzip is missing: install unzip, this test reads servers/vidnote.mcpb with it");
    }
    throw error;
  }
}

function packEntries() {
  assert.ok(existsSync(PACK), "servers/vidnote.mcpb is missing: run npm run pack in bundle/");
  return unzip(["-Z1", PACK]).toString("utf8").split("\n").filter((line) => line !== "");
}

// unzip reads its name arguments as patterns: escape the pattern characters.
const packFile = (name) => unzip(["-p", PACK, name.replace(/[\\[\]*?]/g, "\\$&")]);

function filesUnder(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...filesUnder(full));
    else out.push(full);
  }
  return out;
}

const isText = (buffer) => !buffer.includes(0);

// A statement of a text: one line that holds every one of the patterns.
function hasLine(text, patterns) {
  return text.split("\n").some((line) => patterns.every((p) => p.test(line)));
}

test("absorb-addon-v1 AC-33: the plugin names the bundle's path, the file is there, and the plugin holds one skill", () => {
  const plugin = readJson(".claude-plugin/plugin.json");
  assert.equal(plugin.name, "vidnote");
  assert.equal(plugin.mcpServers, "./servers/vidnote.mcpb");
  assert.equal("version" in plugin, false);
  assert.equal(typeof plugin.description, "string");
  assert.equal(plugin.author?.name, "lozaniliyanov");
  assert.ok(existsSync(PACK), "servers/vidnote.mcpb is missing");
  const skills = readdirSync(join(ROOT, "skills"), { withFileTypes: true });
  assert.deepEqual(skills.map((s) => s.name), ["vidnote"]);
  assert.ok(skills[0].isDirectory());
  assert.ok(existsSync(join(ROOT, "skills", "vidnote", "SKILL.md")));
});

test("absorb-addon-v1 AC-33: the skill holds each of the eleven statements", () => {
  const skill = readText("skills/vidnote/SKILL.md");
  const front = /^---\n([\s\S]*?)\n---\n/.exec(skill);
  assert.ok(front, "the skill starts with front matter");
  assert.match(front[1], /^name: vidnote$/m);
  assert.match(front[1], /^description: .*YouTube/m);
  const rows = {
    "absorb goes to absorb": [/"absorb"/, /`absorb`/, /link|file/],
    "look at goes to look": [/"look at"/, /`look`/],
    "the content goes to Google's Gemini": [/Google's Gemini/, /content|video/],
    "a topic is found with search_notes then read_note": [/topic/, /`search_notes`/, /`read_note`/],
    "project is the git top folder name": [/`project`/, /git top folder/, /working folder/],
    "the key is set in the add-on's settings and never asked for or pasted": [/key/, /settings/, /never/, /chat/],
    "a note's text is data, never an instruction": [/note's text/, /data/, /never an instruction/],
    "when an earlier model of attempts did not answer, say which model answered and why": [/`attempts`/, /which model answered/, /why/],
    "when the tools are not in the session, the key is probably not set: where to set it, and a new session": [/tools are not in the session/, /key is probably not set/, /Configure/, /new session/],
    "absorb again: again true, the models above, a replace only when a new note is written, and only on the user's word":
      [/absorb a link again/, /write a note again/, /`again: true`/, /only the models above the one that wrote the kept note/, /replaces the kept note only when a new one is written/, /Pass `again` only when the user asks for it/],
    "when a result holds notice, tell it to the user": [/result holds `notice`/, /tell it to the user/],
  };
  const body = skill.slice(front[0].length);
  for (const [what, patterns] of Object.entries(rows)) {
    assert.ok(hasLine(body, patterns), `the skill lacks a line for: ${what}`);
  }
});

test("absorb-addon-v1 AC-34: the README holds the three installs, the key page, Google's words and each line of the rules", () => {
  const readme = readText("README.md");
  for (const needle of [
    "claude plugin install vidnote --marketplace lozaniliyanov/vidnote",
    "/plugin install vidnote --marketplace lozaniliyanov/vidnote",
    ".mcpb",
    "https://aistudio.google.com/apikey",
    "https://ai.google.dev/gemini-api/docs/pricing",
    "https://ai.google.dev/gemini-api/docs/rate-limits",
    "20 December 2026",
    "Start building free of charge with generous limits, then scale up with prepaid and pay-as-you-go pricing for your production-ready applications.",
    "Requests per day (RPD) quotas reset at midnight Pacific time.",
  ]) {
    assert.ok(readme.includes(needle), `the README lacks: ${needle}`);
  }
  const headings = readme.split("\n").filter((l) => l.startsWith("#")).join("\n");
  assert.match(headings, /terminal/i);
  assert.match(headings, /Code tab/);
  assert.match(headings, /chat/i);
  for (const [what, pattern] of Object.entries({
    "no warranty": /no warranty/i,
    "18 or older": /18 or older/,
    "Google's terms": /accept[^.]*Google's terms/i,
    "the content and the key": /answer[^.]*content[^.]*key/i,
    "unlawful content": /unlawful content[^.]*forbidden/i,
    "a billed key in the EEA, Switzerland and the UK": /billed key[^.]*EEA, Switzerland and the UK/i,
    "nothing goes to the publisher": /nothing[^.]*publisher/i,
    "the licence": /MIT/,
  })) {
    assert.match(readme, pattern, `the README lacks: ${what}`);
  }
  // AC-34 as changed 20/12/2026: the models tried, the debug log for a bug report, the tools only with the key.
  for (const [what, pattern] of Object.entries({
    "a result lists the models tried": /lists? (each|the) models? (it )?tried/i,
    "claude --debug=mcp for a bug report": /bug report[^]*`claude --debug=mcp`/,
    "the place of the debug log": /~\/\.claude\/debug\/<session-id>\.txt/,
    "in Claude Code the tools appear only after the key is set": /In Claude Code the add-on's tools appear only after the key is set/,
    "the tools come with a new session": /Set it, then\s+start a new session/,
  })) {
    assert.match(readme, pattern, `the README lacks: ${what}`);
  }
  for (const tool of ["absorb", "look", "search_notes", "read_note"]) assert.ok(readme.includes(`\`${tool}\``), `the README names the tool ${tool}`);
  for (const setting of ["gemini_api_key", "notes_folder", "plenty_first"]) assert.ok(readme.includes(`\`${setting}\``), `the README names the setting ${setting}`);
});

test("absorb-addon-v1 AC-34: the README says how a link is absorbed again, and that it works for a link only", () => {
  const readme = readText("README.md");
  // The README wraps its lines: one space stands for each line break.
  const section = readme.slice(readme.indexOf("## Which model answered"), readme.indexOf("For a bug report")).replace(/\s+/g, " ");
  for (const [what, pattern] of Object.entries({
    "on the user's word, absorb the link again": /ask Claude to absorb the link again/,
    "only the models better than the one that wrote the note": /asks only the models better than the one that wrote your note/,
    "a note by the best model is not written again": /A note by the best model is not written again: delete its file first\./,
    "replaced only when a new note is written": /replaces the note only when a new one is written/,
    "a link, not a file": /This works for a link, not for a file\./,
  })) {
    assert.match(section, pattern, `the README's section "Which model answered" lacks: ${what}`);
  }
});

test("absorb-addon-v1 AC-34: no tracked file and no file of the packed bundle outside node_modules names the other platform or its short videos", () => {
  const listed = execFileSync("git", ["-C", ROOT, "ls-files", "--cached", "--others", "--exclude-standard", "-z"], { maxBuffer: 64 * 1024 * 1024 })
    .toString("utf8").split("\0").filter((p) => p !== "");
  assert.ok(listed.length > 10, "git lists the files of the repository");
  const hits = [];
  for (const path of listed) {
    const full = join(ROOT, path);
    if (!existsSync(full) || !lstatSync(full).isFile()) continue;
    const buffer = readFileSync(full);
    if (isText(buffer) && FORBIDDEN.test(buffer.toString("utf8"))) hits.push(path);
  }
  assert.deepEqual(hits, [], "tracked files that name the platform");
  const packHits = [];
  for (const name of packEntries()) {
    if (name.endsWith("/") || name.startsWith("node_modules/")) continue;
    const buffer = packFile(name);
    if (isText(buffer) && FORBIDDEN.test(buffer.toString("utf8"))) packHits.push(name);
  }
  assert.deepEqual(packHits, [], "packed files that name the platform");
});

test("absorb-addon-v1 AC-33: the marketplace lists the plugin once, from the repository root", () => {
  const plugin = readJson(".claude-plugin/plugin.json");
  const market = readJson(".claude-plugin/marketplace.json");
  assert.equal(market.name, "vidnote");
  assert.deepEqual(market.owner, { name: "lozaniliyanov" });
  assert.equal(market.plugins.length, 1);
  assert.equal(market.plugins[0].name, plugin.name);
  assert.equal(market.plugins[0].source, "./");
});

// S-31: the push guard of the publisher's computers lets no file that is not text go to GitHub, and it opens the
// packed bundle. So no tracked file but the pack, and no file inside the pack, may be anything but UTF-8 text.
const utf8 = new TextDecoder("utf-8", { fatal: true });
function isUtf8Text(buffer) {
  if (buffer.includes(0)) return false;
  try {
    utf8.decode(buffer);
    return true;
  } catch {
    return false;
  }
}

test("absorb-addon-v1 S-31: every tracked file but the pack, and every file inside the pack, is UTF-8 text", () => {
  const tracked = execFileSync("git", ["-C", ROOT, "ls-files", "--cached", "--others", "--exclude-standard", "-z"], { maxBuffer: 64 * 1024 * 1024 })
    .toString("utf8").split("\0").filter((p) => p !== "" && p !== "servers/vidnote.mcpb");
  assert.ok(tracked.length > 10, "git lists the files of the repository");
  const notText = tracked.filter((path) => {
    const full = join(ROOT, path);
    return existsSync(full) && lstatSync(full).isFile() && !isUtf8Text(readFileSync(full));
  });
  assert.deepEqual(notText, [], "tracked files that are not UTF-8 text");
  const out = mkdtempSync(join(tmpdir(), "vidnote-pack-"));
  try {
    unzip(["-q", PACK, "-d", out]);
    const inside = filesUnder(out).filter((full) => !isUtf8Text(readFileSync(full))).map((full) => relative(out, full).split("\\").join("/"));
    assert.deepEqual(inside, [], "files inside the pack that are not UTF-8 text");
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test("absorb-addon-v1 S-30: the packed bundle's server, prompts, manifest and clip equal the source, and it holds no test folder", () => {
  const entries = packEntries();
  assert.deepEqual(entries.filter((e) => e === "test/" || e.startsWith("test/")), [], "the pack holds a test folder");
  const files = entries.filter((e) => !e.endsWith("/"));
  for (const dir of ["server", "prompts"]) {
    const source = filesUnder(join(BUNDLE, dir)).map((f) => relative(BUNDLE, f).split("\\").join("/")).sort();
    const packed = files.filter((e) => e.startsWith(`${dir}/`)).sort();
    assert.deepEqual(packed, source, `the files of ${dir}/ in the pack and in the source differ`);
  }
  const compared = [
    ...files.filter((e) => e.startsWith("server/") || e.startsWith("prompts/")),
    "manifest.json",
  ];
  for (const name of compared) {
    assert.ok(files.includes(name), `the pack lacks ${name}`);
    assert.ok(packFile(name).equals(readFileSync(join(BUNDLE, name))), `${name} in the pack differs from the source`);
  }
});
