import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { readConfig, ENV } from "../server/config.js";

const HOME = "/home/ada";

test("a setting is not set when its variable is absent, blank or still a placeholder", () => {
  const unset = [undefined, "", "   ", "${user_config.gemini_api_key}", "x${user_config.k}"];
  for (const value of unset) {
    const env = { [ENV.key]: value, [ENV.notesFolder]: value, [ENV.plentyFirst]: value };
    const c = readConfig(env, HOME);
    assert.equal(c.key, null, `key for ${JSON.stringify(value)}`);
    assert.equal(c.notesFolder, join(HOME, "vidnote-notes"), `folder for ${JSON.stringify(value)}`);
    assert.equal(c.notesFolderError, null);
    assert.equal(c.plentyFirst, false, `plenty for ${JSON.stringify(value)}`);
  }
  assert.equal(readConfig({}, HOME).key, null);
});

test("a set key and a set absolute folder are read as given", () => {
  const c = readConfig({ [ENV.key]: "AIzaSyExample", [ENV.notesFolder]: "/data/notes" }, HOME);
  assert.equal(c.key, "AIzaSyExample");
  assert.equal(c.notesFolder, "/data/notes");
});

test("a folder that starts with ${HOME} gets the home folder in its place", () => {
  const c = readConfig({ [ENV.notesFolder]: "${HOME}/my-notes" }, HOME);
  assert.equal(c.notesFolder, "/home/ada/my-notes");
  assert.equal(readConfig({ [ENV.notesFolder]: "${HOME}" }, HOME).notesFolder, "/home/ada");
});

test("a folder that is not absolute gives no folder and an error that names the setting", () => {
  const c = readConfig({ [ENV.notesFolder]: "notes/here" }, HOME);
  assert.equal(c.notesFolder, null);
  assert.match(c.notesFolderError, /notes_folder/);
  assert.match(c.notesFolderError, /notes\/here/);
});

test("plenty_first true and false are read, another value throws and names the setting", () => {
  assert.equal(readConfig({ [ENV.plentyFirst]: "true" }, HOME).plentyFirst, true);
  assert.equal(readConfig({ [ENV.plentyFirst]: "false" }, HOME).plentyFirst, false);
  for (const bad of ["yes", "1", "TRUE", "0"]) {
    assert.throws(() => readConfig({ [ENV.plentyFirst]: bad }, HOME), /plenty_first/, bad);
  }
});

test("minutes_per_model sets the limit of one attempt: 5 when not set, else a number from 1 to 10", () => {
  for (const [value, ms] of [
    [undefined, 300_000],
    ["${user_config.minutes_per_model}", 300_000],
    ["1", 60_000],
    ["2.5", 150_000],
    ["10", 600_000],
  ]) {
    const c = readConfig({ [ENV.minutesPerModel]: value }, HOME);
    assert.equal(c.limits.attemptMs, ms, value);
    assert.equal(c.minutesPerModelError, null, value);
  }
  for (const bad of ["0.9", "10.1", "-5", "five", "Infinity"]) {
    const c = readConfig({ [ENV.minutesPerModel]: bad }, HOME);
    assert.equal(c.minutesPerModelError, `the setting minutes_per_model must be a number from 1 to 10, got "${bad}"`);
  }
});

test("the two base URLs default, are read as given, and throw naming their variable when not http or https", () => {
  const d = readConfig({}, HOME);
  assert.equal(d.geminiBaseUrl, "https://generativelanguage.googleapis.com");
  assert.equal(d.youtubeBaseUrl, "https://www.youtube.com");
  const g = readConfig(
    { [ENV.geminiBaseUrl]: "http://127.0.0.1:4010", [ENV.youtubeBaseUrl]: "http://127.0.0.1:4011/" },
    HOME,
  );
  assert.equal(g.geminiBaseUrl, "http://127.0.0.1:4010");
  assert.equal(g.youtubeBaseUrl, "http://127.0.0.1:4011");
  for (const bad of ["ftp://127.0.0.1", "127.0.0.1:4010", "file:///etc", "not a url"]) {
    assert.throws(() => readConfig({ [ENV.geminiBaseUrl]: bad }, HOME), /VIDNOTE_GEMINI_BASE_URL/, bad);
    assert.throws(() => readConfig({ [ENV.youtubeBaseUrl]: bad }, HOME), /VIDNOTE_YOUTUBE_BASE_URL/, bad);
  }
});

test("the limits are fields of the configuration, each with its default value", () => {
  const c = readConfig({}, HOME);
  assert.deepEqual(c.limits, {
    attemptMs: 300_000,
    testCallMs: 60_000,
    orderCallMs: 60_000,
    listPageMs: 60_000,
    youtubeMs: 30_000,
    deleteMs: 30_000,
    activeWaitMs: 600_000,
    uploadRequestMs: 600_000,
    uploadChunkBytes: 8_388_608,
    activePollMs: 5_000,
  });
  assert.equal(c.statePath, join(HOME, ".vidnote", "state.json"));
});
