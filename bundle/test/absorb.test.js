import { test } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { absorb } from "../server/absorb.js";
import { look } from "../server/look.js";
import { Failure, failureText } from "../server/failure.js";
import { readHeader } from "../server/note.js";
import { localDate } from "../server/util.js";
import { readState } from "../server/state.js";
import {
  ABSORB_PROMPT,
  BODY,
  FILE_NAME,
  FILE_URI,
  ID,
  INTERACTIONS,
  KEY,
  LINK,
  NOW,
  UPLOAD,
  WATCH,
  answer,
  flow,
  freshState,
} from "./flow.js";
import { CAN_SYMLINK, blockReplace, withFs } from "./platform.js";

const DATE = localDate(NOW);
const NOTE = `${DATE}-${ID}.md`;
const FILE_NOTE = `${DATE}-My-clip.md`;
const TITLE = "System Design Concepts Course and Interview Prep";
const noop = () => {};

const watchOf = (duration) => ({
  body: `<meta itemprop="duration" content="${duration}"><meta itemprop="datePublished" content="2024-07-25T06:36:47-07:00">`,
});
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

test("with no key, absorb and look fail at step key first; the text says how to get a key and where to set it", async () => {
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

test("a minutes_per_model out of its range fails absorb and look before any request; the text says where to set it", async () => {
  await flow(async (ctx) => {
    const config = ctx.config({ minutesPerModelError: "the setting minutes_per_model is wrong" });
    for (const [tool, call] of [
      ["absorb", absorb(config, { source: LINK }, noop)],
      ["look", look(config, { source: LINK }, noop)],
    ]) {
      const f = await failed(call, tool);
      assert.equal(f.step, "gemini", tool);
      assert.match(
        f.text,
        /the setting minutes_per_model is wrong\. .*Claude Code.*Configure.*desktop app.*Extensions/,
        tool,
      );
    }
    assert.equal(ctx.gemini.requests.length + ctx.youtube.requests.length, 0);
  });
});

test("over one failed and one good call, the key's value is in no result and no log line", async () => {
  await flow(async (ctx) => {
    ctx.queueLink();
    ctx.gemini.queue("POST", INTERACTIONS, {
      status: 400,
      body: { error: { code: "invalid_request", message: `bad key ${KEY} given` } },
    });
    const f = await failed(absorb(ctx.config(), { source: LINK }, noop));
    assert.equal(f.step, "gemini");
    ctx.queueLink();
    ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-a", `${BODY}\nKey ${KEY}\n`));
    const good = await absorb(ctx.config(), { source: LINK }, noop);
    for (const text of [f.text, f.detail, JSON.stringify(good.model), good.file_name, ...ctx.logs]) {
      assert.ok(!text.includes(KEY), text);
    }
    assert.ok(ctx.logs.length > 0);
  });
});

test("the title and the author come from oEmbed, the length and the date from the watch page", async () => {
  await flow(async (ctx) => {
    ctx.queueLink();
    ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-a"));
    const r = await absorb(ctx.config(), { source: LINK }, noop);
    assert.deepEqual(readHeader(r.text), {
      title: TITLE,
      link: LINK,
      author: "freeCodeCamp.org",
      published: "2024-07-25",
      absorbed: DATE,
      length: "3218 s",
      model: "gemini-a",
    });
    const [oembed] = ctx.youtube.requestsFor("GET", "/oembed");
    assert.deepEqual(oembed.query, { url: LINK, format: "json" });
    const [watch] = ctx.youtube.requestsFor("GET", "/watch");
    assert.deepEqual(watch.query, { v: ID });
  });
});

test("an oEmbed answer that gives no title fails at step source naming the link, with no Gemini request", async () => {
  const rows = [
    ["no title", { body: { author_name: "someone", title: "  " } }],
    ["404", { status: 404, body: "Not Found" }],
    ["401", { status: 401, body: "Unauthorized" }],
    ["a broken body", { body: '{"title": ' }],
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

test("a watch page without the tags, and one that answers 404, give a note with no length and no published", async () => {
  for (const [what, watch] of [
    ["no tags", { body: "<html><body>a page</body></html>" }],
    ["404", { status: 404, body: WATCH }],
  ]) {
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

test("a file's note is written before the copy at Google is deleted", async () => {
  await flow(async (ctx) => {
    let there = null;
    const remove = () => {
      there = existsSync(join(ctx.folder, FILE_NOTE));
      return { body: {} };
    };
    ctx.queueUpload({ remove });
    ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-a"));
    await absorb(ctx.config(), { source: ctx.videoFile() }, noop);
    assert.equal(there, true);
  });
});

test("a file named by its extension alone keeps that name as the title", async () => {
  await flow(async (ctx) => {
    ctx.queueUpload();
    ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-a"));
    const r = await absorb(ctx.config(), { source: ctx.videoFile(" .mp4") }, noop);
    assert.equal(readHeader(r.text).title, " .mp4");
  });
});

test("a file's title is its base name without the extension; author and date are unknown", async () => {
  await flow(async (ctx) => {
    const path = ctx.videoFile();
    ctx.queueUpload();
    ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-a"));
    const r = await absorb(ctx.config(), { source: path }, noop);
    assert.equal(r.file_name, FILE_NOTE);
    assert.deepEqual(readHeader(r.text), { title: "My clip", file: "My clip.mp4", absorbed: DATE, model: "gemini-a" });
    assert.equal(ctx.youtube.requests.length, 0);
  });
});

test("the absorb request holds prompts/absorb.md as its text, then the video", async () => {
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

test("a link of 600 s carries the fps object; of 599 s and of unknown length carry no processing", async () => {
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
});

test("a file goes at high resolution, one of 600 s with the fps object too; its note gives the length that Google reports", async () => {
  const item = { type: "video", uri: FILE_URI, mime_type: "video/mp4", resolution: "high" };
  const rows = [
    ["600 s, known at once", { duration: "600s" }, "600 s", { ...item, processing: { type: "static", fps: 0.25 } }],
    ["599 s, known after a wait", { state: "PROCESSING", polls: ["ACTIVE"], duration: "599.200s" }, "599 s", item],
    ["no length", {}, undefined, item],
    ["a length in another form", { duration: "PT10M" }, undefined, item],
  ];
  for (const [what, upload, length, expected] of rows) {
    await flow(async (ctx) => {
      ctx.queueUpload(upload);
      ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-a"));
      const r = await absorb(ctx.config(), { source: ctx.videoFile() }, noop);
      assert.deepEqual(ctx.sent()[0].input[1], expected, what);
      assert.equal(readHeader(r.text).length, length, what);
    });
  }
});

test("an answer with no video token in any *_tokens_by_modality list fails at step check; nothing is written", async () => {
  await flow(async (ctx) => {
    ctx.queueLink();
    ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-a", BODY, { video: false }));
    const f = await failed(absorb(ctx.config(), { source: LINK }, noop));
    assert.equal(f.step, "check");
    assert.equal(listing(ctx.folder), null);

    // A video entry of 0 tokens does not count.
    ctx.queueLink();
    const zero = answer("gemini-a");
    zero.body.usage.input_tokens_by_modality = [{ modality: "video", tokens: 0 }];
    ctx.gemini.queue("POST", INTERACTIONS, zero);
    assert.equal((await failed(absorb(ctx.config(), { source: LINK }, noop))).step, "check");

    // The only video entry is under a key of usage that does not end `_tokens_by_modality`.
    ctx.queueLink();
    const wrongKey = answer("gemini-a", BODY, { video: false });
    wrongKey.body.usage.video_tokens_by_kind = [{ modality: "VIDEO", tokens: 7 }];
    ctx.gemini.queue("POST", INTERACTIONS, wrongKey);
    assert.equal((await failed(absorb(ctx.config(), { source: LINK }, noop))).step, "check");

    ctx.queueLink();
    ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-a", BODY, { list: "cached_tokens_by_modality" }));
    const r = await absorb(ctx.config(), { source: LINK }, noop);
    assert.equal(r.file_name, NOTE);
  });
});

test("a key that Google refuses fails absorb and look at step key, names gemini_api_key and holds no source", async () => {
  const badKey = JSON.parse(readFileSync(new URL("./fixtures/gemini/gemini-400-badkey.json", import.meta.url), "utf8"));
  for (const tool of ["absorb", "look"]) {
    await flow(async (ctx) => {
      if (tool === "absorb") ctx.queueLink();
      ctx.gemini.queue("POST", INTERACTIONS, { status: 400, body: badKey });
      ctx.gemini.queue("GET", "/v1beta/models", { status: 400, body: badKey });
      const call =
        tool === "absorb"
          ? absorb(ctx.config(), { source: LINK }, noop)
          : look(ctx.config(), { source: LINK, from: 1, to: 2 }, noop);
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

test("a file is uploaded in chunks, waited for, sent by its URI, then deleted at Google; the local file stays", async () => {
  await flow(async (ctx) => {
    const path = ctx.videoFile();
    const before = statSync(path);
    ctx.queueUpload({ state: "PROCESSING", polls: ["PROCESSING", "ACTIVE"] });
    ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-a"));
    const r = await absorb(ctx.config(), { source: path }, noop);
    assert.equal(r.file_name, FILE_NOTE);

    const [start, ...chunks] = ctx.gemini.requestsFor("POST", UPLOAD);
    assert.equal(start.headers["x-goog-upload-protocol"], "resumable");
    assert.equal(start.headers["x-goog-upload-command"], "start");
    assert.equal(start.headers["x-goog-upload-header-content-length"], "10");
    assert.equal(start.headers["x-goog-upload-header-content-type"], "video/mp4");
    assert.equal(start.headers["x-goog-api-key"], KEY);
    assert.deepEqual(JSON.parse(start.body), { file: { display_name: "My clip.mp4" } });
    assert.deepEqual(
      chunks.map((c) => [
        c.query.upload_id,
        c.headers["x-goog-upload-command"],
        c.headers["x-goog-upload-offset"],
        c.body,
      ]),
      [
        ["u1", "upload", "0", "0123"],
        ["u1", "upload", "4", "4567"],
        ["u1", "upload, finalize", "8", "89"],
      ],
    );
    assert.equal(ctx.gemini.requestsFor("GET", `/v1beta/${FILE_NAME}`).length, 2);
    assert.deepEqual(ctx.sent()[0].input[1], {
      type: "video",
      uri: FILE_URI,
      mime_type: "video/mp4",
      resolution: "high",
    });
    const order = ctx.gemini.requests.map((q) => `${q.method} ${q.path}`);
    assert.deepEqual(order.slice(-2), [`POST ${INTERACTIONS}`, `DELETE /v1beta/${FILE_NAME}`]);

    const after = statSync(path);
    assert.equal(readFileSync(path, "utf8"), "0123456789");
    assert.equal(after.mtimeMs, before.mtimeMs);
    assert.equal(after.size, before.size);
  });
});

test("a cancel at any step stops the call: no request but the delete follows, and no note is written", async () => {
  const cancelled = (ctx) => {
    const controller = new AbortController();
    const at = (method, path, answer) =>
      ctx.gemini.queue(method, path, () => {
        controller.abort();
        return { delayMs: 200, ...answer };
      });
    return { at, config: ctx.config({ signal: controller.signal }), controller };
  };
  // Each row queues the answers and gives the requests that the server may get.
  const uploaded = { body: { file: { name: FILE_NAME, uri: FILE_URI, state: "ACTIVE" } } };
  const start = (ctx) => ({ headers: { "x-goog-upload-url": `${ctx.gemini.baseUrl}${UPLOAD}?upload_id=u1` } });
  const rows = [
    ["at the start of the upload", (ctx, at) => at("POST", UPLOAD, start(ctx)), 1, 0],
    [
      "at a chunk",
      (ctx, at) => {
        ctx.gemini.queue("POST", UPLOAD, start(ctx));
        at("POST", UPLOAD, {});
      },
      2,
      0,
    ],
    [
      // Google has the whole file by then, and only its answer gives the name to delete.
      "at the last chunk",
      (ctx, at) => {
        ctx.gemini.queue("POST", UPLOAD, start(ctx));
        ctx.gemini.queue("POST", UPLOAD, {});
        ctx.gemini.queue("POST", UPLOAD, {});
        at("POST", UPLOAD, uploaded);
      },
      4,
      1,
    ],
    [
      "at the wait for the file",
      (ctx, at) => {
        ctx.queueUpload({ state: "PROCESSING", remove: null });
        at("GET", `/v1beta/${FILE_NAME}`, { body: { state: "ACTIVE", uri: FILE_URI } });
      },
      4,
      1,
    ],
  ];
  for (const [what, queue, uploads, deletes] of rows) {
    await flow(async (ctx) => {
      const { at, config } = cancelled(ctx);
      queue(ctx, at);
      ctx.gemini.queue("DELETE", `/v1beta/${FILE_NAME}`, { body: {} });
      await assert.rejects(absorb(config, { source: ctx.videoFile() }, noop), undefined, what);
      assert.equal(ctx.gemini.requestsFor("POST", UPLOAD).length, uploads, what);
      assert.equal(ctx.gemini.requestsFor("DELETE", `/v1beta/${FILE_NAME}`).length, deletes, what);
      assert.equal(ctx.sent().length, 0, what);
      assert.equal(listing(ctx.folder), null, what);
    });
  }
  // The answer is there, and the note is not written yet.
  await flow(async (ctx) => {
    const { config, controller } = cancelled(ctx);
    ctx.queueLink();
    ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-a"));
    const log = (text) => text.startsWith("attempt ") && controller.abort();
    await assert.rejects(absorb({ ...config, log }, { source: LINK }, noop));
    assert.equal(listing(ctx.folder), null);
  });
});

test("the uploaded copy is deleted after a failed Gemini call too", async () => {
  await flow(async (ctx) => {
    ctx.queueUpload();
    ctx.gemini.queue("POST", INTERACTIONS, {
      status: 400,
      body: { error: { code: "invalid_request", message: "no" } },
    });
    const f = await failed(absorb(ctx.config(), { source: ctx.videoFile() }, noop));
    assert.equal(f.step, "gemini");
    assert.equal(ctx.gemini.requestsFor("DELETE", `/v1beta/${FILE_NAME}`).length, 1);
  });
});

test("a refused start, the state FAILED, a wait above the limit, a file with no address and an upload address outside the base fail at step upload", async () => {
  const rows = [
    [
      "a refused start",
      (ctx) => ctx.gemini.queue("POST", UPLOAD, { status: 400, body: { error: { code: 400, message: "too large" } } }),
      false,
      /start answered 400.*too large/,
    ],
    [
      "the state FAILED",
      (ctx) => ctx.queueUpload({ state: "PROCESSING", polls: ["FAILED"] }),
      true,
      /files\/abc123 FAILED/,
    ],
    [
      "a wait above the limit",
      (ctx) => ctx.queueUpload({ state: "PROCESSING", polls: Array(40).fill("PROCESSING") }),
      true,
      /did not report the file files\/abc123 ACTIVE within/,
    ],
    ["a file with no address", (ctx) => ctx.queueUpload({ uri: null }), true, /the file files\/abc123 has no address/],
    [
      "an address outside the base",
      (ctx) =>
        ctx.gemini.queue("POST", UPLOAD, {
          headers: { "x-goog-upload-url": `${ctx.youtube.baseUrl}${UPLOAD}?upload_id=u1` },
        }),
      false,
      /upload address .* is not under/,
    ],
  ];
  for (const [what, queue, deletes, why] of rows) {
    await flow(async (ctx) => {
      queue(ctx);
      const path = ctx.videoFile();
      const config = ctx.config();
      if (what === "a wait above the limit") config.limits.activeWaitMs = 300;
      const f = await failed(absorb(config, { source: path }, noop));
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

test("a file whose address comes only with the state ACTIVE is absorbed", async () => {
  await flow(async (ctx) => {
    ctx.queueUpload({ uri: null, state: "PROCESSING", polls: ["ACTIVE"] });
    ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-a"));
    await absorb(ctx.config(), { source: ctx.videoFile() }, noop);
    assert.equal(ctx.sent()[0].input[1].uri, FILE_URI);
  });
});

test("a refused chunk and a file name that is not files/<id> fail at step upload, and no delete goes out", async () => {
  const start = (ctx) =>
    ctx.gemini.queue("POST", UPLOAD, {
      headers: { "x-goog-upload-url": `${ctx.gemini.baseUrl}${UPLOAD}?upload_id=u1` },
      body: "",
    });
  const rows = [
    [
      "a refused chunk",
      (ctx) => {
        start(ctx);
        ctx.gemini.queue("POST", UPLOAD, { status: 400, body: { error: { code: 400, message: "chunk refused" } } });
      },
      /the chunk at 0 answered 400.*chunk refused/,
    ],
    [
      "a file name that goes on after files/<id>",
      (ctx) => {
        start(ctx);
        ctx.gemini.queue("POST", UPLOAD, { body: "" });
        ctx.gemini.queue("POST", UPLOAD, { body: "" });
        ctx.gemini.queue("POST", UPLOAD, {
          body: { file: { name: "files/abc/../../models", uri: FILE_URI, state: "ACTIVE" } },
        });
      },
      /names no file/,
    ],
    [
      "a file name outside files/<id>",
      (ctx) => {
        start(ctx);
        ctx.gemini.queue("POST", UPLOAD, { body: "" });
        ctx.gemini.queue("POST", UPLOAD, { body: "" });
        ctx.gemini.queue("POST", UPLOAD, {
          body: { file: { name: "files/../../v1beta/models", uri: FILE_URI, state: "ACTIVE" } },
        });
      },
      /names no file/,
    ],
  ];
  for (const [what, queue, why] of rows) {
    await flow(async (ctx) => {
      queue(ctx);
      const path = ctx.videoFile();
      const f = await failed(absorb(ctx.config(), { source: path }, noop));
      assert.equal(f.step, "upload", what);
      assert.equal(f.source, path, what);
      assert.match(f.detail, why, what);
      // With no valid name, no address may be built from it: neither to delete the file nor to read its state.
      assert.deepEqual(
        ctx.gemini.requests.map((r) => r.method),
        ctx.gemini.requests.map(() => "POST"),
        what,
      );
      assert.ok(
        ctx.gemini.requests.every((r) => r.path === UPLOAD),
        what,
      );
      assert.equal(ctx.gemini.requestsFor("POST", INTERACTIONS).length, 0, what);
      assert.equal(listing(ctx.folder), null, what);
    });
  }
});

test("a video file that goes away or is locked after its check fails at step upload, naming the file and the reason", async () => {
  const locked = () => Object.assign(new Error("resource busy or locked"), { code: "EBUSY" });
  const start = (ctx, during = () => {}) =>
    ctx.gemini.queue("POST", UPLOAD, () => {
      during();
      return { headers: { "x-goog-upload-url": `${ctx.gemini.baseUrl}${UPLOAD}?upload_id=u1` } };
    });
  const rows = [
    [
      "removed before the upload",
      "ENOENT",
      0,
      (ctx, path, call) =>
        withFs(
          "stat",
          (stat) => (p) => {
            if (p === path) rmSync(path);
            return stat(p);
          },
          call,
        ),
    ],
    [
      "removed while the start request is open",
      "ENOENT",
      1,
      (ctx, path, call) => {
        start(ctx, () => rmSync(path));
        return call();
      },
    ],
    [
      "locked when it is read",
      "EBUSY",
      1,
      (ctx, path, call) => {
        start(ctx);
        return withFs(
          "open",
          (open) =>
            async (...args) => {
              const handle = await open(...args);
              if (args[0] === path)
                handle.read = async () => {
                  throw locked();
                };
              return handle;
            },
          call,
        );
      },
    ],
  ];
  for (const [what, code, requests, run] of rows) {
    await flow(async (ctx) => {
      const path = ctx.videoFile();
      const f = await failed(run(ctx, path, () => absorb(ctx.config(), { source: path }, noop)));
      assert.equal(f.step, "upload", what);
      assert.equal(f.source, path, what);
      assert.equal(f.detail, `the upload to Google failed: the file cannot be read (${code}): ${path}`, what);
      assert.equal(ctx.gemini.requests.length, requests, what);
      assert.equal(listing(ctx.folder), null, what);
    });
  }
});

test("a failed delete is one log line and the note stands", async () => {
  await flow(async (ctx) => {
    ctx.queueUpload({ remove: { status: 500, body: "broken" } });
    ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-a"));
    const r = await absorb(ctx.config(), { source: ctx.videoFile() }, noop);
    assert.equal(r.file_name, FILE_NOTE);
    assert.ok(existsSync(join(ctx.folder, FILE_NOTE)));
    const lines = ctx.logs.filter((l) => l.includes(FILE_NAME));
    assert.equal(lines.length, 1);
    assert.match(lines[0], /not deleted.*500/);
  });
});

test("a link whose note is there returns it with no request at all", async () => {
  await flow(async (ctx) => {
    mkdirSync(ctx.folder);
    const text = `---\ntitle: "Old"\nlink: "${LINK}"\nabsorbed: "2026-01-02"\nmodel: "gemini-z"\n---\n\n${BODY}`;
    writeFileSync(join(ctx.folder, `2026-01-02-${ID}.md`), text);
    writeFileSync(join(ctx.folder, `2026-01-01-${ID}.md`), "no header\n");
    const r = await absorb(ctx.config(), { source: `https://m.youtube.com/watch?v=${ID}` }, noop);
    assert.deepEqual(r, { file_name: `2026-01-02-${ID}.md`, text, model: "gemini-z", attempts: [] });
    assert.equal(ctx.gemini.requests.length + ctx.youtube.requests.length, 0);
  });
  await flow(async (ctx) => {
    mkdirSync(ctx.folder);
    writeFileSync(join(ctx.folder, `2026-01-01-${ID}.md`), "no header\n");
    const r = await absorb(ctx.config(), { source: LINK }, noop);
    // The header names no model, so the result has none.
    assert.deepEqual(r, { file_name: `2026-01-01-${ID}.md`, text: "no header\n", attempts: [] });
  });
  await flow(async (ctx) => {
    mkdirSync(ctx.folder);
    writeFileSync(join(ctx.folder, `2026-01-01-${ID}.md`), "no header\n");
    const r = await absorb(ctx.config(), { source: LINK, again: false }, noop);
    assert.deepEqual(r, { file_name: `2026-01-01-${ID}.md`, text: "no header\n", attempts: [] });
    assert.equal(ctx.gemini.requests.length + ctx.youtube.requests.length, 0);
  });
});

test("a file whose note name is taken is refused at step source naming the note, with no request", async () => {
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

test("a name taken during the call: a link's call returns the note in place, a file's call fails at step write", async () => {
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
    // The note is another call's, but the attempts are those of this call.
    assert.deepEqual(r, {
      file_name: NOTE,
      text: inPlace,
      model: "gemini-q",
      attempts: [{ model: "gemini-a", result: "answered", seconds: 0 }],
    });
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

test("a name taken during the call by a symbolic link or by another video's note fails at step write and shows no text of it", async () => {
  const SECRET = "SECRET-TEXT-OUTSIDE-THE-NOTES-FOLDER";
  const other = `---\ntitle: "Other"\nlink: "https://www.youtube.com/watch?v=f2fmtdltb_4"\nabsorbed: "${DATE}"\nmodel: "gemini-q"\n---\n\nOTHER-VIDEO-BODY\n`;
  const rows = [
    ...(CAN_SYMLINK
      ? [
          [
            "a symbolic link to a file outside the folder",
            (ctx) => {
              const outside = join(ctx.home, "outside.md");
              // The file outside names this very link, so only the symbolic link itself can refuse it.
              writeFileSync(
                outside,
                `---\ntitle: "Out"\nlink: "${LINK}"\nabsorbed: "${DATE}"\nmodel: "gemini-q"\n---\n\n${SECRET}\n`,
              );
              symlinkSync(outside, join(ctx.folder, NOTE));
            },
          ],
        ]
      : []),
    ["a folder", (ctx) => mkdirSync(join(ctx.folder, NOTE))],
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

test("after a failed step the notes folder holds no file of the call", async () => {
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

test("the result holds the note, the model that answered and each attempt; project goes to the header as given", async () => {
  const secret = "the provider says something private";
  await flow(async (ctx) => {
    ctx.queueLink();
    ctx.gemini.queue("POST", INTERACTIONS, {
      status: 503,
      body: { error: { code: "service_unavailable", message: secret } },
    });
    ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-b"));
    const r = await absorb(ctx.config(), { source: LINK, project: " my project " }, noop);
    assert.deepEqual(Object.keys(r).sort(), ["attempts", "file_name", "model", "notice", "text"]);
    // The clock of the test stands still, so each attempt has 0 seconds.
    assert.deepEqual(r.attempts, [
      { model: "gemini-a", result: "busy", seconds: 0 },
      { model: "gemini-b", result: "answered", seconds: 0 },
    ]);
    assert.ok(!JSON.stringify(r).includes(secret));
    assert.equal(r.file_name, NOTE);
    assert.equal(r.model, "gemini-b");
    assert.equal(r.text, readFileSync(join(ctx.folder, NOTE), "utf8"));
    assert.equal(readHeader(r.text).project, " my project ");
    assert.equal(readHeader(r.text).model, "gemini-b");
    assert.ok(r.text.endsWith(BODY));
    assert.deepEqual(
      ctx.sent().map((b) => b.model),
      ["gemini-a", "gemini-b"],
    );
  });
});

test("each failure names its source, its step and one line", async () => {
  const bad = "https://example.org/watch?v=x";
  const rows = [
    ["source", (ctx) => ({ source: bad })],
    [
      "upload",
      (ctx) => {
        ctx.gemini.queue("POST", UPLOAD, { status: 403, body: "no\nmore" });
        return { source: ctx.videoFile() };
      },
    ],
    [
      "gemini",
      (ctx) => {
        ctx.queueLink();
        ctx.gemini.queue("POST", INTERACTIONS, { status: 400, body: "line one\nline two" });
        return { source: LINK };
      },
    ],
    [
      "check",
      (ctx) => {
        ctx.queueLink();
        ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-a", "nothing"));
        return { source: LINK };
      },
    ],
    [
      "write",
      (ctx) => {
        writeFileSync(ctx.folder, "a file");
        return { source: LINK };
      },
    ],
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

test("every model at its daily limit gives the message, and the notes folder is unchanged", async () => {
  await flow(async (ctx) => {
    mkdirSync(ctx.folder);
    writeFileSync(join(ctx.folder, "2026-01-01-keep.md"), "kept\n");
    ctx.queueLink();
    ctx.gemini.queue("POST", INTERACTIONS, daily());
    ctx.gemini.queue("POST", INTERACTIONS, daily());
    const f = await failed(absorb(ctx.config(), { source: LINK }, noop));
    assert.equal(f.step, "gemini");
    assert.match(
      f.text,
      /every model failed: gemini-a: the daily count is spent \(Google: .*per day.*\); gemini-b: the daily count is spent/,
    );
    assert.match(f.text, /Try again after \d{4}-\d\d-\d\d \d\d:\d\d local time\.$/);
    assert.deepEqual(listing(ctx.folder), ["2026-01-01-keep.md"]);
  });
});

test("a first call runs the model check, then its attempt, and the state file is written", async () => {
  await flow(
    async (ctx) => {
      ctx.queueLink();
      ctx.gemini.queue("GET", "/v1beta/models", {
        body: { models: [{ name: "models/gemini-x", supportedGenerationMethods: ["generateContent"] }] },
      });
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

test("absorb of a link, absorb of a file and look send requests only to the Gemini and YouTube base URLs", async () => {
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
    assert.deepEqual(
      ctx.youtube.requests.map((q) => `${q.method} ${q.path}`),
      ["GET /oembed", "GET /watch", "GET /watch"],
    );
    assert.deepEqual(
      ctx.gemini.requests.map((q) => `${q.method} ${q.path}`),
      [
        `POST ${INTERACTIONS}`,
        `POST ${UPLOAD}`,
        `POST ${UPLOAD}`,
        `POST ${UPLOAD}`,
        `POST ${UPLOAD}`,
        `POST ${INTERACTIONS}`,
        `DELETE /v1beta/${FILE_NAME}`,
        `POST ${INTERACTIONS}`,
      ],
    );
    for (const q of [...ctx.gemini.requests, ...ctx.youtube.requests]) assert.doesNotMatch(q.body, /safety/i);
  });
});

test("a notes folder that cannot take a note fails at step write before any request, and nothing is made", async () => {
  const rows = [
    ["a path that is a file", (ctx) => writeFileSync(ctx.folder, "a file"), () => ({}), /notes is not a folder/],
    [
      "a drive that is not connected",
      () => {},
      (ctx) => ({ notesFolder: join(ctx.home, "no-drive", "notes") }),
      /the folder above it does not exist/,
    ],
    [
      // A detail is cut at 200 characters, and the path must not push out what the user must do.
      "a drive with a long path",
      () => {},
      (ctx) => ({ notesFolder: join(ctx.home, "d".repeat(200), "notes") }),
      /change the setting notes_folder\. Missing: /,
    ],
    [
      "a setting that is not absolute",
      () => {},
      () => ({ notesFolder: null, notesFolderError: "the setting notes_folder must be an absolute path" }),
      /notes_folder/,
    ],
  ];
  for (const [what, prepare, settings, why] of rows) {
    await flow(async (ctx) => {
      prepare(ctx);
      const before = readdirSync(ctx.home);
      const f = await failed(absorb(ctx.config(settings(ctx)), { source: LINK }, noop));
      assert.equal(f.step, "write", what);
      assert.match(f.detail, why, what);
      assert.equal(ctx.gemini.requests.length + ctx.youtube.requests.length, 0, what);
      assert.deepEqual(readdirSync(ctx.home), before, what);
    });
  }
});

// The plenty order is the reverse of best, so a call that wrongly takes the plenty order shows.
const THREE = {
  state: freshState({ best: ["gemini-a", "gemini-b", "gemini-c"], plenty: ["gemini-c", "gemini-b", "gemini-a"] }),
};
const SAVED = `2026-01-02-${ID}.md`;
const savedText = (model) =>
  `---\ntitle: "Old"\nlink: "${LINK}"\nabsorbed: "2026-01-02"\n${model === undefined ? "" : `model: "${model}"\n`}---\n\nOLD BODY\n`;
const busy = () => ({ status: 503, body: { error: { code: "service_unavailable", message: "x" } } });
const save = (ctx, text) => {
  mkdirSync(ctx.folder);
  writeFileSync(join(ctx.folder, SAVED), text);
};

test("again asks only the models above the saved note's model and replaces that note under its own file name", async () => {
  await flow(async (ctx) => {
    save(ctx, savedText("gemini-c"));
    ctx.queueLink();
    ctx.gemini.queue("POST", INTERACTIONS, busy());
    ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-b"));
    const r = await absorb(ctx.config({ plentyFirst: true }), { source: LINK, project: "p", again: true }, noop);
    assert.deepEqual(
      ctx.sent().map((b) => b.model),
      ["gemini-a", "gemini-b"],
    );
    assert.equal(r.file_name, SAVED);
    assert.equal(r.model, "gemini-b");
    assert.match(r.notice, /^gemini-b wrote this note\. Did not answer: gemini-a \(busy\)/);
    assert.equal(r.text, readFileSync(join(ctx.folder, SAVED), "utf8"));
    assert.deepEqual(readHeader(r.text), {
      title: TITLE,
      link: LINK,
      author: "freeCodeCamp.org",
      published: "2024-07-25",
      absorbed: DATE,
      length: "3218 s",
      model: "gemini-b",
      project: "p",
    });
    assert.ok(r.text.endsWith(BODY));
    assert.deepEqual(listing(ctx.folder), [SAVED]);
  }, THREE);
});

test("the project is that of the call, else that of the note written again, else that of the session's folder", async () => {
  const savedWith = (project) =>
    `---\ntitle: "Old"\nlink: "${LINK}"\nabsorbed: "2026-01-02"\nmodel: "gemini-b"\n${project === undefined ? "" : `project: "${project}"\n`}---\n\nOLD BODY\n`;
  const rows = [
    ["a saved project and none in the call", "old", {}, "old"],
    ["a project in the call", "old", { project: "new" }, "new"],
    ["the session's folder alone", undefined, {}, "folder"],
  ];
  for (const [what, savedProject, args, project] of rows) {
    await flow(async (ctx) => {
      save(ctx, savedWith(savedProject));
      ctx.queueLink();
      ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-a"));
      const r = await absorb(ctx.config({ project: "folder" }), { source: LINK, again: true, ...args }, noop);
      assert.equal(readHeader(r.text).project, project, what);
      assert.equal(readFileSync(join(ctx.folder, SAVED), "utf8"), r.text, what);
    }, THREE);
  }
  for (const [args, project] of [
    [{}, "folder"],
    [{ project: "new" }, "new"],
  ]) {
    await flow(async (ctx) => {
      ctx.queueLink();
      ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-a"));
      const r = await absorb(ctx.config({ project: "folder" }), { source: LINK, ...args }, noop);
      assert.equal(readHeader(r.text).project, project, "a new note");
    });
  }
});

test("a failed again leaves the notes folder as it was, the saved note byte for byte", async () => {
  const before = savedText("gemini-c");
  const rows = [
    [
      "every better model failed",
      (ctx) => {
        ctx.gemini.queue("POST", INTERACTIONS, busy());
        ctx.gemini.queue("POST", INTERACTIONS, busy());
      },
      "gemini",
      ["gemini-a", "gemini-b"],
    ],
    [
      "an answer with no video token",
      (ctx) => ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-a", BODY, { video: false })),
      "check",
      ["gemini-a"],
    ],
    [
      "a body with a fault",
      (ctx) => ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-a", "# Title\n")),
      "check",
      ["gemini-a"],
    ],
    [
      "a failed replace",
      (ctx) => ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-a")),
      "write",
      ["gemini-a"],
      true,
    ],
  ];
  for (const [what, queue, step, asked, blocked] of rows) {
    await flow(async (ctx) => {
      save(ctx, before);
      ctx.queueLink();
      queue(ctx);
      const unblock = blocked ? blockReplace(ctx.folder, SAVED) : () => {};
      const f = await failed(absorb(ctx.config(), { source: LINK, again: true }, noop)).finally(unblock);
      assert.equal(f.step, step, what);
      assert.equal(f.source, LINK, what);
      assert.deepEqual(
        ctx.sent().map((b) => b.model),
        asked,
        what,
      );
      assert.ok(f.detail.endsWith(` The saved note ${SAVED} stays.`), `${what}: ${f.detail}`);
      assert.deepEqual(listing(ctx.folder), [SAVED], what);
      assert.equal(readFileSync(join(ctx.folder, SAVED), "utf8"), before, what);
    }, THREE);
  }
});

test("again on a saved note that cannot be read, and with a refused key, names the saved note too", async () => {
  await flow(async (ctx) => {
    save(ctx, savedText("gemini-c"));
    const held = () => async () => {
      throw Object.assign(new Error("in use"), { code: "EBUSY" });
    };
    const unread = await failed(
      withFs("readFile", held, () => absorb(ctx.config(), { source: LINK, again: true }, noop)),
    );
    assert.equal(unread.step, "write");
    assert.equal(
      unread.detail,
      `the note ${SAVED} in the notes folder ${ctx.folder} cannot be read: EBUSY. The saved note ${SAVED} stays.`,
    );
    assert.equal(ctx.gemini.requests.length + ctx.youtube.requests.length, 0);

    const badKey = JSON.parse(
      readFileSync(new URL("./fixtures/gemini/gemini-400-badkey.json", import.meta.url), "utf8"),
    );
    ctx.queueLink();
    ctx.gemini.queue("POST", INTERACTIONS, { status: 400, body: badKey });
    ctx.gemini.queue("GET", "/v1beta/models", { status: 400, body: badKey });
    const refused = await failed(absorb(ctx.config(), { source: LINK, again: true }, noop));
    assert.equal(refused.step, "key");
    assert.equal(refused.source, undefined);
    assert.ok(refused.detail.endsWith(`. The saved note ${SAVED} stays.`), refused.detail);
  }, THREE);
});

test("again on a note by the best model fails at step gemini with no attempt and leaves the folder as it was", async () => {
  await flow(async (ctx) => {
    const before = savedText("gemini-a");
    save(ctx, before);
    ctx.queueLink();
    const f = await failed(absorb(ctx.config(), { source: LINK, again: true }, noop));
    assert.equal(f.step, "gemini");
    assert.equal(f.source, LINK);
    assert.equal(
      f.detail,
      `gemini-a wrote the saved note and stands first in the best order: no better model can write it again. To have it written again, delete the note's file. The saved note ${SAVED} stays.`,
    );
    assert.deepEqual(ctx.sent(), []);
    assert.deepEqual(listing(ctx.folder), [SAVED]);
    assert.equal(readFileSync(join(ctx.folder, SAVED), "utf8"), before);
  }, THREE);
});

test("again asks the whole best order when the saved note's model is unknown or not in that order", async () => {
  const rows = [
    ["a header that cannot be read", "no header\n"],
    ["a header with no model", savedText(undefined)],
    ["a model outside the best order", savedText("gemini-z")],
  ];
  for (const [what, text] of rows) {
    await flow(async (ctx) => {
      save(ctx, text);
      ctx.queueLink();
      ctx.gemini.queue("POST", INTERACTIONS, busy());
      ctx.gemini.queue("POST", INTERACTIONS, busy());
      ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-c"));
      const r = await absorb(ctx.config(), { source: LINK, again: true }, noop);
      assert.deepEqual(
        ctx.sent().map((b) => b.model),
        ["gemini-a", "gemini-b", "gemini-c"],
        what,
      );
      assert.equal(r.file_name, SAVED, what);
      assert.equal(readHeader(readFileSync(join(ctx.folder, SAVED), "utf8")).model, "gemini-c", what);
      assert.deepEqual(listing(ctx.folder), [SAVED], what);
    }, THREE);
  }
});

test("again with no saved note writes a new note under today's name, through the whole best order with plenty_first on", async () => {
  await flow(async (ctx) => {
    ctx.queueLink();
    ctx.gemini.queue("POST", INTERACTIONS, busy());
    ctx.gemini.queue("POST", INTERACTIONS, busy());
    ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-c"));
    const r = await absorb(ctx.config({ plentyFirst: true }), { source: LINK, again: true }, noop);
    assert.deepEqual(
      ctx.sent().map((b) => b.model),
      ["gemini-a", "gemini-b", "gemini-c"],
    );
    assert.equal(r.file_name, NOTE);
    assert.equal(r.text, readFileSync(join(ctx.folder, NOTE), "utf8"));
    assert.deepEqual(listing(ctx.folder), [NOTE]);
  }, THREE);
});

const SAVED_FILE = "2026-01-02-My-clip.md";
const savedOfFile = ({ file = "My clip.mp4", length = "36 s", model = "gemini-c" } = {}) =>
  `---\ntitle: "My clip"\nfile: "${file}"\nabsorbed: "2026-01-02"\n${length === null ? "" : `length: "${length}"\n`}model: "${model}"\nproject: "old"\n---\n\nOLD BODY\n`;
const plantNotes = (ctx, notes) => {
  mkdirSync(ctx.folder);
  for (const [name, text] of Object.entries(notes)) writeFileSync(join(ctx.folder, name), text);
};

test("again on a file replaces the newest note of that file when the length of the video is the same", async () => {
  await flow(async (ctx) => {
    const older = savedOfFile({ model: "gemini-b" });
    plantNotes(ctx, { "2026-01-01-My-clip.md": older, [SAVED_FILE]: savedOfFile() });
    ctx.queueUpload({ duration: "36.2s" });
    ctx.gemini.queue("POST", INTERACTIONS, busy());
    ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-b"));
    const r = await absorb(ctx.config(), { source: ctx.videoFile(), again: true }, noop);
    assert.deepEqual(
      ctx.sent().map((b) => b.model),
      ["gemini-a", "gemini-b"],
    );
    assert.equal(r.file_name, SAVED_FILE);
    assert.equal(r.text, readFileSync(join(ctx.folder, SAVED_FILE), "utf8"));
    assert.deepEqual(readHeader(r.text), {
      title: "My clip",
      file: "My clip.mp4",
      absorbed: DATE,
      length: "36 s",
      model: "gemini-b",
      project: "old",
    });
    assert.deepEqual(listing(ctx.folder), ["2026-01-01-My-clip.md", SAVED_FILE]);
    assert.equal(readFileSync(join(ctx.folder, "2026-01-01-My-clip.md"), "utf8"), older);
    assert.equal(ctx.gemini.requestsFor("DELETE", `/v1beta/${FILE_NAME}`).length, 1);
  }, THREE);
});

test("again on a file whose video can be another one than the saved note's asks no model, and the note stays", async () => {
  const rows = [
    ["another length", savedOfFile(), "37s", "36 s", "37 s"],
    ["a saved note with no length", savedOfFile({ length: null }), "36s", "unknown length", "36 s"],
    ["Google gives no length", savedOfFile(), undefined, "36 s", "unknown length"],
    ["no length on either side", savedOfFile({ length: null }), undefined, "unknown length", "unknown length"],
  ];
  for (const [what, before, duration, noteLength, fileLength] of rows) {
    await flow(async (ctx) => {
      plantNotes(ctx, { [SAVED_FILE]: before });
      ctx.queueUpload({ duration });
      const path = ctx.videoFile();
      const f = await failed(absorb(ctx.config(), { source: path, again: true }, noop));
      assert.equal(f.step, "source", what);
      assert.equal(f.source, path, what);
      assert.equal(
        f.detail,
        `this file can be another video than the saved note's: the note's has ${noteLength}, this one ${fileLength}. To have a new note all the same, delete the note's file. The saved note ${SAVED_FILE} stays.`,
        what,
      );
      assert.deepEqual(ctx.sent(), [], what);
      assert.equal(ctx.gemini.requestsFor("DELETE", `/v1beta/${FILE_NAME}`).length, 1, what);
      assert.equal(readFileSync(join(ctx.folder, SAVED_FILE), "utf8"), before, what);
    }, THREE);
  }
});

test("again on a file finds the note that an earlier version saved under dashes, and keeps its name", async () => {
  await flow(async (ctx) => {
    const old = "2026-12-01-------.md";
    mkdirSync(ctx.folder);
    writeFileSync(
      join(ctx.folder, old),
      '---\ntitle: "Лекция"\nfile: "Лекция.mp4"\nabsorbed: "2026-12-01"\nlength: "12 s"\nmodel: "gemini-b"\n---\n\nOLD\n',
    );
    ctx.queueUpload({ duration: "12s" });
    ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-a"));
    const r = await absorb(ctx.config(), { source: ctx.videoFile("Лекция.mp4"), again: true }, noop);
    assert.equal(r.file_name, old);
    assert.deepEqual(listing(ctx.folder), [old]);
  });
});

test("again on a file with no saved note of that very file writes a new note and leaves the others", async () => {
  await flow(async (ctx) => {
    // The first name is cleaned to the same note name; the second has no header.
    const others = { [SAVED_FILE]: savedOfFile({ file: "My-clip.mp4" }), "2026-01-01-My-clip.md": "no header\n" };
    plantNotes(ctx, others);
    ctx.queueUpload({ duration: "36s" });
    ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-a"));
    const r = await absorb(ctx.config(), { source: ctx.videoFile(), again: true }, noop);
    assert.equal(r.file_name, FILE_NOTE);
    assert.deepEqual(listing(ctx.folder), ["2026-01-01-My-clip.md", SAVED_FILE, FILE_NOTE]);
    for (const [name, text] of Object.entries(others))
      assert.equal(readFileSync(join(ctx.folder, name), "utf8"), text, name);
  }, THREE);
});

test("a call that no model can answer is refused before the video is uploaded", async () => {
  await flow(async (ctx) => {
    plantNotes(ctx, { [SAVED_FILE]: savedOfFile({ model: "gemini-a" }) });
    const f = await failed(absorb(ctx.config(), { source: ctx.videoFile(), again: true }, noop));
    assert.equal(f.step, "gemini");
    assert.match(f.detail, /^gemini-a wrote the saved note and stands first in the best order/);
    writeFileSync(ctx.statePath, "{ not json");
    const unread = await failed(look(ctx.config(), { source: ctx.videoFile() }, noop), "look");
    assert.equal(unread.step, "gemini");
    assert.match(unread.detail, /state\.json/);
    assert.equal(ctx.gemini.requests.length, 0);
  }, THREE);
});

test("a failure after an answer says which model answered, and which failed before it with their reasons", async () => {
  const rows = [
    [
      "a body with a fault",
      () => answer("gemini-c", "# Title\n"),
      "check",
      "the answer is not a note: title heading at line 1",
    ],
    [
      "an answer with no video token",
      () => answer("gemini-c", BODY, { video: false }),
      "check",
      "the answer counts no video token: the model did not see the video",
    ],
    [
      "a name taken during the call",
      (ctx) => () => {
        plantNotes(ctx, { [NOTE]: "another note\n" });
        return answer("gemini-c");
      },
      "write",
      "is taken by something that is not the note of this link",
    ],
  ];
  for (const [what, last, step, fault] of rows) {
    await flow(async (ctx) => {
      ctx.queueLink();
      ctx.gemini.queue("POST", INTERACTIONS, daily());
      ctx.gemini.queue("POST", INTERACTIONS, busy());
      const queued = last(ctx);
      ctx.gemini.queue("POST", INTERACTIONS, queued);
      const f = await failed(absorb(ctx.config(), { source: LINK }, noop));
      assert.equal(f.step, step, what);
      const end = `${fault}. The answer came from gemini-c, after gemini-a (the daily count is spent), gemini-b (busy).`;
      assert.ok(f.detail.endsWith(end), `${what}: ${f.detail}`);
    }, THREE);
  }
  await flow(async (ctx) => {
    ctx.queueLink();
    ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-a", "# Title\n"));
    const f = await failed(absorb(ctx.config(), { source: LINK }, noop));
    assert.equal(f.detail, "the answer is not a note: title heading at line 1. The answer came from gemini-a.");
  }, THREE);
});

test("again with order plenty is refused at step source with no request; order best passes", async () => {
  await flow(async (ctx) => {
    save(ctx, savedText("gemini-b"));
    const f = await failed(absorb(ctx.config(), { source: LINK, again: true, order: "plenty" }, noop));
    assert.equal(f.step, "source");
    assert.equal(f.source, LINK);
    assert.equal(f.detail, "again goes through the best order: leave out order, or give best");
    assert.equal(ctx.gemini.requests.length + ctx.youtube.requests.length, 0);
    assert.equal(readFileSync(join(ctx.folder, SAVED), "utf8"), savedText("gemini-b"));

    ctx.queueLink();
    ctx.gemini.queue("POST", INTERACTIONS, answer("gemini-a"));
    const r = await absorb(ctx.config({ plentyFirst: true }), { source: LINK, again: true, order: "best" }, noop);
    assert.deepEqual(
      ctx.sent().map((b) => b.model),
      ["gemini-a"],
    );
    assert.equal(r.file_name, SAVED);
    assert.equal(readHeader(r.text).absorbed, DATE);
  }, THREE);
});

// gemini.test.js tests which reasons give a notice.
test("notice names the better models that were busy, and only when this call wrote the note", async () => {
  const LINE =
    "gemini-c wrote this note. Did not answer: gemini-a (busy), gemini-b (busy). To ask again later, call absorb with again: true.";
  const rows = [
    ["two busy names above", {}, [busy(), busy(), answer("gemini-c")], LINE],
    ["the first attempt answering", {}, [answer("gemini-a")], null],
    ["the plenty order with failed names below", { order: "plenty" }, [busy(), busy(), answer("gemini-a")], null],
  ];
  for (const [what, args, answers, notice] of rows) {
    await flow(async (ctx) => {
      ctx.queueLink();
      for (const a of answers) ctx.gemini.queue("POST", INTERACTIONS, a);
      const r = await absorb(ctx.config(), { source: LINK, ...args }, noop);
      assert.equal(r.file_name, NOTE, what);
      if (notice === null) assert.equal("notice" in r, false, what);
      else assert.equal(r.notice, notice, what);
    }, THREE);
  }
  await flow(async (ctx) => {
    ctx.queueUpload();
    for (const a of [busy(), busy(), answer("gemini-c")]) ctx.gemini.queue("POST", INTERACTIONS, a);
    const r = await absorb(ctx.config(), { source: ctx.videoFile() }, noop);
    assert.equal(r.file_name, FILE_NOTE);
    assert.equal(r.notice, LINE, "a file");
  }, THREE);
  // Another process wrote the note during the call: no notice.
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
