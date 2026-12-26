import test from "node:test";
import assert from "node:assert/strict";
import { countyOfZip, placeAsked, zipsOf, splitByPlace, readZipCounties, NO_ZIP, OUTSIDE } from "../server/zipplace.js";

// A made-up list: three ZIP codes in Anderson (001), one in Bedford (003).
const ZC = { 37001: "001", 37002: "001", 37003: "001", 37010: "003" };

test("a gift is placed by its ZIP code, and what cannot be placed is not guessed", () => {
  assert.deepEqual([countyOfZip(ZC, "37001"), countyOfZip(ZC, "370021234"), countyOfZip(ZC, 37010)], ["001", "001", "003"]);
  assert.deepEqual([countyOfZip(ZC, ""), countyOfZip(ZC, null), countyOfZip(ZC, "3700"), countyOfZip(ZC, "ABCDE")], [NO_ZIP, NO_ZIP, NO_ZIP, NO_ZIP], "no ZIP code: the county cannot be told");
  assert.equal(countyOfZip(ZC, "37999"), NO_ZIP, "a Tennessee ZIP code the list does not have is not called another state");
  assert.deepEqual([countyOfZip(ZC, "38599"), countyOfZip(ZC, "38600"), countyOfZip(ZC, "10001"), countyOfZip(ZC, "36999")], [NO_ZIP, OUTSIDE, OUTSIDE, OUTSIDE]);
  assert.deepEqual([countyOfZip({}, "37001"), countyOfZip(null, "10001")], [NO_ZIP, NO_ZIP], "with no list on file nothing is placed");
});

test("the counties a page asks for become county codes, and an unknown name is dropped", () => {
  const p = placeAsked("Bedford|anderson county|Nowhere|Bedford");
  assert.deepEqual([p.codes, p.names, p.key, [...p.set]], [["001", "003"], ["Anderson", "Bedford"], "001,003", ["001", "003"]]);
  assert.deepEqual([placeAsked(""), placeAsked(undefined), placeAsked("Nowhere")], [null, null, null]);
  assert.deepEqual(zipsOf(ZC, placeAsked("Anderson")), ["37001", "37002", "37003"]);
  assert.deepEqual(zipsOf(ZC, placeAsked("Anderson|Bedford")).length, 4);
});

test("a narrowed page keeps the rows in the place and says how much it left out, and why", () => {
  const rows = [{ co: "001", total: 100, n: 2 }, { co: "001", total: 50.004, n: 1 }, { co: "003", total: 40, n: 1 }, { co: OUTSIDE, total: 30, n: 3 }, { co: NO_ZIP, total: 20, n: 1 }, { total: 5, n: 1 }];
  const cut = splitByPlace(rows, placeAsked("Anderson"));
  assert.deepEqual(cut.rows.map((r) => r.total), [100, 50.004]);
  assert.deepEqual(cut.place, { counties: ["Anderson"], total: 150, n: 3, elsewhere: { total: 40, n: 1 }, outside: { total: 30, n: 3 }, noZip: { total: 25, n: 2 } });
  assert.equal(cut.place.total + cut.place.elsewhere.total + cut.place.outside.total + cut.place.noZip.total, 245, "nothing is lost: shown and left out add up to the whole");
  // all of Tennessee: every row, and nothing to say
  assert.deepEqual(splitByPlace(rows, null), { rows, place: null });
  // other shapes of row: what to add up is given
  assert.deepEqual(splitByPlace([{ co: "003", total: 7, gifts: 4 }], placeAsked("Bedford"), (r) => r.total, (r) => r.gifts).place.n, 4);
});

test("the Census file gives each ZIP code its main county and says which ZIP codes cross a county line", () => {
  const line = (zip, county, land) => ["860Z200US" + zip, zip, zip, "B5", "100", "0", "", "", "0500000US" + county, county, "Name County", "", "", "H1", "0", "0", String(land), "0"].join("|");
  const text = ["OID_ZCTA5_20|GEOID_ZCTA5_20|…", line("37001", "47001", 900), line("37001", "47003", 100), line("37002", "47001", 500), line("37003", "47001", 300), line("37003", "21013", 700), line("37004", "47003", 0), line("37004", "47001", 50), line("40001", "21013", 999), ""].join("\n");
  const { map, cross } = readZipCounties(text);
  assert.deepEqual(map, { 37001: "001", 37002: "001", 37003: "001", 37004: "001" }, "the county holding most of the ZIP code's land in Tennessee; a Kentucky ZIP code is not listed");
  assert.deepEqual(cross, { 37001: ["001", "003"], 37003: ["001", OUTSIDE] }, "a ZIP code that touches a second county, in Tennessee or in another state; a sliver with no land does not count");
  assert.deepEqual(readZipCounties(""), { map: {}, cross: {} });
});
