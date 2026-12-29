// Sends every request of the server. It uses node:http and not fetch, because fetch gives up after 300 s without an
// answer, only the package undici can change that, and a model may take up to 600 s. No redirect is followed, so no
// request reaches an address that was not checked.
import http from "node:http";
import https from "node:https";

// Raised before any connection is opened.
export class AddressRefused extends Error {
  constructor(url) {
    super(`the address ${url} is not under an allowed base`);
    this.name = "AddressRefused";
  }
}

export class RequestTimeout extends Error {
  constructor(limitMs) {
    super(`no answer within ${limitMs} ms`);
    this.name = "RequestTimeout";
  }
}

export class ConnectionLost extends Error {
  constructor(message) {
    super(message);
    this.name = "ConnectionLost";
  }
}

// The user cancelled the call, or the client went away. No caller takes it for a failure of a model.
export class Cancelled extends Error {
  constructor() {
    super("the call was cancelled");
    this.name = "Cancelled";
  }
}

export function stopIfCancelled(signal) {
  if (signal?.aborted) throw new Cancelled();
}

function parse(text) {
  try {
    return new URL(text);
  } catch {
    return null;
  }
}

// The scheme, the host and the port are equal, no user part is given, and the base's path is a prefix that ends at a
// `/` boundary: `/api` admits `/api` and `/api/x`, not `/apix`. The URL parser has already resolved `..` segments.
export function isAllowed(url, allowedBases) {
  const u = parse(url);
  if (u === null || u.username !== "" || u.password !== "") return false;
  return allowedBases.some((baseText) => {
    const base = parse(baseText);
    if (base === null) return false;
    if (u.protocol !== base.protocol || u.hostname !== base.hostname || u.port !== base.port) return false;
    const prefix = base.pathname.replace(/\/+$/, "");
    return u.pathname === prefix || u.pathname.startsWith(prefix + "/");
  });
}

// `signal` is that of the tool call: when it aborts, the request ends.
export function request({ method, url, headers = {}, body, limitMs, signal }, allowedBases) {
  if (!isAllowed(url, allowedBases)) return Promise.reject(new AddressRefused(url));
  if (signal?.aborted) return Promise.reject(new Cancelled());
  const u = new URL(url);
  const client = u.protocol === "https:" ? https : http;
  const payload = body === undefined ? undefined : Buffer.isBuffer(body) ? body : Buffer.from(body, "utf8");
  const sent = { ...headers };
  if (payload !== undefined) sent["content-length"] = String(payload.length);

  return new Promise((resolve, reject) => {
    let done = false;
    const finish = (fn, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
      fn(value);
    };
    // agent false: one connection per request, none kept open after it.
    const req = client.request(u, { method, headers: sent, agent: false }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        finish(resolve, { status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString("utf8") });
      });
      res.on("aborted", () => finish(reject, new ConnectionLost("the connection was lost during the answer")));
      res.on("error", (e) => finish(reject, new ConnectionLost(e.message)));
    });
    const timer = setTimeout(() => {
      finish(reject, new RequestTimeout(limitMs));
      req.destroy();
    }, limitMs);
    const cancel = () => {
      finish(reject, new Cancelled());
      req.destroy();
    };
    signal?.addEventListener("abort", cancel);
    req.on("error", (e) => finish(reject, new ConnectionLost(e.message)));
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}
