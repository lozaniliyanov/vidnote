import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { absorb } from "../server/absorb.js";
import { look } from "../server/look.js";
import { Failure, failureText } from "../server/failure.js";
import { localDate, readHeader } from "../server/note.js";
import { readState } from "../server/state.js";
import {
  ABSORB_PROMPT, BODY, FILE_NAME, FILE_URI, ID, INTERACTIONS, KEY, LINK, NOW, UPLOAD, WATCH, answer, flow, freshState,
} from "./flow.js";
import { CAN_SYMLINK, blockReplace } from "./platform.js";

const DATE = localDate(NOW);
const NOTE = `${DATE}-${ID}.md`;
const FILE_NOTE = `${DATE}-My-clip.md`;
const TITLE = "System Design Concepts Course and Interview Prep";
const noop = () => {};

const watchOf = (duration) => ({ body: `<meta itemprop="duration" content="${duration}"><meta itemprop="datePublished" content="2024-07-25T06:36:47-07:00">` });
const daily = () => {
  const json = JSON.parse(readFileSync(new URL("./fixtures/gemini/gemini-429-daily.json", import.meta.url), "utf8"));
  return { status: json.status, headers: json.headers, body: json.body };
};

// The failure of a call: its step, and the tool's text of it.
async function failed(promise, tool = "absorb") {
  try {
    await promise;
  } catch (error) {
    if (!(error instanceof Failure)) throw error;
    return { step: error.step, source: error.source, detail: error.detail, text: failureText(tool, error) };
  }
  assert.fail("the call did not fail");
}

const listing = (folder) => (existsSync(folder) ? readdirSync(folder).sort() : null);

test("absorb-addon-v1 AC-3: with no key, absorb and look fail at step key before anything else; the text names the setting, the key page and where the setting is changed", async () => {
  await flow(async (ctx) => {
    const config = ctx.config({ key: null });
    for (const [tool, call] of [
      ["absorb", absorb(config, { source: LINK }, noop)],
      ["absorb", absorb(config, { source: "not a source" }, noop)],
      ["look", look(config, { source: LINK, from: 9, to: 1 }, noop)],
    ]) {
      const f = await failed(call, tool);
      assert.equal(f.step, "key", tool);
      assert.equal(f.source, undefined, tool);
      assert.match(f.text, new RegExp(`^${tool} failed at step key: `), tool);
      assert.match(f.text, /gemini_api_key/);
      assert.ok(f.text.includes("https://aistudio.google.com/apikey"), f.text);
      assert.match(f.text, /Claude Code.*\/plugin.*Installed.*Configure/);
      assert.match(f.text, /desktop app.*Extensions/);
    }
    assert.equal(ctx.gemini.requests.length, 0);
    assert.equal(ctx.youtube.requests.length, 0);
    assert.equal(listing(ctx.folder), null);
  });
});

test("absorb-addon-v1 AC-3: over one failed and one good call, the key's value is in no result and no log line", async () => {
  await flow(async (ctx) => {
    ctx.queueLink();
    ctx.gemini.queue("POST", INTERACTIONS, { status: 400, body: { error: { code: "invalid_request", message: `bad key ${KEY} given` } } });
    const f = await failed(absorb(ctx.config(), { source: LINK }, noop));
    assert.equal(f.step, "gemini");
    ctx.queueLink();
    ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-a", `${BODY}\nKey ${KEY}\n`));
    const good = await absorb(ctx.config(), { source: LINK }, noop);
    for (const text of [f.text, f.detail, JSON.stringify(good.model), good.note, ...ctx.logs]) {
      assert.ok(!text.includes(KEY), text);
    }
    assert.ok(ctx.logs.length > 0);
  });
});

test("absorb-addon-v1 AC-9: the title and the author come from oEmbed, the length and the date from the watch page", async () => {
  await flow(async (ctx) => {
    ctx.queueLink();
    ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-a"));
    const r = await absorb(ctx.config(), { source: LINK }, noop);
    assert.deepEqual(readHeader(r.text), {
      title: TITLE, link: LINK, author: "freeCodeCamp.org", published: "2024-07-25", absorbed: DATE, length: "3218 s", model: "gemini-a",
    });
    const [oembed] = ctx.youtube.requestsFor("GET", "/oembed");
    assert.deepEqual(oembed.query, { url: LINK, format: "json" });
    const [watch] = ctx.youtube.requestsFor("GET", "/watch");
    assert.deepEqual(watch.query, { v: ID });
  });
});

test("absorb-addon-v1 AC-9: an oEmbed answer with no title, a 404, a 401 or a broken body fails at step source naming the link, with no Gemini request", async () => {
  const rows = [
    ["no title", { body: { author_name: "someone", title: "  " } }],
    ["404", { status: 404, body: "Not Found" }],
    ["401", { status: 401, body: "Unauthorized" }],
    ["a broken body", { body: "{\"title\": " }],
  ];
  for (const [what, oembed] of rows) {
    await flow(async (ctx) => {
      ctx.queueLink({ oembed, watch: null });
      const source = `https://youtu.be/${ID}?si=x`;
      const f = await failed(absorb(ctx.config(), { source }, noop));
      assert.equal(f.step, "source", what);
      assert.equal(f.source, source, what);
      assert.ok(f.detail.includes(LINK), `${what}: ${f.detail}`);
      assert.equal(ctx.gemini.requests.length, 0, what);
      assert.equal(listing(ctx.folder), null, what);
    });
  }
});

