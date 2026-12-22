// A fake HTTP server on 127.0.0.1 that stands in for Gemini and YouTube. A test queues answers per method and path and
// reads the requests the server got. An answer: { status = 200, headers = {}, body = "", delayMs = 0, drop = false };
// an object body is sent as JSON, a string or a Buffer as it is, `drop` destroys the connection with no answer. A queued
// function `(request) => answer` is called when its request arrives.
import { createServer } from "node:http";

export async function startFakeServer() {
  const queues = new Map();
  const requests = [];
  const timers = new Set();

  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", async () => {
      const bodyBuffer = Buffer.concat(chunks);
      const got = {
        method: req.method,
        path: url.pathname,
        query: Object.fromEntries(url.searchParams),
        headers: req.headers,
        body: bodyBuffer.toString("utf8"),
        bodyBuffer,
      };
      requests.push(got);
      const key = `${req.method} ${url.pathname}`;
      const queued = queues.get(key)?.shift() ?? {
        status: 500,
        body: `fake-server: no answer queued for ${key}`,
      };
      // A queued function chooses the answer by the request, or does something while the request is open.
      const answer = typeof queued === "function" ? await queued(got) : queued;
      const send = () => {
        if (answer.drop) return req.socket.destroy();
        let body = answer.body ?? "";
        const headers = { ...answer.headers };
        if (body !== null && typeof body === "object" && !Buffer.isBuffer(body)) {
          body = JSON.stringify(body);
          headers["content-type"] ??= "application/json; charset=UTF-8";
        }
        res.writeHead(answer.status ?? 200, headers);
        res.end(body);
      };
      if (answer.delayMs > 0) {
        const t = setTimeout(() => {
          timers.delete(t);
          send();
        }, answer.delayMs);
        timers.add(t);
      } else {
        send();
      }
    });
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  return {
    baseUrl,
    requests,
    queue(method, path, answer) {
      const key = `${method.toUpperCase()} ${path}`;
      if (!queues.has(key)) queues.set(key, []);
      queues.get(key).push(answer);
      return this;
    },
    requestsFor(method, path) {
      return requests.filter((r) => r.method === method.toUpperCase() && r.path === path);
    },
    async close() {
      for (const t of timers) clearTimeout(t);
      timers.clear();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
