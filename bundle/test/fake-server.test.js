import { test } from "node:test";
import assert from "node:assert/strict";
import { startFakeServer } from "./fake-server.js";

async function withServer(fn) {
  const fake = await startFakeServer();
  try {
    await fn(fake);
  } finally {
    await fake.close();
  }
}

// The other tests rely on the fake server, so it has tests of its own.
test("queued answers come back in order per method and path, with status, headers and body", async () => {
  await withServer(async (fake) => {
    fake.queue("GET", "/a", { status: 201, headers: { "x-one": "1" }, body: "first" });
    fake.queue("GET", "/a", { body: { n: 2 } });
    fake.queue("POST", "/a", { status: 202, body: "post" });
    const r1 = await fetch(fake.baseUrl + "/a");
    assert.equal(r1.status, 201);
    assert.equal(r1.headers.get("x-one"), "1");
    assert.equal(await r1.text(), "first");
    const r2 = await fetch(fake.baseUrl + "/a");
    assert.equal(r2.status, 200);
    assert.match(r2.headers.get("content-type"), /application\/json/);
    assert.deepEqual(await r2.json(), { n: 2 });
    const r3 = await fetch(fake.baseUrl + "/a", { method: "POST" });
    assert.equal(r3.status, 202);
    assert.equal(await r3.text(), "post");
  });
});

test("a request with no queued answer gets 500 with a body that says so", async () => {
  await withServer(async (fake) => {
    fake.queue("GET", "/a", { body: "x" });
    await fetch(fake.baseUrl + "/a");
    for (const [method, path] of [
      ["GET", "/a"],
      ["GET", "/other"],
      ["DELETE", "/a"],
    ]) {
      const r = await fetch(fake.baseUrl + path, { method });
      assert.equal(r.status, 500, `${method} ${path}`);
      assert.match(await r.text(), new RegExp(`no answer queued for ${method} ${path}`));
    }
  });
});