test("absorb-addon-v1 AC-9: a watch page without the tags, and one that answers 404, give a note with no length and no published", async () => {
  for (const [what, watch] of [["no tags", { body: "<html><body>a page</body></html>" }], ["404", { status: 404, body: WATCH }]]) {
    await flow(async (ctx) => {
      ctx.queueLink({ watch });
      ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-a"));
      const r = await absorb(ctx.config(), { source: LINK }, noop);
      const h = readHeader(r.text);
      assert.equal(h.title, TITLE, what);
      assert.equal("length" in h, false, what);
      assert.equal("published" in h, false, what);
    });
  }
});

test("absorb-addon-v1 AC-9: a file's title is its base name without the extension; author, length and date are unknown", async () => {
  await flow(async (ctx) => {
    const path = ctx.videoFile();
    ctx.queueUpload();
    ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-a"));
    const r = await absorb(ctx.config(), { source: path }, noop);
    assert.equal(r.note, FILE_NOTE);
    assert.deepEqual(readHeader(r.text), { title: "My clip", file: "My clip.mp4", absorbed: DATE, model: "gemini-a" });
    assert.equal(ctx.youtube.requests.length, 0);
  });
});

test("absorb-addon-v1 AC-10: the absorb request holds prompts/absorb.md as its text, then the video", async () => {
  await flow(async (ctx) => {
    ctx.queueLink();
    ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-a"));
    await absorb(ctx.config(), { source: LINK }, noop);
    const [body] = ctx.sent();
    assert.deepEqual(body.input[0], { type: "text", text: ABSORB_PROMPT });
    assert.equal(body.input.length, 2);
    assert.equal(body.input[1].uri, LINK);
    assert.deepEqual(body.generation_config, { thinking_level: "high" });
  });
});

test("absorb-addon-v1 AC-11: a link of 600 s carries the fps object; of 599 s, of unknown length, and a file carry no processing", async () => {
  const rows = [
    ["600 s", watchOf("PT10M"), { type: "video", uri: LINK, processing: { type: "static", fps: 0.25 } }],
    ["599 s", watchOf("PT9M59S"), { type: "video", uri: LINK }],
    ["unknown", { status: 404, body: "" }, { type: "video", uri: LINK }],
  ];
  for (const [what, watch, item] of rows) {
    await flow(async (ctx) => {
      ctx.queueLink({ watch });
      ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-a"));
      await absorb(ctx.config(), { source: LINK }, noop);
      assert.deepEqual(ctx.sent()[0].input[1], item, what);
    });
  }
  await flow(async (ctx) => {
    ctx.queueUpload();
    ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-a"));
    await absorb(ctx.config(), { source: ctx.videoFile() }, noop);
    assert.deepEqual(ctx.sent()[0].input[1], { type: "video", uri: FILE_URI, mime_type: "video/mp4" });
  });
});

test("absorb-addon-v1 AC-13: an answer with no video token fails at step check, names the model and writes nothing; a video token in another *_tokens_by_modality list passes", async () => {
  await flow(async (ctx) => {
    ctx.queueLink();
    ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-a", BODY, { video: false }));
    const f = await failed(absorb(ctx.config(), { source: LINK }, noop));
    assert.equal(f.step, "check");
    assert.match(f.detail, /gemini-a/);
    assert.match(f.detail, /video/);
    assert.equal(listing(ctx.folder), null);

    // S-19: a video entry of 0 tokens counts nothing.
    ctx.queueLink();
    const zero = answer("gemini-a");
    zero.body.usage.input_tokens_by_modality = [{ modality: "video", tokens: 0 }];
    ctx.gemini.queue("POST", INTERACTIONS, zero);
    assert.equal((await failed(absorb(ctx.config(), { source: LINK }, noop))).step, "check");

    // S-19: the only video entry sits under a key of usage that does not end `_tokens_by_modality`.
    ctx.queueLink();
    const wrongKey = answer("gemini-a", BODY, { video: false });
    wrongKey.body.usage.video_tokens_by_kind = [{ modality: "VIDEO", tokens: 7 }];
    ctx.gemini.queue("POST", INTERACTIONS, wrongKey);
    assert.equal((await failed(absorb(ctx.config(), { source: LINK }, noop))).step, "check");

    ctx.queueLink();
    ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-a", BODY, { list: "cached_tokens_by_modality" }));
    const r = await absorb(ctx.config(), { source: LINK }, noop);
    assert.equal(r.note, NOTE);
  });
});

test("absorb-addon-v1 AC-16 AC-28: a key that Google refuses fails absorb and look at step key, names gemini_api_key and holds no source", async () => {
  const badKey = JSON.parse(readFileSync(new URL("./fixtures/gemini/gemini-400-badkey.json", import.meta.url), "utf8"));
  for (const tool of ["absorb", "look"]) {
    await flow(async (ctx) => {
      if (tool === "absorb") ctx.queueLink();
      ctx.gemini.queue("POST", INTERACTIONS, { status: 400, body: badKey });
      ctx.gemini.queue("GET", "/v1beta/models", { status: 400, body: badKey });
      const call = tool === "absorb" ? absorb(ctx.config(), { source: LINK }, noop) : look(ctx.config(), { source: LINK, from: 1, to: 2 }, noop);
      const f = await failed(call, tool);
      assert.equal(f.step, "key", tool);
      assert.equal(f.source, undefined, tool);
      assert.match(f.text, new RegExp(`^${tool} failed at step key: `), tool);
      assert.match(f.text, /gemini_api_key/, tool);
      assert.ok(!f.text.includes(LINK) && !f.text.includes(ID), `${tool}: no source in ${f.text}`);
      assert.equal(ctx.gemini.requestsFor("POST", INTERACTIONS).length, 1, tool);
    });
  }
});

