import { test } from "node:test";
import assert from "node:assert/strict";

globalThis.location = { hash: "" };
globalThis.document = { title: "" };
const pushed = [];
globalThis.history = { pushState: (a, b, h) => { location.hash = h; pushed.push(h); }, replaceState: (a, b, h) => { location.hash = h; } };
const { go, visit, readRoute, isShown, sections } = await import("../src/route.js");

test("an address survives the trip there and back, whatever is in the name", () => {
  go({ view: "donors", name: "O'BRIEN & SONS, INC. #2 (50%)" });
  assert.equal(readRoute().name, "O'BRIEN & SONS, INC. #2 (50%)");
  assert.ok(isShown(readRoute()));
  assert.match(document.title, /^O'BRIEN & SONS.* · Donors · Records Terminal$/);
});
test("a tab returns to what that page last showed, and opening the same thing twice adds no step", () => {
  go({ view: "tennessee", sub: "candidate", name: "Doe" }); go({ view: "tennessee", sub: "candidate", name: "Doe" });
  visit("donors");
  assert.equal(readRoute().name, "O'BRIEN & SONS, INC. #2 (50%)");
  visit("tennessee"); assert.deepEqual([readRoute().sub, readRoute().name], ["candidate", "Doe"]);
  visit("tennessee", "merge"); visit("tennessee", "candidate"); assert.equal(readRoute().name, "Doe");
  assert.equal(pushed.length, 6);
});
test("Back to the empty page is not taken for the one still on screen", () => {
  assert.equal(readRoute("#/tennessee").sub, "candidate");
  assert.equal(isShown(readRoute("#/tennessee")), false);
  assert.equal(readRoute("").view, "");
  assert.equal(sections.size, 32);
});
