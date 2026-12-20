import { test } from "node:test";
import assert from "node:assert/strict";
import { startFakeServer } from "./fake-server.js";
import { request, isAllowed, AddressRefused, RequestTimeout, ConnectionLost } from "../server/http.js";

async function withServer(fn) {
  const fake = await startFakeServer();
  try {
    await fn(fake);
  } finally {
    await fake.close();
  }
}

test("absorb-addon-v1 AC-30: a request under an allowed base gives the status, the headers and the text", async () => {
  await withServer(async (fake) => {
    fake.queue("POST", "/v1beta/x", { status: 201, headers: { "x-one": "1" }, body: "made" });
    const r = await request(
      { method: "POST", url: `${fake.baseUrl}/v1beta/x?a=1`, headers: { "content-type": "application/json" }, body: '{"k":1}', limitMs: 2000 },
      [`${fake.baseUrl}/v1beta`],
    );
    assert.equal(r.status, 201);
    assert.equal(r.headers["x-one"], "1");
    assert.equal(r.text, "made");
    assert.equal(fake.requests[0].body, '{"k":1}');
    assert.deepEqual(fake.requests[0].query, { a: "1" });
  });
});

// Deciding code: the guard on a request's address. Each row is refused before any connection.
test("absorb-addon-v1 AC-30: an address outside the allowed bases is refused before any connection", async () => {
  await withServer(async (fake) => {
    const port = new URL(fake.baseUrl).port;
    const base = `http://127.0.0.1:${port}/v1beta`;
    const rows = {
      "another host": `http://127.0.0.2:${port}/v1beta/x`,
      "another port": `http://127.0.0.1:${Number(port) + 1}/v1beta/x`,
      "another scheme": `https://127.0.0.1:${port}/v1beta/x`,
      "the base in the user part": `http://127.0.0.1:${port}@127.0.0.2:${port}/v1beta/x`,
      "a user part on the right host": `http://user@127.0.0.1:${port}/v1beta/x`,
      "a path that only starts with the base's path": `http://127.0.0.1:${port}/v1betax/x`,
      "a path outside the base's path": `http://127.0.0.1:${port}/upload/x`,
      "a path that climbs out of the base's path": `http://127.0.0.1:${port}/v1beta/../x`,
      "not an address": "not a url",
    };
    for (const [what, url] of Object.entries(rows)) {
      assert.equal(isAllowed(url, [base]), false, what);
      await assert.rejects(request({ method: "GET", url, limitMs: 1000 }, [base]), (e) => e instanceof AddressRefused && e.message.includes(url), what);
    }
    assert.equal(fake.requests.length, 0);
  });
});

test("absorb-addon-v1 AC-30: the base as the start of a longer host is refused", () => {
  assert.equal(isAllowed("https://generativelanguage.googleapis.com.example.org/v1beta/models", ["https://generativelanguage.googleapis.com"]), false);
  assert.equal(isAllowed("https://www.youtube.com.example.org/watch?v=x", ["https://www.youtube.com"]), false);
  assert.equal(isAllowed("https://xwww.youtube.com/watch?v=x", ["https://www.youtube.com"]), false);
});

test("absorb-addon-v1 AC-30: an address under one of the bases passes, at the base's path or below it", () => {
  const bases = ["https://generativelanguage.googleapis.com", "http://127.0.0.1:4010/api"];
  assert.equal(isAllowed("https://generativelanguage.googleapis.com/v1beta/interactions", bases), true);
  assert.equal(isAllowed("https://GenerativeLanguage.googleapis.com:443/v1beta/models?pageSize=1000", bases), true);
  assert.equal(isAllowed("http://127.0.0.1:4010/api", bases), true);
  assert.equal(isAllowed("http://127.0.0.1:4010/api/", bases), true);
  assert.equal(isAllowed("http://127.0.0.1:4010/api/watch?v=x", bases), true);
  assert.equal(isAllowed("http://127.0.0.1:4010/apix", bases), false);
  assert.equal(isAllowed("http://127.0.0.1:4010/", bases), false);
  assert.equal(isAllowed("https://generativelanguage.googleapis.com/x", []), false);
});

test("absorb-addon-v1 AC-30: a redirect is not followed and comes back as an answer", async () => {
  await withServer(async (fake) => {
    fake.queue("GET", "/a", { status: 302, headers: { location: `${fake.baseUrl}/b` }, body: "" });
    fake.queue("GET", "/b", { body: "followed" });
    const r = await request({ method: "GET", url: `${fake.baseUrl}/a`, limitMs: 1000 }, [fake.baseUrl]);
    assert.equal(r.status, 302);
    assert.equal(fake.requests.length, 1);
  });
});

test("absorb-addon-v1 AC-20: a request that passes its limit ends with a typed timeout", async () => {
  await withServer(async (fake) => {
    fake.queue("GET", "/slow", { delayMs: 1500, body: "late" });
    const t0 = Date.now();
    await assert.rejects(request({ method: "GET", url: `${fake.baseUrl}/slow`, limitMs: 150 }, [fake.baseUrl]), RequestTimeout);
    assert.ok(Date.now() - t0 < 1000, `took ${Date.now() - t0} ms`);
  });
});

test("absorb-addon-v1 AC-15: a lost connection ends with a typed connection failure", async () => {
  await withServer(async (fake) => {
    fake.queue("GET", "/drop", { drop: true });
    await assert.rejects(request({ method: "GET", url: `${fake.baseUrl}/drop`, limitMs: 1000 }, [fake.baseUrl]), ConnectionLost);
  });
});