test("absorb-addon-v1 AC-8: a file of more than one chunk is uploaded, waited for, sent by its URI, and its copy is deleted after the note; the local file is unchanged", async () => {
  await flow(async (ctx) => {
    const path = ctx.videoFile();
    const before = statSync(path);
    ctx.queueUpload({ state: "PROCESSING", polls: ["PROCESSING", "ACTIVE"] });
    ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-a"));
    const r = await absorb(ctx.config(), { source: path }, noop);
    assert.equal(r.note, FILE_NOTE);

    const [start, ...chunks] = ctx.gemini.requestsFor("POST", UPLOAD);
    assert.equal(start.headers["x-goog-upload-protocol"], "resumable");
    assert.equal(start.headers["x-goog-upload-command"], "start");
    assert.equal(start.headers["x-goog-upload-header-content-length"], "10");
    assert.equal(start.headers["x-goog-upload-header-content-type"], "video/mp4");
    assert.equal(start.headers["x-goog-api-key"], KEY);
    assert.deepEqual(JSON.parse(start.body), { file: { display_name: "My clip.mp4" } });
    assert.deepEqual(chunks.map((c) => [c.query.upload_id, c.headers["x-goog-upload-command"], c.headers["x-goog-upload-offset"], c.body]), [
      ["u1", "upload", "0", "0123"],
      ["u1", "upload", "4", "4567"],
      ["u1", "upload, finalize", "8", "89"],
    ]);
    assert.equal(ctx.gemini.requestsFor("GET", `/v1beta/${FILE_NAME}`).length, 2);
    assert.deepEqual(ctx.sent()[0].input[1], { type: "video", uri: FILE_URI, mime_type: "video/mp4" });
    const order = ctx.gemini.requests.map((q) => `${q.method} ${q.path}`);
    assert.deepEqual(order.slice(-2), [`POST ${INTERACTIONS}`, `DELETE /v1beta/${FILE_NAME}`]);

    const after = statSync(path);
    assert.equal(readFileSync(path, "utf8"), "0123456789");
    assert.equal(after.mtimeMs, before.mtimeMs);
    assert.equal(after.size, before.size);
  });
});

test("absorb-addon-v1 AC-8: the uploaded copy is deleted after a failed Gemini call too", async () => {
  await flow(async (ctx) => {
    ctx.queueUpload();
    ctx.gemini.queue("POST", INTERACTIONS, { status: 400, body: { error: { code: "invalid_request", message: "no" } } });
    const f = await failed(absorb(ctx.config(), { source: ctx.videoFile() }, noop));
    assert.equal(f.step, "gemini");
    assert.equal(ctx.gemini.requestsFor("DELETE", `/v1beta/${FILE_NAME}`).length, 1);
  });
});

test("absorb-addon-v1 AC-8: a refused start, the state FAILED, a wait above the limit and an upload address outside the base fail at step upload", async () => {
  const rows = [
    ["a refused start", (ctx) => ctx.gemini.queue("POST", UPLOAD, { status: 400, body: { error: { code: 400, message: "too large" } } }), false, /start answered 400.*too large/],
    ["the state FAILED", (ctx) => ctx.queueUpload({ state: "PROCESSING", polls: ["FAILED"] }), true, /files\/abc123 FAILED/],
    ["a wait above the limit", (ctx) => ctx.queueUpload({ state: "PROCESSING", polls: Array(40).fill("PROCESSING") }), true, /did not report the file files\/abc123 ACTIVE within/],
    ["an address outside the base", (ctx) => ctx.gemini.queue("POST", UPLOAD, { headers: { "x-goog-upload-url": `${ctx.youtube.baseUrl}${UPLOAD}?upload_id=u1` } }), false, /upload address .* is not under/],
  ];
  for (const [what, queue, deletes, why] of rows) {
    await flow(async (ctx) => {
      queue(ctx);
      const path = ctx.videoFile();
      const f = await failed(absorb(ctx.config(), { source: path }, noop));
      assert.equal(f.step, "upload", what);
      assert.match(f.detail, why, what);
      assert.equal(f.source, path, what);
      assert.equal(ctx.gemini.requestsFor("POST", INTERACTIONS).length, 0, what);
      assert.equal(ctx.gemini.requestsFor("DELETE", `/v1beta/${FILE_NAME}`).length, deletes ? 1 : 0, what);
      assert.equal(ctx.youtube.requests.length, 0, what);
      assert.equal(listing(ctx.folder), null, what);
    });
  }
});

test("absorb-addon-v1 AC-8: a chunk that Google refuses, and a file name that is not files/<id>, fail at step upload; no delete goes out and no address is built from the name", async () => {
  const start = (ctx) => ctx.gemini.queue("POST", UPLOAD, { headers: { "x-goog-upload-url": `${ctx.gemini.baseUrl}${UPLOAD}?upload_id=u1` }, body: "" });
  const rows = [
    ["a refused chunk", (ctx) => {
      start(ctx);
      ctx.gemini.queue("POST", UPLOAD, { status: 400, body: { error: { code: 400, message: "chunk refused" } } });
    }, /the chunk at 0 answered 400.*chunk refused/],
    ["a file name outside files/<id>", (ctx) => {
      start(ctx);
      ctx.gemini.queue("POST", UPLOAD, { body: "" });
      ctx.gemini.queue("POST", UPLOAD, { body: "" });
      ctx.gemini.queue("POST", UPLOAD, { body: { file: { name: "files/../../v1beta/models", uri: FILE_URI, state: "ACTIVE" } } });
    }, /names no file/],
  ];
  for (const [what, queue, why] of rows) {
    await flow(async (ctx) => {
      queue(ctx);
      const path = ctx.videoFile();
      const f = await failed(absorb(ctx.config(), { source: path }, noop));
      assert.equal(f.step, "upload", what);
      assert.equal(f.source, path, what);
      assert.match(f.detail, why, what);
      // No name is known, so nothing is deleted and no look goes to an address built from the name.
      assert.deepEqual(ctx.gemini.requests.map((r) => r.method), ctx.gemini.requests.map(() => "POST"), what);
      assert.ok(ctx.gemini.requests.every((r) => r.path === UPLOAD), what);
      assert.equal(ctx.gemini.requestsFor("POST", INTERACTIONS).length, 0, what);
      assert.equal(listing(ctx.folder), null, what);
    });
  }
});

