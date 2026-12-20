import { test } from "node:test";
import assert from "node:assert/strict";
import { mask, detail } from "../server/mask.js";

const KEY = "sekret-value-123";
const cp = (text) => [...text].length;

test("absorb-addon-v1 AC-3: mask hides the key's value at the start, at the end and twice, and every AIza text", () => {
  const rows = [
    ["at the start", `${KEY} is the key`, "*** is the key", KEY],
    ["at the end", `the key is ${KEY}`, "the key is ***", KEY],
    ["twice", `${KEY} and ${KEY}`, "*** and ***", KEY],
    ["an AIza text, no key given", "bad key AIzaSyA-123_x here", "bad key AIza*** here", undefined],
    ["an AIza text with a null key", "AIzaSyA-123", "AIza***", null],
    ["an AIza text with an empty key", "AIzaSyA-123", "AIza***", ""],
    ["an AIza text ends at a quote", 'key="AIzaSyA" ok', 'key="AIza***" ok', undefined],
    ["an AIza text ends at a backslash", "AIzaSyA\\n", "AIza***\\n", undefined],
    ["the key and an AIza text", `${KEY} AIzaQQ`, "*** AIza***", KEY],
    ["neither", "nothing to hide", "nothing to hide", KEY],
    ["a lower case aiza is not a key", "aizaSyA", "aizaSyA", undefined],
    ["an empty text", "", "", KEY],
  ];
  for (const [name, text, want, key] of rows) assert.equal(mask(text, key), want, name);
});

test("absorb-addon-v1 AC-3: mask refuses a text that is not a string", () => {
  assert.throws(() => mask(undefined, KEY), /text/);
  assert.throws(() => detail(5, KEY), /text/);
});

test("absorb-addon-v1 AC-3: a detail is one line and holds no NUL character", () => {
  const rows = [
    ["LF", "a\nb", "a b"],
    ["CRLF is one space", "a\r\nb", "a b"],
    ["CR", "a\rb", "a b"],
    ["line separator", "a\u2028b", "a b"],
    ["paragraph separator", "a\u2029b", "a b"],
    ["NEL", "a\u0085b", "a b"],
    ["vertical tab and form feed", "a\u000Bb\u000Cc", "a b c"],
    ["NUL", "a\u0000b", "a\uFFFDb"],
    ["the key in a second line", `x\n${KEY}`, "x ***"],
  ];
  for (const [name, text, want] of rows) assert.equal(detail(text, KEY), want, name);
});

test("absorb-addon-v1 AC-3: a detail keeps 200 code points and drops the 201st", () => {
  const astral = "\u{10400}";
  const rows = [
    ["199", "a".repeat(199), "a".repeat(199)],
    ["200", "a".repeat(200), "a".repeat(200)],
    ["201", "a".repeat(201), "a".repeat(200)],
    ["201 astral code points", astral.repeat(201), astral.repeat(200)],
    ["200 astral code points", astral.repeat(200), astral.repeat(200)],
  ];
  for (const [name, text, want] of rows) {
    const got = detail(text, KEY);
    assert.equal(got, want, name);
  }
  assert.equal(cp(detail(astral.repeat(300), KEY)), 200);
});

test("absorb-addon-v1 AC-3: a cut never ends inside a masked key", () => {
  const x = (n) => "x".repeat(n);
  const rows = [
    // [name, text, want]
    ["AIza text ends exactly at 200", `${x(193)}AIzaSECRET`, `${x(193)}AIza***`],
    ["AIza text would end at 201", `${x(194)}AIzaSECRET`, x(194)],
    ["the cut would leave AIza", `${x(196)}AIzaSECRET`, x(196)],
    ["the cut would leave AIza and a star", `${x(195)}AIzaSECRET`, x(195)],
    ["the cut would leave AIz", `${x(197)}AIzaSECRET`, x(197)],
    ["the key ends exactly at 200", `${x(197)}${KEY}`, `${x(197)}***`],
    ["the key would end at 201", `${x(198)}${KEY}`, x(198)],
    ["the key would be cut after one star", `${x(199)}${KEY}`, x(199)],
  ];
  for (const [name, text, want] of rows) {
    const got = detail(text, KEY);
    assert.equal(got, want, name);
    assert.ok(!got.includes("SECRET") && !got.includes(KEY), name);
  }
});

test("absorb-addon-v1 AC-3: a text that holds neither the key nor an AIza text comes back as it was", () => {
  assert.equal(detail("plain text", KEY), "plain text");
  assert.equal(detail("plain text", undefined), "plain text");
});
