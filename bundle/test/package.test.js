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

test("the plugin names the bundle's path, the file is there, and the plugin holds one skill", () => {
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

test("the skill has its folder's name and a description, and with the README it names every tool", () => {
  const skill = readText("skills/vidnote/SKILL.md");
  const front = /^---\n([\s\S]*?)\n---\n/.exec(skill);
  assert.ok(front, "the skill starts with front matter");
  assert.match(front[1], /^name: vidnote$/m);
  assert.match(front[1], /^description: \S/m);
  const readme = readText("README.md");
  const manifest = readJson("bundle/manifest.json");
  for (const { name } of manifest.tools) {
    assert.ok(skill.includes(`\`${name}\``), `the skill names the tool ${name}`);
    assert.ok(readme.includes(`\`${name}\``), `the README names the tool ${name}`);
  }
  for (const name of Object.keys(manifest.user_config)) assert.ok(readme.includes(`\`${name}\``), `the README names the setting ${name}`);
});

test("the marketplace lists the plugin once, from the repository root", () => {
  const plugin = readJson(".claude-plugin/plugin.json");
  const market = readJson(".claude-plugin/marketplace.json");
  assert.equal(market.name, "vidnote");
  assert.deepEqual(market.owner, { name: "lozaniliyanov" });
  assert.equal(market.plugins.length, 1);
  assert.equal(market.plugins[0].name, plugin.name);
  assert.equal(market.plugins[0].source, "./");
});

// The repository and the pack hold only text, so that a scan for secrets can read every file before it is published.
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

test("every tracked file but the pack, and every file inside the pack, is UTF-8 text", () => {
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

test("the packed bundle's server, prompts, manifest and clip equal the source, and it holds no test folder", () => {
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