test("absorb-addon-v1 AC-8: a failed delete is one log line and the note stands", async () => {
  await flow(async (ctx) => {
    ctx.queueUpload({ remove: { status: 500, body: "broken" } });
    ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-a"));
    const r = await absorb(ctx.config(), { source: ctx.videoFile() }, noop);
    assert.equal(r.note, FILE_NOTE);
    assert.ok(existsSync(join(ctx.folder, FILE_NOTE)));
    const lines = ctx.logs.filter((l) => l.includes(FILE_NAME));
    assert.equal(lines.length, 1);
    assert.match(lines[0], /not deleted.*500/);
  });
});

test("absorb-addon-v1 AC-23: a body with a fault fails at step check and no file is written", async () => {
  await flow(async (ctx) => {
    mkdirSync(ctx.folder);
    ctx.queueLink();
    ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-a", "## Summary\n\nonly\n"));
    const f = await failed(absorb(ctx.config(), { source: LINK }, noop));
    assert.equal(f.step, "check");
    assert.match(f.detail, /missing heading Points/);
    assert.deepEqual(listing(ctx.folder), []);
  });
});

test("absorb-addon-v1 AC-24: a link whose note is there returns it with no request at all", async () => {
  await flow(async (ctx) => {
    mkdirSync(ctx.folder);
    const text = `---\ntitle: "Old"\nlink: "${LINK}"\nabsorbed: "2026-01-02"\nmodel: "gemini-z"\n---\n\n${BODY}`;
    writeFileSync(join(ctx.folder, `2026-01-02-${ID}.md`), text);
    writeFileSync(join(ctx.folder, `2026-01-01-${ID}.md`), "no header\n");
    const r = await absorb(ctx.config(), { source: `https://m.youtube.com/watch?v=${ID}` }, noop);
    // absorb-addon-v1 AC-26: a kept note returned with no request has an empty list of attempts.
    assert.deepEqual(r, { note: `2026-01-02-${ID}.md`, text, model: "gemini-z", attempts: [] });
    assert.equal(ctx.gemini.requests.length + ctx.youtube.requests.length, 0);
  });
  await flow(async (ctx) => {
    mkdirSync(ctx.folder);
    writeFileSync(join(ctx.folder, `2026-01-01-${ID}.md`), "no header\n");
    const r = await absorb(ctx.config(), { source: LINK }, noop);
    // S-27: a header that names no model gives no model.
    assert.deepEqual(r, { note: `2026-01-01-${ID}.md`, text: "no header\n", attempts: [] });
  });
  await flow(async (ctx) => {
    mkdirSync(ctx.folder);
    writeFileSync(join(ctx.folder, `2026-01-01-${ID}.md`), "no header\n");
    // absorb-addon-v1 AC-35: again false is the call without it: the kept note comes back with no request.
    const r = await absorb(ctx.config(), { source: LINK, again: false }, noop);
    assert.deepEqual(r, { note: `2026-01-01-${ID}.md`, text: "no header\n", attempts: [] });
    assert.equal(ctx.gemini.requests.length + ctx.youtube.requests.length, 0);
  });
});

test("absorb-addon-v1 AC-24: a file whose note name is taken is refused at step source naming the note, with no request", async () => {
  await flow(async (ctx) => {
    mkdirSync(ctx.folder);
    writeFileSync(join(ctx.folder, FILE_NOTE), "other\n");
    const path = ctx.videoFile();
    const f = await failed(absorb(ctx.config(), { source: path }, noop));
    assert.equal(f.step, "source");
    assert.equal(f.source, path);
    assert.ok(f.detail.includes(FILE_NOTE), f.detail);
    assert.equal(ctx.gemini.requests.length + ctx.youtube.requests.length, 0);
  });
});

test("absorb-addon-v1 AC-25: a name taken during the call: a link's call returns the note in place, a file's call fails at step write", async () => {
  const inPlace = `---\ntitle: "There"\nlink: "${LINK}"\nabsorbed: "${DATE}"\nmodel: "gemini-q"\n---\n\n${BODY}`;
  const takeDuring = (ctx, name) => () => {
    mkdirSync(ctx.folder, { recursive: true });
    writeFileSync(join(ctx.folder, name), inPlace);
    return answer("gemini-a");
  };
  await flow(async (ctx) => {
    ctx.queueLink();
    ctx.gemini.queue("POST", INTERACTIONS, takeDuring(ctx, NOTE));
    const r = await absorb(ctx.config(), { source: LINK }, noop);
    // absorb-addon-v1 AC-26: the note in place comes back with the attempts that this call made (S-32).
    assert.deepEqual(r, { note: NOTE, text: inPlace, model: "gemini-q", attempts: [{ model: "gemini-a", result: "answered", seconds: 0 }] });
    assert.deepEqual(listing(ctx.folder), [NOTE]);
  });
  await flow(async (ctx) => {
    ctx.queueUpload();
    ctx.gemini.queue("POST", INTERACTIONS, takeDuring(ctx, FILE_NOTE));
    const path = ctx.videoFile();
    const f = await failed(absorb(ctx.config(), { source: path }, noop));
    assert.equal(f.step, "write");
    assert.equal(f.source, path);
    assert.ok(f.detail.includes(ctx.folder), f.detail);
    assert.equal(readFileSync(join(ctx.folder, FILE_NOTE), "utf8"), inPlace);
    assert.deepEqual(listing(ctx.folder), [FILE_NOTE]);
  });
});

