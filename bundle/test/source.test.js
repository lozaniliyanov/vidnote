import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, symlinkSync, chmodSync, existsSync, statSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseSource, checkFile, checkRange } from "../server/source.js";
import { Failure } from "../server/failure.js";
import { CAN_SYMLINK, NO_FIFO, NO_POSIX_MODES } from "./platform.js";

const ID = "abcDEF_-123";
const CANON = `https://www.youtube.com/watch?v=${ID}`;

const dir = mkdtempSync(join(tmpdir(), "vidnote-source-"));
test.after(() => {
  if (existsSync(join(dir, "locked.mp4"))) chmodSync(join(dir, "locked.mp4"), 0o644);
  rmSync(dir, { recursive: true, force: true });
});

// Throws a Failure at step source whose source is the text as given.
function refused(fn, given, fault, naming = true) {
  assert.throws(fn, (e) => {
    assert.ok(e instanceof Failure, `a Failure, got ${e}`);
    assert.equal(e.step, "source");
    assert.equal(e.source, given);
    assert.match(e.detail, fault);
    if (naming) assert.ok(e.detail.includes(given), `the detail names "${given}": ${e.detail}`);
    return true;
  });
}

test("absorb-addon-v1 AC-6: each accepted form gives the canonical link", () => {
  const rows = [
    ["youtube.com watch", `https://youtube.com/watch?v=${ID}`],
    ["www.youtube.com watch", `https://www.youtube.com/watch?v=${ID}`],
    ["m.youtube.com watch", `https://m.youtube.com/watch?v=${ID}`],
    ["youtu.be", `https://youtu.be/${ID}`],
    ["shorts", `https://www.youtube.com/shorts/${ID}`],
    ["live", `https://www.youtube.com/live/${ID}`],
    ["http", `http://www.youtube.com/watch?v=${ID}`],
    ["a host in upper case", `https://WWW.YouTube.COM/watch?v=${ID}`],
    ["a scheme in upper case", `HTTPS://www.youtube.com/watch?v=${ID}`],
    ["other query parameters dropped", `https://www.youtube.com/watch?list=PL1&v=${ID}&t=30s`],
    ["youtu.be with a query", `https://youtu.be/${ID}?si=xyz&t=5`],
    ["shorts with a query", `https://www.youtube.com/shorts/${ID}?feature=share`],
    ["a fragment", `https://youtu.be/${ID}#t=5`],
  ];
  for (const [name, text] of rows) {
    assert.deepEqual(parseSource(text), { kind: "link", id: ID, link: CANON }, name);
  }
});

test("absorb-addon-v1 AC-6: each refused link is refused at step source and named", () => {
  const rows = [
    ["another host", `https://vimeo.com/watch?v=${ID}`],
    ["a host that ends with an allowed one", `https://youtube.com.example.org/watch?v=${ID}`],
    ["a host that starts with an allowed one", `https://youtube.com.example.org/${ID}`],
    ["a host with a longer name", `https://notyoutube.com/watch?v=${ID}`],
    ["music.youtube.com", `https://music.youtube.com/watch?v=${ID}`],
    ["www.youtu.be", `https://www.youtu.be/${ID}`],
    ["a trailing dot in the host", `https://youtube.com./watch?v=${ID}`],
    ["an id of 10 characters", "https://www.youtube.com/watch?v=abcDEF_-12"],
    ["an id of 12 characters", "https://www.youtube.com/watch?v=abcDEF_-1234"],
    ["a short id of 10 characters", "https://youtu.be/abcDEF_-12"],
    ["a short id of 12 characters", "https://youtu.be/abcDEF_-1234"],
    ["a character outside the set", "https://www.youtube.com/watch?v=abcDEF_-12!"],
    ["a dot in the id", "https://www.youtube.com/watch?v=abcDEF.-123"],
    ["an encoded slash in the id", "https://www.youtube.com/watch?v=abcDEF%2F-123"],
    ["no v", "https://www.youtube.com/watch?t=5"],
    ["no query", "https://www.youtube.com/watch"],
    ["an empty v", "https://www.youtube.com/watch?v="],
    ["two v", `https://www.youtube.com/watch?v=${ID}&v=${ID}`],
    ["/embed/", `https://www.youtube.com/embed/${ID}`],
    ["a playlist", "https://www.youtube.com/playlist?list=PL1234567890"],
    ["a playlist with a v", `https://www.youtube.com/playlist?v=${ID}`],
    ["a port", `https://www.youtube.com:8080/watch?v=${ID}`],
    ["the default port written out", `https://www.youtube.com:443/watch?v=${ID}`],
    ["a user part", `https://user@www.youtube.com/watch?v=${ID}`],
    ["a user and a password", `https://user:pw@www.youtube.com/watch?v=${ID}`],
    ["a trailing slash on watch", `https://www.youtube.com/watch/?v=${ID}`],
    ["a trailing slash on a short link", `https://youtu.be/${ID}/`],
    ["a trailing slash on shorts", `https://www.youtube.com/shorts/${ID}/`],
    ["youtu.be/watch?v=<id>", `https://youtu.be/watch?v=${ID}`],
    ["shorts on youtu.be", `https://youtu.be/shorts/${ID}`],
    ["an id in the path of youtube.com", `https://www.youtube.com/${ID}`],
    ["another scheme", `ftp://www.youtube.com/watch?v=${ID}`],
    ["a backslash", `https://www.youtube.com\\@evil.example/watch?v=${ID}`],
    ["a space in the link", `https://www.youtube.com/watch?v=${ID} `],
    ["nothing after the scheme", "https://"],
  ];
  for (const [name, text] of rows) {
    refused(() => parseSource(text), text, /./);
  }
});

