import assert from "node:assert/strict";
import { test } from "node:test";
import { diffSpelling } from "./diff";

test("exact match marks every character as same and preserves display casing", () => {
  const res = diffSpelling("ApPlE", "apple");
  assert.deepEqual(res.typed, [
    { ch: "A", kind: "same" },
    { ch: "p", kind: "same" },
    { ch: "P", kind: "same" },
    { ch: "l", kind: "same" },
    { ch: "E", kind: "same" },
  ]);
  assert.deepEqual(res.expected, [
    { ch: "a", kind: "same" },
    { ch: "p", kind: "same" },
    { ch: "p", kind: "same" },
    { ch: "l", kind: "same" },
    { ch: "e", kind: "same" },
  ]);
});

test("substitution marks replaced typed letter as wrong and target letter as missing", () => {
  const res = diffSpelling("apxle", "apple");
  assert.deepEqual(res.typed, [
    { ch: "a", kind: "same" },
    { ch: "p", kind: "same" },
    { ch: "x", kind: "wrong" },
    { ch: "l", kind: "same" },
    { ch: "e", kind: "same" },
  ]);
  assert.deepEqual(res.expected, [
    { ch: "a", kind: "same" },
    { ch: "p", kind: "same" },
    { ch: "p", kind: "missing" },
    { ch: "l", kind: "same" },
    { ch: "e", kind: "same" },
  ]);
});

test("missing letter pads the typed row with a gap so the rest stays aligned", () => {
  const res = diffSpelling("aple", "apple");
  assert.deepEqual(res.typed, [
    { ch: "a", kind: "same" },
    { ch: "p", kind: "same" },
    { ch: "", kind: "gap" },
    { ch: "l", kind: "same" },
    { ch: "e", kind: "same" },
  ]);
  assert.deepEqual(res.expected, [
    { ch: "a", kind: "same" },
    { ch: "p", kind: "same" },
    { ch: "p", kind: "missing" },
    { ch: "l", kind: "same" },
    { ch: "e", kind: "same" },
  ]);
});

test("extra letter pads the expected row with a gap without corrupting target", () => {
  const res = diffSpelling("appple", "apple");
  assert.deepEqual(res.typed, [
    { ch: "a", kind: "same" },
    { ch: "p", kind: "same" },
    { ch: "p", kind: "same" },
    { ch: "p", kind: "extra" },
    { ch: "l", kind: "same" },
    { ch: "e", kind: "same" },
  ]);
  assert.deepEqual(res.expected, [
    { ch: "a", kind: "same" },
    { ch: "p", kind: "same" },
    { ch: "p", kind: "same" },
    { ch: "", kind: "gap" },
    { ch: "l", kind: "same" },
    { ch: "e", kind: "same" },
  ]);
});

test("transposition isolates the misplaced letter instead of marking the whole tail wrong", () => {
  const res = diffSpelling("recieve", "receive");
  const sameTyped = res.typed.filter((t) => t.kind === "same").map((t) => t.ch).join("");
  const sameExpected = res.expected.filter((t) => t.kind === "same").map((t) => t.ch).join("");
  assert.equal(sameTyped.length, 6);
  assert.equal(sameTyped, sameExpected);
  assert.equal(res.typed.filter((t) => t.kind === "wrong" || t.kind === "extra").length, 1);
  assert.equal(res.expected.filter((t) => t.kind === "missing").length, 1);
});

test("empty input pads the typed row with gaps for every missing character", () => {
  const res = diffSpelling("", "word");
  assert.deepEqual(res.typed, [
    { ch: "", kind: "gap" },
    { ch: "", kind: "gap" },
    { ch: "", kind: "gap" },
    { ch: "", kind: "gap" },
  ]);
  assert.deepEqual(res.expected, [
    { ch: "w", kind: "missing" },
    { ch: "o", kind: "missing" },
    { ch: "r", kind: "missing" },
    { ch: "d", kind: "missing" },
  ]);

  const blank = diffSpelling("   ", "hi");
  assert.deepEqual(blank.typed, [
    { ch: "", kind: "gap" },
    { ch: "", kind: "gap" },
  ]);
  assert.deepEqual(blank.expected, [
    { ch: "h", kind: "missing" },
    { ch: "i", kind: "missing" },
  ]);
});

test("handles combined substitution and extra characters in the same gap", () => {
  const res = diffSpelling("apxyzle", "apple");
  assert.deepEqual(res.typed, [
    { ch: "a", kind: "same" },
    { ch: "p", kind: "same" },
    { ch: "x", kind: "wrong" },
    { ch: "y", kind: "extra" },
    { ch: "z", kind: "extra" },
    { ch: "l", kind: "same" },
    { ch: "e", kind: "same" },
  ]);
  assert.deepEqual(res.expected, [
    { ch: "a", kind: "same" },
    { ch: "p", kind: "same" },
    { ch: "p", kind: "missing" },
    { ch: "", kind: "gap" },
    { ch: "", kind: "gap" },
    { ch: "l", kind: "same" },
    { ch: "e", kind: "same" },
  ]);
});

test("both rows always have equal length and same letters share a column", () => {
  for (const [typed, expected] of [
    ["aple", "apple"],
    ["appple", "apple"],
    ["apxyzle", "apple"],
    ["recieve", "receive"],
    ["", "word"],
    ["library", "librery"],
  ]) {
    const res = diffSpelling(typed, expected);
    assert.equal(res.typed.length, res.expected.length, `${typed}/${expected} column count`);
    res.typed.forEach((tok, i) => {
      if (tok.kind === "same") assert.equal(tok.ch.toLowerCase(), res.expected[i].ch.toLowerCase());
    });
  }
});

test("normalizes smart typography and decomposed accents during comparison", () => {
  const res = diffSpelling("cafe\u0301", "café");
  assert.ok(res.typed.every((t) => t.kind === "same"));
  assert.ok(res.expected.every((t) => t.kind === "same"));

  const quote = diffSpelling("don’t", "don't");
  assert.ok(quote.typed.every((t) => t.kind === "same"));
  assert.equal(quote.typed[3].ch, "’");
});
