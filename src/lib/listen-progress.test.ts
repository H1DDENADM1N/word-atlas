import assert from "node:assert/strict";
import { test } from "node:test";
import { parseListenSaved, resumeIndex } from "./listen-progress";

test("parseListenSaved tolerates missing, malformed and legacy values", () => {
  assert.equal(parseListenSaved(null), null);
  assert.equal(parseListenSaved("not json"), null);
  assert.equal(parseListenSaved('{"index":2}'), null);
  assert.deepEqual(parseListenSaved('{"id":"lantern","index":"4","source":"s"}'), {
    source: "s",
    index: 4,
    id: "lantern",
    repeat: "all",
    at: 0,
  });
  assert.equal(parseListenSaved('{"id":"lantern","index":-3}')?.index, 0);
  assert.equal(parseListenSaved('{"id":"lantern","repeat":"one"}')?.repeat, "one");
});

test("resumeIndex continues the same filtered list where it stopped", () => {
  const ids = ["a", "b", "c", "d"];
  assert.equal(
    resumeIndex(ids, { source: "atlas", index: 2, id: "c", repeat: "all", at: 0 }, "atlas"),
    2,
  );
});

test("resumeIndex falls back to the word when the list changed", () => {
  const ids = ["a", "b", "c", "d"];
  // A different filter still contains the last word: jump to it.
  assert.equal(
    resumeIndex(ids, { source: "old", index: 1, id: "d", repeat: "all", at: 0 }, "new"),
    3,
  );
  // Wrong index for the same source is not trusted; the id is the tiebreaker.
  assert.equal(
    resumeIndex(ids, { source: "atlas", index: 1, id: "d", repeat: "all", at: 0 }, "atlas"),
    3,
  );
});

test("resumeIndex starts at the top for a new reader or a missing word", () => {
  assert.equal(resumeIndex(["a", "b"], null, "atlas"), 0);
  assert.equal(
    resumeIndex(["a", "b"], { source: "atlas", index: 1, id: "gone", repeat: "all", at: 0 }, "atlas"),
    0,
  );
  assert.equal(
    resumeIndex([], { source: "atlas", index: 0, id: "a", repeat: "all", at: 0 }, "atlas"),
    0,
  );
});