test("absorb-addon-v1 AC-25: a name taken during the call by a symbolic link or by another video's note fails at step write and shows no text of it", async () => {
  const SECRET = "SECRET-TEXT-OUTSIDE-THE-NOTES-FOLDER";
  const other = `---\ntitle: "Other"\nlink: "https://www.youtube.com/watch?v=f2fmtdltb_4"\nabsorbed: "${DATE}"\nmodel: "gemini-q"\n---\n\nOTHER-VIDEO-BODY\n`;
  const rows = [
    ...(CAN_SYMLINK ? [["a symbolic link to a file outside the folder", (ctx) => {
      const outside = join(ctx.home, "outside.md");
      // The file outside names this very link, so only the symbolic link itself can refuse it.
      writeFileSync(outside, `---\ntitle: "Out"\nlink: "${LINK}"\nabsorbed: "${DATE}"\nmodel: "gemini-q"\n---\n\n${SECRET}\n`);
      symlinkSync(outside, join(ctx.folder, NOTE));
    }]] : []),
    ["a regular file whose header names another link", (ctx) => writeFileSync(join(ctx.folder, NOTE), other)],
  ];
  for (const [what, plant] of rows) {
    await flow(async (ctx) => {
      ctx.queueLink();
      ctx.gemini.queue("POST", INTERACTIONS, () => {
        mkdirSync(ctx.folder, { recursive: true });
        plant(ctx);
        return answer("gemini-a");
      });
      const f = await failed(absorb(ctx.config(), { source: LINK }, noop));
      assert.equal(f.step, "write", what);
      assert.equal(f.source, LINK, what);
      assert.ok(f.detail.includes(NOTE), `${what}: ${f.detail}`);
      assert.ok(f.detail.includes(ctx.folder), `${what}: ${f.detail}`);
      assert.match(f.detail, /taken by something that is not the note of this link/, what);
      assert.ok(!f.text.includes(SECRET) && !f.text.includes("OTHER-VIDEO-BODY"), `${what}: ${f.text}`);
    });
  }
});

