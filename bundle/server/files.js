// Uploads a video file through Google's Files API, waits until it can be used, and deletes the copy. The upload address
// that Google returns is checked like every other address, so one outside the Gemini base URL is never called.
import { open, stat } from "node:fs/promises";
import { basename } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as sleep } from "node:timers/promises";
import { AddressRefused, RequestTimeout, request, stopIfCancelled } from "./http.js";
import { readError, withCode } from "./gemini.js";
import { detail, mask } from "./mask.js";
import { Failure } from "./failure.js";
import { isObject, parseJson } from "./util.js";

// The name comes from Google's answer and becomes part of an address, so any other form is refused.
const FILE_NAME = /^files\/[a-z0-9-]{1,40}$/;

const ok = (status) => status >= 200 && status < 300;

function failure(config, source, why) {
  return new Failure({ step: "upload", source, detail: detail(`the upload to Google failed: ${why}`, config.key) });
}

function answered(response) {
  const error = readError(response.text);
  return `${withCode(response.status, error.code)}${error.message ? `: ${error.message}` : ""}`;
}

// Google reports a length such as "12.5s" once it has processed the video. Gives whole seconds, or null when unknown.
function readLength(file) {
  const m = /^(\d+(?:\.\d+)?)s$/.exec(file?.videoMetadata?.videoDuration ?? "");
  return m === null ? null : Math.round(Number(m[1]));
}

// Uploads the bytes of `file` ({path, mime}) and gives `{name, uri, state, lengthSeconds}` as Google reports them after
// the last chunk.
// A missing address is left to waitActive: from here on the copy has a name, and the caller deletes it.
export async function uploadFile(config, file, source) {
  const fail = (why) => failure(config, source, why);
  const base = config.geminiBaseUrl;
  const send = (url, headers, body, signal = config.signal) =>
    request({ method: "POST", url, headers, body, limitMs: config.limits.uploadRequestMs, signal }, [base]);
  // The file was checked before, but another program can delete or lock it at any time.
  const unreadable = (error) => {
    throw fail(`the file cannot be read (${error.code ?? error.message}): ${file.path}`);
  };
  const { size } = await stat(file.path).catch(unreadable);

  let start;
  try {
    start = await send(
      `${base}/upload/v1beta/files`,
      {
        "x-goog-api-key": config.key,
        "x-goog-upload-protocol": "resumable",
        "x-goog-upload-command": "start",
        "x-goog-upload-header-content-length": String(size),
        "x-goog-upload-header-content-type": file.mime,
        "content-type": "application/json",
      },
      JSON.stringify({ file: { display_name: basename(file.path) } }),
    );
  } catch (error) {
    throw fail(`the start got no answer (${error.message})`);
  }
  if (!ok(start.status)) throw fail(`the start answered ${answered(start)}`);
  const url = start.headers["x-goog-upload-url"];
  if (typeof url !== "string" || url === "") throw fail("the start gave no upload address");

  const chunkBytes = config.limits.uploadChunkBytes;
  const handle = await open(file.path, "r").catch(unreadable);
  let last;
  try {
    let offset = 0;
    // A file of 0 bytes still sends one chunk, so that Google answers it.
    do {
      const length = Math.min(chunkBytes, size - offset);
      const chunk = Buffer.alloc(length);
      const { bytesRead } = await handle.read(chunk, 0, length, offset).catch(unreadable);
      if (bytesRead !== length) throw fail(`the file ${file.path} changed while it was read`);
      const final = offset + length >= size;
      stopIfCancelled(config.signal);
      try {
        // A cancel does not cut the last chunk: only its answer names the copy, which the caller must delete.
        last = await send(
          url,
          { "x-goog-upload-command": final ? "upload, finalize" : "upload", "x-goog-upload-offset": String(offset) },
          chunk,
          final ? null : config.signal,
        );
      } catch (error) {
        if (error instanceof AddressRefused) throw fail(`the upload address that Google gave is not under ${base}`);
        throw fail(`the chunk at ${offset} got no answer (${error.message})`);
      }
      if (!ok(last.status)) throw fail(`the chunk at ${offset} answered ${answered(last)}`);
      offset += length;
    } while (offset < size);
  } finally {
    await handle.close();
  }

  const reported = parseJson(last.text)?.file;
  if (!isObject(reported) || typeof reported.name !== "string" || !FILE_NAME.test(reported.name)) {
    throw fail("the last chunk's answer names no file");
  }
  return { name: reported.name, uri: reported.uri, state: reported.state, lengthSeconds: readLength(reported) };
}

// Polls until Google reports the file ACTIVE and gives its address and its length. Any state but ACTIVE and FAILED is
// waited on.
export async function waitActive(config, uploaded, source) {
  const fail = (why) => failure(config, source, why);
  const { activeWaitMs, activePollMs } = config.limits;
  const tooLong = () =>
    fail(`Google did not report the file ${uploaded.name} ACTIVE within ${Math.round(activeWaitMs / 1000)} s`);
  const started = performance.now();
  let { state, uri, lengthSeconds } = uploaded;
  while (state !== "ACTIVE") {
    if (state === "FAILED") throw fail(`Google reports the file ${uploaded.name} FAILED`);
    const left = activeWaitMs - (performance.now() - started);
    if (left <= 0) throw tooLong();
    await sleep(Math.min(activePollMs, left), undefined, { signal: config.signal });
    const limitMs = Math.max(1, Math.ceil(activeWaitMs - (performance.now() - started)));
    let response;
    try {
      response = await request(
        {
          method: "GET",
          url: `${config.geminiBaseUrl}/v1beta/${uploaded.name}`,
          headers: { "x-goog-api-key": config.key },
          limitMs,
          signal: config.signal,
        },
        [config.geminiBaseUrl],
      );
    } catch (error) {
      if (error instanceof RequestTimeout) throw tooLong();
      throw fail(`the look at the state of ${uploaded.name} got no answer (${error.message})`);
    }
    if (response.status !== 200) throw fail(`the look at the state of ${uploaded.name} answered ${answered(response)}`);
    const body = parseJson(response.text);
    state = body?.state;
    if (typeof body?.uri === "string" && body.uri !== "") uri = body.uri;
    lengthSeconds = readLength(body);
  }
  if (typeof uri !== "string" || uri === "") throw fail(`the file ${uploaded.name} has no address`);
  return { uri, lengthSeconds };
}

// It runs also after a cancel, so it takes no signal. A failed delete is only logged: Google removes the copy by itself
// after 48 hours.
export async function deleteUpload(config, name) {
  let why;
  try {
    const response = await request(
      {
        method: "DELETE",
        url: `${config.geminiBaseUrl}/v1beta/${name}`,
        headers: { "x-goog-api-key": config.key },
        limitMs: config.limits.deleteMs,
      },
      [config.geminiBaseUrl],
    );
    if (ok(response.status)) return;
    why = String(response.status);
  } catch (error) {
    why = error.message;
  }
  config.log(mask(`the uploaded copy ${name} was not deleted: ${why}`, config.key));
}
