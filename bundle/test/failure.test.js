import { test } from "node:test";
import assert from "node:assert/strict";
import { STEPS, Failure, Refusal, failureText } from "../server/failure.js";

test("absorb-addon-v1 AC-28: the steps are the six of the spec, and another step throws naming the field", () => {
  assert.deepEqual([...STEPS], ["key", "source", "upload", "gemini", "check", "write"]);
  assert.throws(() => new Failure({ step: "fetch", source: "s", detail: "d" }), /step/);
});

test("absorb-addon-v1 AC-28: a failure names its source, its step and one line of detail; at step key there is no source", () => {
  const f = new Failure({ step: "gemini", source: "https://www.youtube.com/watch?v=abcdefghijk", detail: "every model failed" });
  assert.equal(failureText("absorb", f), "absorb failed at step gemini for https://www.youtube.com/watch?v=abcdefghijk: every model failed");
  const k = new Failure({ step: "key", detail: "set gemini_api_key" });
  assert.equal(failureText("look", k), "look failed at step key: set gemini_api_key");
  assert.throws(() => new Failure({ step: "upload", detail: "d" }), /source/);
  assert.throws(() => new Failure({ step: "key", source: "s", detail: "d" }), /source/);
  assert.throws(() => new Failure({ step: "write", source: "s", detail: "" }), /detail/);
});

test("absorb-addon-v1 AC-28: the detail is one line", () => {
  const f = new Failure({ step: "write", source: "s", detail: "a\nb\r\nc" });
  assert.equal(f.detail, "a b c");
});

test("absorb-addon-v1 AC-32: a refusal has no step", () => {
  assert.equal(failureText("read_note", new Refusal("the name has a slash")), "read_note refused: the name has a slash");
  assert.throws(() => new Refusal(""), /fault/);
});
