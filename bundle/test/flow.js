// The setup of a test that runs a whole call: a fake Gemini, a fake YouTube, a temporary home with a fresh state file,
// a notes folder that does not exist yet, and a configuration with short limits whose log lines are captured.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startFakeServer } from "./fake-server.js";
import { firstState, writeState } from "../server/state.js";

export const KEY = "AIzaFakeKeyForTheFlows0123456789";
export const NOW = new Date("2026-12-20T10:00:00.000Z");
export const ID = "F2FmTdLtb_4";
export const LINK = `https://www.youtube.com/watch?v=${ID}`;
export const INTERACTIONS = "/v1beta/interactions";
export const UPLOAD = "/upload/v1beta/files";
export const FILE_NAME = "files/abc123";
export const FILE_URI = "https://generativelanguage.googleapis.com/v1beta/files/abc123";

const fixture = (name) => readFileSync(new URL(`./fixtures/youtube/${name}`, import.meta.url), "utf8");
export const OEMBED = fixture("oembed-F2FmTdLtb_4.json");
export const WATCH = fixture("watch-F2FmTdLtb_4.html");
export const ABSORB_PROMPT = readFileSync(new URL("../prompts/absorb.md", import.meta.url), "utf8");
export const LOOK_PROMPT = readFileSync(new URL("../prompts/look.md", import.meta.url), "utf8");

export const BODY =
  "## Summary\n\nIt teaches.\n\n## Points\n\n- one\n\n## Names\n\n- none\n\n## Unclear\n\n- none\n\n## Exact text\n\n- none\n";

// A completed answer; `video` false counts no video token, `list` names the usage key that holds the video entry.
export function answer(model, text = BODY, { video = true, list = "input_tokens_by_modality" } = {}) {
  const usage = {
    total_input_tokens: 10,
    total_output_tokens: 2,
    total_thought_tokens: 3,
    input_tokens_by_modality: [{ modality: "text", tokens: 3 }],
  };
  if (video) usage[list] = [...(usage[list] ?? []), { modality: "video", tokens: 7 }];
  return {
    body: { status: "completed", model, steps: [{ type: "model_output", content: [{ type: "text", text }] }], usage },
  };
}

export function freshState(extra = {}) {
  return {
    ...firstState(),
    checked_at: NOW.toISOString(),
    best: ["gemini-a", "gemini-b"],
    plenty: ["gemini-b", "gemini-a"],
    ranked: true,
    ...extra,
  };
}

// Runs `fn(ctx)`, then stops both servers and removes the temporary home, also when `fn` fails.
export async function flow(fn, { state = freshState() } = {}) {
  const gemini = await startFakeServer();
  const youtube = await startFakeServer();
  const home = mkdtempSync(join(tmpdir(), "vidnote-flow-"));
  const statePath = join(home, ".vidnote", "state.json");
  if (state !== null) await writeState(statePath, state);
  const logs = [];
  const folder = join(home, "notes");
  const ctx = {
    gemini,
    youtube,
    home,
    folder,
    statePath,
    logs,
    config: (extra = {}) => ({
      key: KEY,
      notesFolder: folder,
      notesFolderError: null,
      plentyFirst: false,
      minutesPerModelError: null,
      geminiBaseUrl: gemini.baseUrl,
      youtubeBaseUrl: youtube.baseUrl,
      statePath,
      limits: {
        attemptMs: 1000,
        testCallMs: 5000,
        orderCallMs: 5000,
        listPageMs: 1000,
        youtubeMs: 1000,
        deleteMs: 1000,
        activeWaitMs: 5000,
        uploadRequestMs: 1000,
        uploadChunkBytes: 4,
        activePollMs: 20,
      },
      now: () => NOW,
      log: (text) => logs.push(text),
      ...extra,
    }),
    // A video file of 10 bytes: three chunks of 4, 4 and 2.
    videoFile(name = "My clip.mp4", bytes = Buffer.from("0123456789")) {
      const path = join(home, name);
      writeFileSync(path, bytes);
      return path;
    },
    queueLink({ oembed = { body: OEMBED }, watch = { body: WATCH } } = {}) {
      youtube.queue("GET", "/oembed", oembed);
      if (watch !== null) youtube.queue("GET", "/watch", watch);
    },
    // The start, one answer per chunk (the last gives the file), the answers about its state, the delete.
    // `duration` is the length that Google reports for the file, in the form of https://ai.google.dev/api/files.
    queueUpload({ chunks = 3, uri = FILE_URI, state = "ACTIVE", polls = [], duration, remove = { body: {} } } = {}) {
      // Google knows the length once it has processed the file.
      const length = (at) =>
        duration === undefined || at !== "ACTIVE" ? {} : { videoMetadata: { videoDuration: duration } };
      gemini.queue("POST", UPLOAD, {
        headers: { "x-goog-upload-url": `${gemini.baseUrl}${UPLOAD}?upload_id=u1` },
        body: "",
      });
      for (let i = 1; i < chunks; i++) gemini.queue("POST", UPLOAD, { body: "" });
      gemini.queue("POST", UPLOAD, {
        body: { file: { name: FILE_NAME, uri, mimeType: "video/mp4", state, ...length(state) } },
      });
      for (const s of polls)
        gemini.queue("GET", `/v1beta/${FILE_NAME}`, {
          body: { name: FILE_NAME, uri: FILE_URI, state: s, ...length(s) },
        });
      if (remove !== null) gemini.queue("DELETE", `/v1beta/${FILE_NAME}`, remove);
    },
    // The bodies of the interactions requests, parsed.
    sent: () => gemini.requestsFor("POST", INTERACTIONS).map((r) => JSON.parse(r.body)),
  };
  try {
    return await fn(ctx);
  } finally {
    await gemini.close();
    await youtube.close();
    rmSync(home, { recursive: true, force: true });
  }
}