test("absorb-addon-v1 AC-6: a link of 11 characters passes at the edge of the id rule", () => {
  assert.equal(parseSource("https://youtu.be/AAAAAAAAAAA").id, "AAAAAAAAAAA");
  assert.equal(parseSource("https://youtu.be/-_-_-_-_-_-").id, "-_-_-_-_-_-");
  assert.equal(parseSource("https://youtu.be/09azAZ09azA").id, "09azAZ09azA");
});

test("absorb-addon-v1 AC-7: a file source gives its path and the MIME type of its extension", () => {
  assert.deepEqual(parseSource("/tmp/a.mp4"), { kind: "file", path: "/tmp/a.mp4", mime: "video/mp4" });
  assert.deepEqual(parseSource("/tmp/b.MOV"), { kind: "file", path: "/tmp/b.MOV", mime: "video/quicktime" });
  assert.deepEqual(parseSource("/tmp/c.WebM"), { kind: "file", path: "/tmp/c.WebM", mime: "video/webm" });
  assert.equal(parseSource("/tmp/https-x.mp4").kind, "file");
});

function file(name, content = "x") {
  const path = join(dir, name);
  writeFileSync(path, content);
  return path;
}

test("absorb-addon-v1 AC-7: checkFile accepts .mp4, .MOV and .WebM and gives the MIME type", () => {
  for (const [name, mime] of [["ok.mp4", "video/mp4"], ["OK.MOV", "video/quicktime"], ["ok.WebM", "video/webm"]]) {
    const path = file(name);
    assert.deepEqual(checkFile(path), { kind: "file", path, mime }, name);
  }
});

test("absorb-addon-v1 AC-7: each refused file is refused at step source and the fault is named", () => {
  mkdirSync(join(dir, "folder.mp4"));
  const real = file("real.mp4");
  if (CAN_SYMLINK) symlinkSync(real, join(dir, "link.mp4"));
  file("noext", "x");
  file("other.mkv", "x");
  file("dot.", "x");
  const rows = [
    ["a relative path", "videos/a.mp4", /absolute/],
    ["a bare name", "a.mp4", /absolute/],
    ["a missing file", join(dir, "missing.mp4"), /does not exist/],
    ["a folder", join(dir, "folder.mp4"), /folder/],
    ...(CAN_SYMLINK ? [["a symbolic link to a video", join(dir, "link.mp4"), /symbolic link/]] : []),
    ["another extension", join(dir, "other.mkv"), /extension/],
    ["no extension", join(dir, "noext"), /extension/],
    ["a dot at the end", join(dir, "dot."), /extension/],
    ["an extension that only ends like one", join(dir, "x.xmp4"), /extension/],
  ];
  for (const [name, path, fault] of rows) {
    refused(() => checkFile(path), path, fault);
  }
  // parseSource refuses the faults that need no disk, the same way
  refused(() => parseSource("videos/a.mp4"), "videos/a.mp4", /absolute/);
  refused(() => parseSource(join(dir, "other.mkv")), join(dir, "other.mkv"), /extension/);
});

test("absorb-addon-v1 AC-7: a file that exists and is not regular, a FIFO named x.mp4, is refused", { skip: NO_FIFO }, () => {
  const path = join(dir, "x.mp4");
  try {
    execFileSync("mkfifo", [path]);
  } catch (error) {
    assert.fail(`this test needs the system's mkfifo to make a FIFO: ${error.message}`);
  }
  refused(() => checkFile(path), path, /is not a regular file/);
});

test("absorb-addon-v1 AC-7: a file that cannot be read is refused", { skip: NO_POSIX_MODES }, () => {
  assert.notEqual(process.getuid(), 0, "this test cannot hold as root: chmod does not stop root from reading; run the suite as a normal user");
  const path = file("locked.mp4");
  chmodSync(path, 0o000);
  refused(() => checkFile(path), path, /cannot be read/);
});

const fingerprint = (path) => {
  const s = statSync(path);
  return JSON.stringify({ size: s.size, mtimeMs: s.mtimeMs, ino: s.ino, text: readFileSync(path, "utf8") });
};

test("absorb-addon-v1 AC-7: checkFile leaves the file as it is", () => {
  const path = file("same.mp4", "bytes");
  const before = fingerprint(path);
  checkFile(path);
  assert.equal(fingerprint(path), before);
});

test("absorb-addon-v1 AC-12: checkRange rows", () => {
  const src = "https://youtu.be/x";
  const rows = [
    ["neither on a link", "link", undefined, undefined, null, null],
    ["neither on a file", "file", undefined, undefined, null, null],
    ["from alone", "link", 5, undefined, /together/, null],
    ["to alone", "link", undefined, 5, /together/, null],
    ["from alone on a file", "file", 5, undefined, /together/, null],
    ["from equal to to", "link", 5, 5, /below/, null],
    ["zero and zero", "link", 0, 0, /below/, null],
    ["from above to", "link", 6, 5, /below/, null],
    ["from one below to", "link", 4, 5, null, { start_offset: "4s", end_offset: "5s" }],
    ["from zero", "link", 0, 1, null, { start_offset: "0s", end_offset: "1s" }],
    ["a range on a file", "file", 1, 5, /link only/, null],
    ["a bad range on a file", "file", 5, 5, /below/, null],
    ["a fraction", "link", 1.5, 5, /whole/, null],
    ["a negative", "link", -1, 5, /whole/, null],
    ["a string", "link", "1", 5, /whole/, null],
  ];
  for (const [name, kind, from, to, fault, want] of rows) {
    if (fault) refused(() => checkRange(kind, from, to, src), src, fault, false);
    else assert.deepEqual(checkRange(kind, from, to, src), want, name);
  }
  assert.equal(typeof checkRange("link", 4, 5, src).start_offset, "string");
});
