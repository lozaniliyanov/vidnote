import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { replaceFile } from "../server/util.js";
import { withFs } from "./platform.js";

const folder = mkdtempSync(join(tmpdir(), "vidnote-util-"));
const path = join(folder, "kept.txt");
test.after(() => rmSync(folder, { recursive: true, force: true }));

// Replaces the kept file as on `platform`, with a rename that fails `times` times. The platform is faked, so the retry
// is tested on every system. Gives the number of renames and the error, or null.
async function replaceWith(platform, code, times) {
  writeFileSync(path, "old");
  const real = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { ...real, value: platform });
  let renames = 0;
  const failing = (rename) => async (from, to) => {
    renames += 1;
    if (renames <= times) throw Object.assign(new Error(`rename ${renames}`), { code });
    await rename(from, to);
  };
  try {
    const error = await withFs("rename", failing, () =>
      replaceFile(path, "new").then(
        () => null,
        (e) => e,
      ),
    );
    return { renames, error };
  } finally {
    Object.defineProperty(process, "platform", real);
  }
}

test("on Windows a rename that a program blocks for a moment is tried again", async () => {
  for (const code of ["EACCES", "EPERM", "EBUSY"]) {
    assert.deepEqual(await replaceWith("win32", code, 2), { renames: 3, error: null }, code);
    assert.equal(readFileSync(path, "utf8"), "new", code);
    assert.deepEqual(readdirSync(folder), ["kept.txt"], code);
  }
});

test("a rename that stays blocked gives its error after about 1 s; the old file is whole and no temporary file stays", async () => {
  const started = performance.now();
  const { renames, error } = await replaceWith("win32", "EPERM", Infinity);
  const took = performance.now() - started;
  assert.equal(error?.code, "EPERM");
  assert.equal(error.message, `rename ${renames}`);
  assert.ok(took > 900 && took < 5000, `took ${took} ms`);
  assert.equal(readFileSync(path, "utf8"), "old");
  assert.deepEqual(readdirSync(folder), ["kept.txt"]);
});

test("a rename is tried once on another system, and once for another error", async () => {
  for (const [platform, code] of [
    ["linux", "EPERM"],
    ["win32", "ENOSPC"],
  ]) {
    const { renames, error } = await replaceWith(platform, code, 1);
    assert.deepEqual([renames, error?.code], [1, code], platform);
  }
});

test("a temporary file that cannot be removed does not turn a written file into a failure", async () => {
  const held = () => async () => {
    throw Object.assign(new Error("in use"), { code: "EPERM" });
  };
  await withFs("rm", held, () => replaceFile(path, "text"));
  assert.equal(readFileSync(path, "utf8"), "text");
});
