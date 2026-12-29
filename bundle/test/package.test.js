import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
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
  return unzip(["-Z1", PACK])
    .toString("utf8")
    .split(/\r?\n/)
    .filter((line) => line !== "");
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
  assert.equal(plugin.version, readJson("bundle/manifest.json").version);
  assert.equal(typeof plugin.description, "string");
  assert.equal(plugin.author?.name, "lozaniliyanov");
  assert.ok(existsSync(PACK), "servers/vidnote.mcpb is missing");
  const skills = readdirSync(join(ROOT, "skills"), { withFileTypes: true });
  assert.deepEqual(
    skills.map((s) => s.name),
    ["vidnote"],
  );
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
  for (const name of Object.keys(manifest.user_config))
    assert.ok(readme.includes(`\`${name}\``), `the README names the setting ${name}`);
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

test("the pack holds every package that the server uses, and none that only the tests use", () => {
  const { packages } = readJson("bundle/package-lock.json");
  const used = Object.keys(packages).filter((path) => path !== "" && !packages[path].dev);
  const packed = packEntries().flatMap(
    (e) => /^(.*node_modules\/(?:@[^/]+\/)?[^/@.][^/]*)\/package\.json$/.exec(e)?.[1] ?? [],
  );
  assert.deepEqual(packed.sort(), used.sort());
});

test("the notices name each library that a packed library holds in its own files, with its version", () => {
  const { packages } = readJson("bundle/package-lock.json");
  const held = new Set();
  for (const path of Object.keys(packages).filter((p) => p !== "" && !packages[p].dev))
    for (const file of filesUnder(join(BUNDLE, path)).filter((f) => /\.[cm]?js$/.test(f)))
      // The build of the MCP library writes this path above the code of each library that it takes in.
      for (const [, name, version] of readFileSync(file, "utf8").matchAll(/\.pnpm\/(@?[^@/\s]+)@([^/_\s]+)[^/\s]*\//g))
        held.add(`${name.replace("+", "/")} ${version}`);
  assert.ok(held.size > 0, "no library is found inside another");
  const named = [
    ...packFile("THIRD-PARTY-NOTICES.md")
      .toString("utf8")
      .matchAll(/^## (.+)$/gm),
  ].map((m) => m[1]);
  assert.deepEqual(named.sort(), [...held].sort());
});

test("the packed bundle equals the source, and holds the licence of the repository and no test folder", () => {
  const entries = packEntries();
  assert.deepEqual(
    entries.filter((e) => e === "test/" || e.startsWith("test/")),
    [],
    "the pack holds a test folder",
  );
  const files = entries.filter((e) => !e.endsWith("/"));
  for (const dir of ["server", "prompts", "assets"]) {
    const source = filesUnder(join(BUNDLE, dir))
      .map((f) => relative(BUNDLE, f).split("\\").join("/"))
      .sort();
    const packed = files.filter((e) => e.startsWith(`${dir}/`)).sort();
    assert.deepEqual(packed, source, `the files of ${dir}/ in the pack and in the source differ`);
  }
  const compared = [
    ...files.filter((e) => /^(server|prompts|assets)\//.test(e)),
    "manifest.json",
    "LICENSE",
    "THIRD-PARTY-NOTICES.md",
  ];
  for (const name of compared) {
    assert.ok(files.includes(name), `the pack lacks ${name}`);
    assert.ok(packFile(name).equals(readFileSync(join(BUNDLE, name))), `${name} in the pack differs from the source`);
  }
  assert.equal(readText("bundle/LICENSE"), readText("LICENSE"));
});
