import { test } from "node:test";
import assert from "node:assert/strict";
import { Failure } from "../server/failure.js";

test("the detail is one line", () => {
  const f = new Failure({ step: "write", source: "s", detail: "a\nb\r\nc" });
  assert.equal(f.detail, "a b c");
});
