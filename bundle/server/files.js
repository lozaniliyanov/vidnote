// The upload of a video file through Google's Files API (AC-8, S-18): a resumable start, the bytes in chunks, the wait
// until Google reports the file ACTIVE, and the delete of the copy. The upload address that Google returns goes
// through the same address guard as every request, so an address outside the Gemini base is never called (AC-30).
import { open, stat } from "node:fs/promises";
import { basename } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as sleep } from "node:timers/promises";
import { AddressRefused, RequestTimeout, request } from "./http.js";
import { readError } from "./gemini.js";
import { detail, mask } from "./mask.js";
import { Failure } from "./failure.js";

// A file's name as Google gives it; anything else is not put into an address.
const FILE_NAME = /^files\/[a-z0-9-]{1,40}$/;

const ok = (status) => status >= 200 && status < 300;

function failure(config, source, why) {
  return new Failure({ step: "upload", source, detail: detail(`the upload to Google failed: ${why}`, config.key) });
}

function answered(response) {
  const error = readError(response.text);
  // The older error form repeats the status as its code.
  const code = error.code !== "" && error.code !== String(response.status) ? ` ${error.code}` : "";
  return `${response.status}${code}${error.message ? `: ${error.message}` : ""}`;
}

function parseFile(text) {
  try {
    const body = JSON.parse(text);
    return body !== null && typeof body === "object" ? body : null;
  } catch {
    return null;
  }
}

// Uploads the bytes of `file` ({path, mime}) and gives `{name, uri, state}` as Google reports them after the last chunk.
export async function uploadFile(config, file, source) {
  const fail = (why) => failure(config, source, why);
  const base = config.geminiBaseUrl;
  const send = (url, headers, body) => request({ method: "POST", url, headers, body, limitMs: config.limits.uploadRequestMs }, [base]);
  const size = (await stat(file.path)).size;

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
  const handle = await open(file.path, "r");
  let last;
  try {
    let offset = 0;
    // A file of 0 bytes still sends one chunk, so that Google answers it.
    do {
      const length = Math.min(chunkBytes, size - offset);
      const chunk = Buffer.alloc(length);
      const { bytesRead } = await handle.read(chunk, 0, length, offset);
      if (bytesRead !== length) throw fail(`the file ${file.path} changed while it was read`);
      const final = offset + length >= size;
      try {
        last = await send(url, { "x-goog-upload-command": final ? "upload, finalize" : "upload", "x-goog-upload-offset": String(offset) }, chunk);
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

  const reported = parseFile(last.text)?.file;
  if (reported === null || typeof reported !== "object" || typeof reported.name !== "string" || !FILE_NAME.test(reported.name)) {
    throw fail("the last chunk's answer names no file");
  }
  if (typeof reported.uri !== "string" || reported.uri === "") throw fail(`the file ${reported.name} has no address`);
  return { name: reported.name, uri: reported.uri, state: reported.state };
}

// Looks at the file's state until Google reports it ACTIVE and gives its address. FAILED, and no ACTIVE within the
// wait's limit, fail at step upload. Any other state is waited on: only those two end the wait.
export async function waitActive(config, uploaded, source) {
  const fail = (why) => failure(config, source, why);
  const { activeWaitMs, activePollMs } = config.limits;
  const tooLong = () => fail(`Google did not report the file ${uploaded.name} ACTIVE within ${Math.round(activeWaitMs / 1000)} s`);
  const started = performance.now();
  let { state, uri } = uploaded;
  while (state !== "ACTIVE") {
    if (state === "FAILED") throw fail(`Google reports the file ${uploaded.name} FAILED`);
    const left = activeWaitMs - (performance.now() - started);
    if (left <= 0) throw tooLong();
    await sleep(Math.min(activePollMs, left));
    const limitMs = Math.max(1, Math.ceil(activeWaitMs - (performance.now() - started)));
    let response;
    try {
      response = await request(
        { method: "GET", url: `${config.geminiBaseUrl}/v1beta/${uploaded.name}`, headers: { "x-goog-api-key": config.key }, limitMs },
        [config.geminiBaseUrl],
      );
    } catch (error) {
      if (error instanceof RequestTimeout) throw tooLong();
      throw fail(`the look at the state of ${uploaded.name} got no answer (${error.message})`);
    }
    if (response.status !== 200) throw fail(`the look at the state of ${uploaded.name} answered ${answered(response)}`);
    const body = parseFile(response.text);
    state = body?.state;
    if (typeof body?.uri === "string" && body.uri !== "") uri = body.uri;
  }
  return uri;
}

// The delete of the copy at Google. A failed delete is one log line and changes no result: Google removes the copy
// after 48 hours by itself.
export async function deleteUpload(config, name) {
  let why;
  try {
    const response = await request(
      { method: "DELETE", url: `${config.geminiBaseUrl}/v1beta/${name}`, headers: { "x-goog-api-key": config.key }, limitMs: config.limits.deleteMs },
      [config.geminiBaseUrl],
    );
    if (ok(response.status)) return;
    why = String(response.status);
  } catch (error) {
    why = error.message;
  }
  config.log(mask(`the uploaded copy ${name} was not deleted: ${why}`, config.key));
}