test("absorb-addon-v1 AC-25: after a failed step the notes folder holds no file of the call", async () => {
  const rows = [
    ["gemini", (ctx) => ctx.gemini.queue("POST", INTERACTIONS, { status: 400, body: "" })],
    ["check", (ctx) => ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-a", "# Title\n"))],
  ];
  for (const [step, queue] of rows) {
    await flow(async (ctx) => {
      mkdirSync(ctx.folder);
      writeFileSync(join(ctx.folder, "2026-01-01-keep.md"), "kept\n");
      ctx.queueLink();
      queue(ctx);
      const f = await failed(absorb(ctx.config(), { source: LINK }, noop));
      assert.equal(f.step, step);
      assert.deepEqual(listing(ctx.folder), ["2026-01-01-keep.md"], step);
    });
  }
});

test("absorb-addon-v1 AC-26: the result holds the note's name, its text, the model that answered after an earlier one failed, and the record of each attempt in the order made; project goes to the header as given", async () => {
  const secret = "the provider says something private";
  await flow(async (ctx) => {
    ctx.queueLink();
    ctx.gemini.queue("POST", INTERACTIONS, { status: 503, body: { error: { code: "service_unavailable", message: secret } } });
    ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-b"));
    const r = await absorb(ctx.config(), { source: LINK, project: " my project " }, noop);
    // AC-26 as changed 20/12/2026: the busy name above the answering one gives a notice as well.
    assert.deepEqual(Object.keys(r).sort(), ["attempts", "model", "note", "notice", "text"]);
    // The clock of a flow stands still, so each attempt has 0 seconds; a record holds no text of the provider.
    assert.deepEqual(r.attempts, [
      { model: "gemini-a", result: "busy", seconds: 0 },
      { model: "gemini-b", result: "answered", seconds: 0 },
    ]);
    assert.ok(!JSON.stringify(r).includes(secret));
    assert.equal(r.note, NOTE);
    assert.equal(r.model, "gemini-b");
    assert.equal(r.text, readFileSync(join(ctx.folder, NOTE), "utf8"));
    assert.equal(readHeader(r.text).project, " my project ");
    assert.equal(readHeader(r.text).model, "gemini-b");
    assert.ok(r.text.endsWith(BODY));
    assert.deepEqual(ctx.sent().map((b) => b.model), ["gemini-a", "gemini-b"]);
  });
});

test("absorb-addon-v1 AC-28: each failure names its source, its step and one line", async () => {
  const bad = "https://example.org/watch?v=x";
  const rows = [
    ["source", (ctx) => ({ source: bad })],
    ["upload", (ctx) => { ctx.gemini.queue("POST", UPLOAD, { status: 403, body: "no\nmore" }); return { source: ctx.videoFile() }; }],
    ["gemini", (ctx) => { ctx.queueLink(); ctx.gemini.queue("POST", INTERACTIONS, { status: 400, body: "line one\nline two" }); return { source: LINK }; }],
    ["check", (ctx) => { ctx.queueLink(); ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-a", "nothing")); return { source: LINK }; }],
    ["write", (ctx) => { writeFileSync(ctx.folder, "a file"); return { source: LINK }; }],
  ];
  for (const [step, prepare] of rows) {
    await flow(async (ctx) => {
      const args = prepare(ctx);
      const f = await failed(absorb(ctx.config(), args, noop));
      assert.equal(f.step, step);
      assert.ok(f.text.startsWith(`absorb failed at step ${step} for ${args.source}: `), f.text);
      assert.doesNotMatch(f.text, /[\r\n]/);
      if (step === "write") assert.ok(f.detail.includes(ctx.folder), f.detail);
    });
  }
});

test("absorb-addon-v1 AC-29: every model at its daily limit gives the message, and the notes folder is unchanged", async () => {
  await flow(async (ctx) => {
    mkdirSync(ctx.folder);
    writeFileSync(join(ctx.folder, "2026-01-01-keep.md"), "kept\n");
    ctx.queueLink();
    ctx.gemini.queue("POST", INTERACTIONS, daily());
    ctx.gemini.queue("POST", INTERACTIONS, daily());
    const f = await failed(absorb(ctx.config(), { source: LINK }, noop));
    assert.equal(f.step, "gemini");
    assert.match(f.text, /every model failed: gemini-a: the daily count is spent \(Google: .*per day.*\); gemini-b: the daily count is spent/);
    assert.match(f.text, /Try again after \d{4}-\d\d-\d\d \d\d:\d\d local time\.$/);
    assert.deepEqual(listing(ctx.folder), ["2026-01-01-keep.md"]);
  });
});

test("absorb-addon-v1 AC-17: a first call runs the model check, then its attempt, and the state file is written", async () => {
  await flow(
    async (ctx) => {
      ctx.queueLink();
      ctx.gemini.queue("GET", "/v1beta/models", { body: { models: [{ name: "models/gemini-x", supportedGenerationMethods: ["generateContent"] }] } });
      ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-x", "PELICAN", { video: false }));
      ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-x"));
      const r = await absorb(ctx.config(), { source: LINK }, noop);
      assert.equal(r.model, "gemini-x");
      const [check, call] = ctx.sent();
      assert.equal(check.input[1].mime_type, "video/mp4");
      assert.equal(typeof check.input[1].data, "string");
      assert.equal(call.input[1].uri, LINK);
      const state = readState(ctx.statePath);
      assert.equal(state.checked_at, NOW.toISOString());
      assert.deepEqual(state.best, ["gemini-x"]);
      assert.equal(state.verdicts["gemini-x"].verdict, "usable");
    },
    { state: null },
  );
});

test("absorb-addon-v1 S-22: a state file that cannot be read fails absorb at step gemini and names the file", async () => {
  await flow(
    async (ctx) => {
      mkdirSync(join(ctx.statePath, ".."));
      writeFileSync(ctx.statePath, "{ not json");
      ctx.queueLink();
      const f = await failed(absorb(ctx.config(), { source: LINK }, noop));
      assert.equal(f.step, "gemini");
      assert.equal(f.source, LINK);
      assert.ok(f.detail.includes("state.json"), f.detail);
      assert.equal(ctx.gemini.requests.length, 0);
    },
    { state: null },
  );
});

test("absorb-addon-v1 AC-30: over an absorb of a link, an absorb of a file and a look, every request went to one of the two bases", async () => {
  await flow(async (ctx) => {
    ctx.queueLink();
    ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-a"));
    await absorb(ctx.config(), { source: LINK }, noop);
    ctx.queueUpload();
    ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-a"));
    await absorb(ctx.config(), { source: ctx.videoFile() }, noop);
    ctx.youtube.queue("GET", "/watch", { body: WATCH });
    ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-a", "A screen."));
    await look(ctx.config(), { source: LINK }, noop);
    assert.deepEqual(ctx.youtube.requests.map((q) => `${q.method} ${q.path}`), ["GET /oembed", "GET /watch", "GET /watch"]);
    assert.deepEqual(ctx.gemini.requests.map((q) => `${q.method} ${q.path}`), [
      `POST ${INTERACTIONS}`,
      `POST ${UPLOAD}`, `POST ${UPLOAD}`, `POST ${UPLOAD}`, `POST ${UPLOAD}`,
      `POST ${INTERACTIONS}`,
      `DELETE /v1beta/${FILE_NAME}`,
      `POST ${INTERACTIONS}`,
    ]);
    for (const q of [...ctx.gemini.requests, ...ctx.youtube.requests]) assert.doesNotMatch(q.body, /safety/i);
  });
});

test("absorb-addon-v1 S-14: a notes folder whose path is a file fails at step write before any request", async () => {
  await flow(async (ctx) => {
    writeFileSync(ctx.folder, "a file");
    const f = await failed(absorb(ctx.config(), { source: LINK }, noop));
    assert.equal(f.step, "write");
    assert.ok(f.detail.includes(ctx.folder), f.detail);
    assert.equal(ctx.gemini.requests.length + ctx.youtube.requests.length, 0);
  });
});

test("absorb-addon-v1 S-12: a notes folder setting that is not absolute fails absorb at step write before any request, naming the setting", async () => {
  await flow(async (ctx) => {
    const config = ctx.config({ notesFolder: null, notesFolderError: 'the setting notes_folder must be an absolute path, got "rel"' });
    const f = await failed(absorb(config, { source: LINK }, noop));
    assert.equal(f.step, "write");
    assert.match(f.detail, /notes_folder/);
    assert.equal(ctx.gemini.requests.length + ctx.youtube.requests.length, 0);
  });
});

// AC-35: three names in the best order, the plenty order their reverse, so that an order that read plenty_first shows.
const THREE = { state: freshState({ best: ["gemini-a", "gemini-b", "gemini-c"], plenty: ["gemini-c", "gemini-b", "gemini-a"] }) };
const KEPT = `2026-01-02-${ID}.md`;
const keptText = (model) => `---\ntitle: "Old"\nlink: "${LINK}"\nabsorbed: "2026-01-02"\n${model === undefined ? "" : `model: "${model}"\n`}---\n\nOLD BODY\n`;
const busy = () => ({ status: 503, body: { error: { code: "service_unavailable", message: "x" } } });
const keep = (ctx, text) => {
  mkdirSync(ctx.folder);
  writeFileSync(join(ctx.folder, KEPT), text);
};

test("absorb-addon-v1 AC-35: again on a link whose note of another date is kept asks only the names above its model; the new note stands under the kept file name with a new header, and no second file", async () => {
  await flow(async (ctx) => {
    keep(ctx, keptText("gemini-c"));
    ctx.queueLink();
    ctx.gemini.queue("POST", INTERACTIONS, busy());
    ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-b"));
    const r = await absorb(ctx.config({ plentyFirst: true }), { source: LINK, project: "p", again: true }, noop);
    assert.deepEqual(ctx.sent().map((b) => b.model), ["gemini-a", "gemini-b"]);
    assert.equal(r.note, KEPT);
    assert.equal(r.model, "gemini-b");
    assert.equal(r.text, readFileSync(join(ctx.folder, KEPT), "utf8"));
    assert.deepEqual(readHeader(r.text), {
      title: TITLE, link: LINK, author: "freeCodeCamp.org", published: "2024-07-25", absorbed: DATE, length: "3218 s", model: "gemini-b", project: "p",
    });
    assert.ok(r.text.endsWith(BODY));
    assert.deepEqual(listing(ctx.folder), [KEPT]);
  }, THREE);
});

test("absorb-addon-v1 AC-35: a note written again keeps the kept note's project when the call gives none, and a project of the call wins", async () => {
  const keptWith = (project) => `---\ntitle: "Old"\nlink: "${LINK}"\nabsorbed: "2026-01-02"\nmodel: "gemini-b"\n${project === undefined ? "" : `project: "${project}"\n`}---\n\nOLD BODY\n`;
  const rows = [
    ["a kept project and none in the call", "old", {}, "old"],
    ["a project in the call", "old", { project: "new" }, "new"],
    ["none on either side", undefined, {}, undefined],
  ];
  for (const [what, keptProject, args, project] of rows) {
    await flow(async (ctx) => {
      keep(ctx, keptWith(keptProject));
      ctx.queueLink();
      ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-a"));
      const r = await absorb(ctx.config(), { source: LINK, again: true, ...args }, noop);
      assert.equal(readHeader(r.text).project, project, what);
      assert.equal(readFileSync(join(ctx.folder, KEPT), "utf8"), r.text, what);
    }, THREE);
  }
});

test("absorb-addon-v1 AC-35: a failed again leaves the notes folder as it was, the kept note byte for byte", async () => {
  const before = keptText("gemini-c");
  const rows = [
    ["every model above failed, the kept note's model and the names below it not asked", (ctx) => {
      ctx.gemini.queue("POST", INTERACTIONS, busy());
      ctx.gemini.queue("POST", INTERACTIONS, busy());
    }, "gemini", ["gemini-a", "gemini-b"]],
    ["an answer with no video token", (ctx) => ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-a", BODY, { video: false })), "check", ["gemini-a"]],
    ["a body with a fault", (ctx) => ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-a", "# Title\n")), "check", ["gemini-a"]],
    ["a failed replace", (ctx) => ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-a")), "write", ["gemini-a"], true],
  ];
  for (const [what, queue, step, asked, blocked] of rows) {
    await flow(async (ctx) => {
      keep(ctx, before);
      ctx.queueLink();
      queue(ctx);
      const unblock = blocked ? blockReplace(ctx.folder, KEPT) : () => {};
      const f = await failed(absorb(ctx.config(), { source: LINK, again: true }, noop)).finally(unblock);
      assert.equal(f.step, step, what);
      assert.equal(f.source, LINK, what);
      assert.deepEqual(ctx.sent().map((b) => b.model), asked, what);
      assert.ok(f.detail.endsWith(` The kept note ${KEPT} stays.`), `${what}: ${f.detail}`);
      assert.deepEqual(listing(ctx.folder), [KEPT], what);
      assert.equal(readFileSync(join(ctx.folder, KEPT), "utf8"), before, what);
    }, THREE);
  }
});

test("absorb-addon-v1 AC-35: again on a note by the first name of the best order fails at step gemini with no attempt, and the folder is as it was", async () => {
  await flow(async (ctx) => {
    const before = keptText("gemini-a");
    keep(ctx, before);
    ctx.queueLink();
    const f = await failed(absorb(ctx.config(), { source: LINK, again: true }, noop));
    assert.equal(f.step, "gemini");
    assert.equal(f.source, LINK);
    assert.equal(f.detail, `gemini-a wrote the kept note and stands first in the best order: no better model can write it again. To have it written again, delete the note's file. The kept note ${KEPT} stays.`);
    assert.deepEqual(ctx.sent(), []);
    assert.deepEqual(listing(ctx.folder), [KEPT]);
    assert.equal(readFileSync(join(ctx.folder, KEPT), "utf8"), before);
  }, THREE);
});

test("absorb-addon-v1 AC-35: a kept note whose header cannot be read, names no model, or names one outside the best order gets the whole best order", async () => {
  const rows = [
    ["a header that cannot be read", "no header\n"],
    ["a header with no model", keptText(undefined)],
    ["a model outside the best order", keptText("gemini-z")],
  ];
  for (const [what, text] of rows) {
    await flow(async (ctx) => {
      keep(ctx, text);
      ctx.queueLink();
      ctx.gemini.queue("POST", INTERACTIONS, busy());
      ctx.gemini.queue("POST", INTERACTIONS, busy());
      ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-c"));
      const r = await absorb(ctx.config(), { source: LINK, again: true }, noop);
      assert.deepEqual(ctx.sent().map((b) => b.model), ["gemini-a", "gemini-b", "gemini-c"], what);
      assert.equal(r.note, KEPT, what);
      assert.equal(readHeader(readFileSync(join(ctx.folder, KEPT), "utf8")).model, "gemini-c", what);
      assert.deepEqual(listing(ctx.folder), [KEPT], what);
    }, THREE);
  }
});

test("absorb-addon-v1 AC-35: again with no kept note writes a new note under today's name, through the whole best order with plenty_first on", async () => {
  await flow(async (ctx) => {
    ctx.queueLink();
    ctx.gemini.queue("POST", INTERACTIONS, busy());
    ctx.gemini.queue("POST", INTERACTIONS, busy());
    ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-c"));
    const r = await absorb(ctx.config({ plentyFirst: true }), { source: LINK, again: true }, noop);
    assert.deepEqual(ctx.sent().map((b) => b.model), ["gemini-a", "gemini-b", "gemini-c"]);
    assert.equal(r.note, NOTE);
    assert.equal(r.text, readFileSync(join(ctx.folder, NOTE), "utf8"));
    assert.deepEqual(listing(ctx.folder), [NOTE]);
  }, THREE);
});

test("absorb-addon-v1 AC-35: again with a file is refused at step source with no request and no upload", async () => {
  await flow(async (ctx) => {
    const path = ctx.videoFile();
    const f = await failed(absorb(ctx.config(), { source: path, again: true }, noop));
    assert.equal(f.step, "source");
    assert.equal(f.source, path);
    assert.equal(f.detail, "again works on a link only");
    assert.equal(ctx.gemini.requests.length + ctx.youtube.requests.length, 0);
    assert.equal(listing(ctx.folder), null);
  });
});

test("absorb-addon-v1 AC-35: again with model plenty is refused at step source with no request; model best passes", async () => {
  await flow(async (ctx) => {
    keep(ctx, keptText("gemini-b"));
    const f = await failed(absorb(ctx.config(), { source: LINK, again: true, model: "plenty" }, noop));
    assert.equal(f.step, "source");
    assert.equal(f.source, LINK);
    assert.equal(f.detail, "again goes through the best order: leave out model, or give best");
    assert.equal(ctx.gemini.requests.length + ctx.youtube.requests.length, 0);
    assert.equal(readFileSync(join(ctx.folder, KEPT), "utf8"), keptText("gemini-b"));

    ctx.queueLink();
    ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-a"));
    const r = await absorb(ctx.config({ plentyFirst: true }), { source: LINK, again: true, model: "best" }, noop);
    assert.deepEqual(ctx.sent().map((b) => b.model), ["gemini-a"]);
    assert.equal(r.note, KEPT);
    assert.equal(readHeader(r.text).absorbed, DATE);
  }, THREE);
});

// The reasons that give a notice, one row each: the test of noticeText in gemini.test.js. Here: the notice of a call,
// read against the stored `best` order, and the calls that hold none.
test("absorb-addon-v1 AC-26: the notice of a call names the busy names above the answering one in best, and only when this call wrote a link's note", async () => {
  const LINE = "gemini-c wrote this note. Did not answer: gemini-a (busy), gemini-b (busy). To ask again later, call absorb with again: true.";
  const rows = [
    ["two busy names above", {}, [busy(), busy(), answer("gemini-c")], LINE],
    ["the first attempt answering", {}, [answer("gemini-a")], null],
    ["the plenty order with failed names below", { model: "plenty" }, [busy(), busy(), answer("gemini-a")], null],
  ];
  for (const [what, args, answers, notice] of rows) {
    await flow(async (ctx) => {
      ctx.queueLink();
      for (const a of answers) ctx.gemini.queue("POST", INTERACTIONS, a);
      const r = await absorb(ctx.config(), { source: LINK, ...args }, noop);
      assert.equal(r.note, NOTE, what);
      if (notice === null) assert.equal("notice" in r, false, what);
      else assert.equal(r.notice, notice, what);
    }, THREE);
  }
  // A file's note holds no notice.
  await flow(async (ctx) => {
    ctx.queueUpload();
    for (const a of [busy(), busy(), answer("gemini-c")]) ctx.gemini.queue("POST", INTERACTIONS, a);
    const r = await absorb(ctx.config(), { source: ctx.videoFile() }, noop);
    assert.equal(r.note, FILE_NOTE);
    assert.equal("notice" in r, false, "a file");
  }, THREE);
  // The note put in place during the call (AC-25) was not written by this call: no notice.
  await flow(async (ctx) => {
    const inPlace = `---\ntitle: "There"\nlink: "${LINK}"\nabsorbed: "${DATE}"\nmodel: "gemini-q"\n---\n\n${BODY}`;
    ctx.queueLink();
    ctx.gemini.queue("POST", INTERACTIONS, busy());
    ctx.gemini.queue("POST", INTERACTIONS, busy());
    ctx.gemini.queue("POST", INTERACTIONS, () => {
      mkdirSync(ctx.folder, { recursive: true });
      writeFileSync(join(ctx.folder, NOTE), inPlace);
      return answer("gemini-c");
    });
    const r = await absorb(ctx.config(), { source: LINK }, noop);
    assert.equal(r.text, inPlace);
    assert.equal("notice" in r, false, "the note in place");
  }, THREE);
});
