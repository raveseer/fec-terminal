import test from "node:test";
import assert from "node:assert/strict";
import { cleanPlace, samePlace, placeText, placeParam, parsePlace, clickPlace, FOLLOWS, follows } from "../src/place.js";
import { sections } from "../src/route.js";
import { countiesOf, IN_COUNTIES } from "../server/place.js";

const NAMES = ["Anderson", "Pickett", "Van Buren", "Washington"];

test("the place is a clean list of counties, and an empty list is all of Tennessee", () => {
  assert.deepEqual(cleanPlace(["washington county", "Pickett", "pickett", "Nowhere", "", null, "VAN BUREN"], NAMES), ["Pickett", "Van Buren", "Washington"]);
  assert.deepEqual([cleanPlace(null, NAMES), cleanPlace("Pickett", NAMES), cleanPlace([], NAMES)], [[], [], []]);
  assert.deepEqual([samePlace([], []), samePlace(["Pickett"], ["Pickett"]), samePlace(["Pickett"], ["Pickett", "Washington"]), samePlace(["Anderson"], ["Pickett"])], [true, true, false, false]);
  assert.deepEqual([placeText([]), placeText(null), placeText(["Pickett"]), placeText(["Pickett", "Washington"]), placeText(["Anderson", "Pickett", "Washington"]), placeText(NAMES)],
    ["All of Tennessee", "All of Tennessee", "Pickett County", "Pickett and Washington counties", "Anderson, Pickett and Washington counties", "4 counties"]);
  assert.deepEqual([placeParam(["Pickett", "Van Buren"]), placeParam([]), parsePlace("Pickett| Van Buren |"), parsePlace(""), parsePlace(undefined)], ["Pickett|Van Buren", "", ["Pickett", "Van Buren"], [], []]);
});

test("a click on the map shows one county alone, or adds and removes counties while several are being picked", () => {
  assert.deepEqual(clickPlace([], "Pickett", false), ["Pickett"]);
  assert.deepEqual(clickPlace(["Pickett"], "Washington", false), ["Washington"], "another county replaces the one shown");
  assert.deepEqual(clickPlace(["Pickett"], "Pickett", false), [], "the same county again is all of Tennessee");
  assert.deepEqual(clickPlace(["Pickett", "Washington"], "Pickett", false), ["Pickett"], "one of several, alone");
  assert.deepEqual(clickPlace(["Pickett"], "Washington", true), ["Pickett", "Washington"]);
  assert.deepEqual(clickPlace(["Pickett", "Washington"], "Pickett", true), ["Washington"]);
  assert.deepEqual(clickPlace(["Pickett"], "Pickett", true), []);
});

test("every Tennessee page either follows the place or says in words why it cannot", () => {
  for (const id of sections.keys()) assert.ok(FOLLOWS[id] === true || (typeof FOLLOWS[id] === "string" && FOLLOWS[id].length > 10), `${id} says nothing about the place`);
  for (const id of Object.keys(FOLLOWS)) assert.ok(sections.has(id), `${id} is not a page`);
  assert.deepEqual([...sections.keys()].filter(follows).sort(), ["addresses", "countyvotes", "dollars", "industries", "interests", "late", "local", "pacs", "place", "platforms", "records", "results", "review", "state", "through", "watchdog"]);
  assert.equal(follows("candidate"), false);
});

test("the server reads the counties a page sends, and nothing else", () => {
  assert.deepEqual(countiesOf("Pickett|Van Buren County| |Pickett"), ["Pickett", "Van Buren"]);
  assert.deepEqual([countiesOf(""), countiesOf(undefined), countiesOf(["Pickett"]), countiesOf(7)], [[], [], [], []]);
  assert.equal(countiesOf(Array.from({ length: 200 }, (_, i) => `C${i}`).join("|")).length, 95);
  assert.equal(IN_COUNTIES("t.county"), "t.county IN (SELECT value FROM json_each(?))");
});
