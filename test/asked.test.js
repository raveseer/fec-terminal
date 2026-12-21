// The list of reports asked for by hand: kept in the settings table, so a restart loses none of it,
// and it knows how many of a batch are done.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createAsked } from "../server/asked.js";

const store = (settings = {}) => ({ settings, get: (k) => settings[k] ?? null, set: (k, v) => { settings[k] = v; return true; } });
const open = (s, t = 1000) => createAsked({ get: s.get, set: s.set, now: () => t });

test("a report stays on the list until its reading has finished", () => {
  const s = store(), q = open(s);
  assert.equal(q.next(), null);
  assert.equal(q.add("A"), true);
  assert.equal(q.add("B"), true);
  assert.equal(q.add("A"), false, "already waiting");
  assert.equal(q.add(""), false);
  assert.equal(q.next(), "A");
  assert.equal(q.next(), "A", "looking at it does not take it off");
  assert.deepEqual(q.status(), { waiting: 2, total: 2, done: 0, failed: 0, since: 1000 });
  q.finish("A");
  assert.equal(q.next(), "B");
  assert.deepEqual(q.status(), { waiting: 1, total: 2, done: 1, failed: 0, since: 1000 });
  assert.equal(q.finish("A"), false, "not on the list any more: counted once");
  assert.equal(q.status().done, 1);
});

test("a restart in the middle of a batch loses nothing, the report in hand included", () => {
  const s = store(), q = open(s);
  for (const id of ["A", "B", "C"]) q.add(id);
  q.finish("A");
  q.next(); // B is being read when the app stops
  const after = open(s, 5000); // the app again, from what was stored
  assert.deepEqual(after.list(), ["B", "C"]);
  assert.deepEqual(after.status(), { waiting: 2, total: 3, done: 1, failed: 0, since: 1000 });
  after.finish("B"); after.finish("C");
  assert.deepEqual(open(s).status(), { waiting: 0, total: 3, done: 3, failed: 0, since: 1000 }, "the finished batch is still on record");
});

test("a report the model could not answer for goes to the back; one given up on is counted apart", () => {
  const s = store(), q = open(s);
  for (const id of ["A", "B", "C"]) q.add(id);
  q.later("A");
  assert.deepEqual(q.list(), ["B", "C", "A"]);
  q.finish("B", false);
  assert.deepEqual(q.status(), { waiting: 2, total: 3, done: 0, failed: 1, since: 1000 });
  const one = open(store()); one.add("A"); one.later("A");
  assert.deepEqual(one.list(), ["A"], "alone on the list it stays where it is");
});

test("a new batch starts the count again once the list has emptied", () => {
  const s = store(), q = open(s, 1000);
  q.add("A"); q.finish("A");
  const later = open(s, 9000);
  later.add("B");
  assert.deepEqual(later.status(), { waiting: 1, total: 1, done: 0, failed: 0, since: 9000 });
});

test("a damaged setting is an empty list, not a crash", () => {
  for (const bad of ["{", "null", "[1,2]", JSON.stringify({ ids: "A" }), JSON.stringify({ ids: ["A", 7, "", "A"], total: "x", done: -2 })]) {
    const q = open(store({ localReadAsked: bad }));
    assert.ok(q.list().every((x) => typeof x === "string" && x));
    assert.ok(q.status().total >= q.status().waiting);
  }
  assert.deepEqual(open(store({ localReadAsked: JSON.stringify({ ids: ["A", 7, "", "A"], total: "x", done: -2 }) })).list(), ["A"]);
  const q = createAsked({ get: () => null, set: () => { throw new Error("disk full"); } });
  assert.equal(q.add("A"), true, "a write that fails still leaves it queued in memory");
  assert.equal(q.next(), "A");
});
