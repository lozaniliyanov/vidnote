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

// absorb-addon-v1 T1-12: the fake server's own behaviours (a double with its own tests)
test("absorb-addon-v1 T1-12: the fake server listens on 127.0.0.1 only, at a free port", async () => {
  await withServer(async (fake) => {
    assert.match(fake.baseUrl, /^http:\/\/127\.0\.0\.1:\d+$/);
    const other = await startFakeServer();
    assert.notEqual(other.baseUrl, fake.baseUrl);
    await other.close();
  });
});

test("absorb-addon-v1 T1-12: queued answers come back in order per method and path, with status, headers and body", async () => {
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

test("absorb-addon-v1 T1-12: a request with no queued answer gets 500 with a body that says so", async () => {
  await withServer(async (fake) => {
    fake.queue("GET", "/a", { body: "x" });
    await fetch(fake.baseUrl + "/a");
    for (const [method, path] of [["GET", "/a"], ["GET", "/other"], ["DELETE", "/a"]]) {
      const r = await fetch(fake.baseUrl + path, { method });
      assert.equal(r.status, 500, `${method} ${path}`);
      assert.match(await r.text(), new RegExp(`no answer queued for ${method} ${path}`));
    }
  });
});

test("absorb-addon-v1 T1-12: the requests it got are listed with method, path, query, headers and body, unqueued ones too", async () => {
  await withServer(async (fake) => {
    fake.queue("POST", "/v1/x", { body: "ok" });
    await fetch(fake.baseUrl + "/v1/x?alpha=1&beta=two", { method: "POST", headers: { "x-test": "yes", "content-type": "application/json" }, body: '{"k":1}' });
    await fetch(fake.baseUrl + "/unqueued");
    assert.equal(fake.requests.length, 2);
    const [first, second] = fake.requests;
    assert.equal(first.method, "POST");
    assert.equal(first.path, "/v1/x");
    assert.deepEqual(first.query, { alpha: "1", beta: "two" });
    assert.equal(first.headers["x-test"], "yes");
    assert.equal(first.body, '{"k":1}');
    assert.equal(second.path, "/unqueued");
    assert.equal(second.body, "");
    assert.deepEqual(fake.requestsFor("POST", "/v1/x"), [first]);
  });
});

test("absorb-addon-v1 T1-12: a delay holds the answer back", async () => {
  await withServer(async (fake) => {
    fake.queue("GET", "/slow", { delayMs: 200, body: "late" });
    const t0 = Date.now();
    const r = await fetch(fake.baseUrl + "/slow");
    assert.equal(await r.text(), "late");
    assert.ok(Date.now() - t0 >= 190, `took ${Date.now() - t0} ms`);
  });
});

test("absorb-addon-v1 T1-12: a dropped connection ends the request with no answer", async () => {
  await withServer(async (fake) => {
    fake.queue("GET", "/drop", { drop: true });
    await assert.rejects(fetch(fake.baseUrl + "/drop"));
    assert.equal(fake.requests.length, 1);
  });
});

test("absorb-addon-v1 T1-12: close ends the server, also with a request held by a delay", async () => {
  const fake = await startFakeServer();
  fake.queue("GET", "/hold", { delayMs: 60_000, body: "never" });
  const pending = fetch(fake.baseUrl + "/hold").catch((e) => e);
  while (fake.requests.length === 0) await new Promise((r) => setTimeout(r, 10));
  await fake.close();
  assert.ok((await pending) instanceof Error);
  await assert.rejects(fetch(fake.baseUrl + "/hold"));
});

test("absorb-addon-v1 T4: a queued function is called with the request when it arrives and gives the answer", async () => {
  await withServer(async (fake) => {
    const seen = [];
    fake.queue("POST", "/pick", (req) => {
      seen.push(req.body);
      return { status: 201, body: `got ${JSON.parse(req.body).n}` };
    });
    fake.queue("POST", "/pick", async () => ({ body: "second" }));
    assert.equal(seen.length, 0);
    const r1 = await fetch(fake.baseUrl + "/pick", { method: "POST", body: '{"n":7}' });
    assert.equal(r1.status, 201);
    assert.equal(await r1.text(), "got 7");
    assert.deepEqual(seen, ['{"n":7}']);
    const r2 = await fetch(fake.baseUrl + "/pick", { method: "POST", body: "{}" });
    assert.equal(await r2.text(), "second");
  });
});
