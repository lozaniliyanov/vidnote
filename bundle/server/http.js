// Every request of the server. Node's own http and https, never fetch: fetch ends a request at 301 s, and an attempt
// may take 600 s (plan, "The HTTP client"). The limit of each request is the caller's. No redirect is followed: a 3xx
// is an answer like any other, so no request reaches an address that was not checked (AC-30).
import http from "node:http";
import https from "node:https";

// An address that is not under one of the allowed bases; no connection was opened.
export class AddressRefused extends Error {
  constructor(url) {
    super(`the address ${url} is not under an allowed base`);
    this.name = "AddressRefused";
  }
}

// The request did not end within its limit.
export class RequestTimeout extends Error {
  constructor(limitMs) {
    super(`no answer within ${limitMs} ms`);
    this.name = "RequestTimeout";
  }
}

// The connection could not be made or was lost before the answer ended.
export class ConnectionLost extends Error {
  constructor(message) {
    super(message);
    this.name = "ConnectionLost";
  }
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

export function request({ method, url, headers = {}, body, limitMs }, allowedBases) {
  if (!Array.isArray(allowedBases)) throw new TypeError("allowedBases must be a list of addresses");
  if (!Number.isInteger(limitMs) || limitMs <= 0) throw new TypeError(`limitMs must be a whole number above 0, got ${limitMs}`);
  if (!isAllowed(url, allowedBases)) return Promise.reject(new AddressRefused(url));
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
    req.on("error", (e) => finish(reject, new ConnectionLost(e.message)));
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}
