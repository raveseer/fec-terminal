import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { registerDonorSame, weighSpelling, personOf } from "../server/donorsame.js";

// Invented donors. Nothing here asks any source.
const base = { name: "RIVERS, DANA", state: "TN", cities: ["OAK HOLLOW"], zips: ["37000"], employers: ["LAKESIDE BUILDERS", "RETIRED"] };

test("a name is read as a person either way round, and a company is not a person", () => {
  assert.deepEqual(personOf("RIVERS, DANA M. MRS."), { last: "RIVERS", first: "DANA", middle: "M", suffix: "" });
  assert.deepEqual(personOf("Dana Rivers"), { last: "RIVERS", first: "DANA", middle: "", suffix: "" });
  assert.deepEqual(personOf("FOX, PAT JR"), { last: "FOX", first: "PAT", middle: "", suffix: "JR" });
  assert.deepEqual([personOf("LAKESIDE BUILDERS POLITICAL ACTION COMMITTEE"), personOf("OAK HOLLOW FOODS, INC."), personOf("RIVERS")], [null, null, null]);
});

test("two spellings are weighed by what the reports print, and the reasons are said", () => {
  const w = (b) => weighSpelling(base, b);
  assert.deepEqual(w({ name: "RIVERS, DANA M. MRS.", state: "TN", cities: ["OAK HOLLOW"], zips: ["37000"], employers: [] }), { level: "likely", why: ["same ZIP code", "same city"], against: [] });
  assert.deepEqual(w({ name: "RIVERS, DANA", state: "NC", cities: ["PINE RIDGE"], zips: [], employers: ["Lakeside Builders, Inc."] }), { level: "likely", why: ["same employer"], against: ["another state"] }, "a second address, the same employer");
  assert.deepEqual(w({ name: "RIVERS, DANA", state: "TN", cities: ["ELSEWHERE"], zips: ["37999"], employers: ["LAKESIDE BILDERS"] }).why, ["an employer written almost the same", "same state"]);
  assert.deepEqual(w({ name: "RIVERS, DANA", state: "MA", cities: ["FARAWAY"], zips: [], employers: ["RETIRED"] }), { level: "unlikely", why: [], against: ["another state"] }, "retired is not an employer two people share");
  assert.deepEqual(w({ name: "DANA RIVERS", state: "TN", cities: ["ELSEWHERE"], zips: [], employers: [] }), { level: "possible", why: ["same state"], against: [] });
  assert.deepEqual(w({ name: "RIVERS, DANA", state: "TN", cities: ["OAK HOLLOW"], zips: [], employers: ["PINE RIDGE TOOL"] }), { level: "possible", why: ["same city"], against: ["a different employer"] });
  assert.deepEqual(w({ name: "RIVERS, DANA", state: "TN", cities: ["ELSEWHERE"], zips: [], employers: ["PINE RIDGE TOOL"] }).level, "unlikely", "the same state alone, with another employer, is not enough");
  assert.deepEqual(w({ name: "RIVERS, D.", state: "TN", cities: ["OAK HOLLOW"], zips: ["37000"], employers: [] }), { level: "likely", why: ["same ZIP code", "same city"], against: ["one gives only a first initial"] });
  assert.deepEqual(w({ name: "RIVERS, DANNA", state: "TN", cities: ["OAK HOLLOW"], zips: [], employers: [] }), { level: "possible", why: ["same city"], against: ["the first names are a letter apart"] });
  // never one person: another first name, another surname, a company
  assert.deepEqual([w({ name: "RIVERS, DAN", state: "TN" }), w({ name: "RIVERS, LEE", state: "TN", zips: ["37000"] }), w({ name: "RIVERA, DANA", state: "TN", zips: ["37000"] }), w({ name: "RIVERS DANA LLC", state: "TN" })], [null, null, null, null]);
  // a middle initial or a generation that differs outweighs a shared address
  const mid = { ...base, name: "RIVERS, DANA M" };
  assert.deepEqual(weighSpelling(mid, { name: "RIVERS, DANA K", state: "TN", cities: ["OAK HOLLOW"], zips: ["37000"], employers: ["LAKESIDE BUILDERS"] }).level, "unlikely");
  assert.deepEqual(weighSpelling(mid, { name: "RIVERS, DANA M.", state: "TN", zips: ["37000"] }).why[0], "same middle initial");
  assert.deepEqual(weighSpelling({ name: "FOX, PAT JR", state: "TN", zips: ["37000"] }, { name: "FOX, PAT SR", state: "TN", zips: ["37000"] }), { level: "unlikely", why: ["same ZIP code"], against: ["one is JR and the other SR"] });
  assert.deepEqual(weighSpelling({ name: "FOX, PATRICK", state: "TN", zips: ["37000"] }, { name: "FOX, PAT", state: "TN", zips: ["37000"] }).why, ["a short form of the same first name", "same ZIP code"]);
});

function make() {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE contributions (source TEXT, kind TEXT, donor_key TEXT, donor_name TEXT, employer TEXT, city TEXT, state TEXT, zip TEXT, date TEXT, amount REAL, memo INTEGER);
    CREATE INDEX idx_contrib_donor ON contributions (donor_key, kind);
    CREATE TABLE local_item (id INTEGER PRIMARY KEY, filer_id TEXT, kind TEXT, review TEXT, norm TEXT, amount REAL);
    INSERT INTO local_item (filer_id, kind, review, norm, amount) VALUES ('F1', 'contribution', 'ok', 'RIVERS DANA', 500), ('F2', 'contribution', 'pending', 'RIVERS DANA LEE', 250), ('F2', 'contribution', 'rejected', 'RIVERS DANA', 99), ('F3', 'expenditure', 'ok', 'RIVERS DANA', 75);`);
  const add = db.prepare("INSERT INTO contributions VALUES (?, 'contribution', ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  const gift = (source, key, name, employer, city, zip, date, amount, memo = 0) => add.run(source, key, name, employer, city, key.split("|")[1], zip, date, amount, memo);
  gift("fec", "RIVERS DANA|TN", "RIVERS, DANA", "LAKESIDE BUILDERS", "OAK HOLLOW", "370001234", "2026-03-01", 1000);
  gift("tn", "RIVERS DANA|TN", "RIVERS, DANA", "LAKESIDE BILDERS", "OAK HOLLOW", "37000", "2025-06-01", 500);
  gift("fec", "RIVERS DANA|TN", "RIVERS, DANA", "LAKESIDE BUILDERS", "OAK HOLLOW", "37000", "2026-03-02", 9999, 1); // a memo line never counts
  gift("fec", "RIVERS DANA M MRS|TN", "RIVERS, DANA M. MRS.", "LAKESIDE BUILDERS", "OAK HOLLOW", "37000", "2024-05-01", 2500);
  gift("fec", "RIVERS DANA|NC", "RIVERS, DANA", "LAKESIDE BUILDERS", "PINE RIDGE", null, "2024-04-01", 3300);
  gift("fec", "RIVERS DANA|MA", "RIVERS, DANA", "RETIRED", "FARAWAY", null, "2026-01-01", 40);
  gift("fec", "DANA RIVERS|TN", "DANA RIVERS", null, "ELSEWHERE", null, "2025-02-02", 25);
  gift("fec", "RIVERS DAN|TN", "RIVERS, DAN", "LAKESIDE BUILDERS", "OAK HOLLOW", "37000", "2026-01-01", 100); // someone else
  gift("fec", "LAKESIDE BUILDERS PAC|TN", "LAKESIDE BUILDERS PAC", null, "OAK HOLLOW", "37000", "2026-01-01", 5000);
  const routes = new Map(), app = { get: (p, fn) => routes.set(`get ${p}`, fn), post: (p, fn) => routes.set(`post ${p}`, fn) };
  const api = registerDonorSame(app, { db, now: () => 1000 });
  const call = (r, req = {}) => { let code = 200, body = null; const res = { status: (c) => { code = c; return res; }, json: (b) => { body = b; return res; } }; routes.get(r)({ query: {}, body: {}, ...req }, res); return { code, ...body }; };
  return { db, api, call };
}

test("a donor's other spellings are listed by how likely they are, and nothing is joined until the reader says so", () => {
  const m = make(), v = m.call("get /api/donors/variants", { query: { key: "RIVERS DANA|TN" } });
  assert.deepEqual([v.donor.name, v.donor.gifts, v.donor.total, v.donor.federal, v.donor.stateGifts, v.donor.employer, v.donor.city], ["RIVERS, DANA", 2, 1500, 1, 1, "LAKESIDE BUILDERS", "OAK HOLLOW"]);
  assert.equal("zips" in v.donor || JSON.stringify(v).includes("37000"), false, "a ZIP code is compared, never sent to the page");
  assert.deepEqual(v.joined, []);
  assert.deepEqual(v.likely.map((x) => [x.key, x.total, x.why, x.against]), [["RIVERS DANA|NC", 3300, ["same employer"], ["another state"]], ["RIVERS DANA M MRS|TN", 2500, ["same ZIP code", "same employer", "same city"], []]]);
  assert.deepEqual(v.possible.map((x) => [x.key, x.why]), [["DANA RIVERS|TN", ["same state"]]]);
  assert.deepEqual(v.unlikely.map((x) => x.key), ["RIVERS DANA|MA"]);
  assert.deepEqual(v.local, { gifts: 2, total: 750, accounts: 2 }, "county gifts under the name: a count, not a match");
  assert.deepEqual(m.api.joinedWith("RIVERS DANA|TN"), []);
  // a company has no other spellings here
  const pac = m.call("get /api/donors/variants", { query: { key: "LAKESIDE BUILDERS PAC|TN" } });
  assert.deepEqual([pac.person, pac.likely, pac.local], [false, [], null]);
  assert.deepEqual([m.call("get /api/donors/variants", { query: { key: "NOBODY|TN" } }).code, m.call("get /api/donors/variants").code], [404, 404]);
});

test("the reader's decisions join spellings, keep them apart, and can be taken back", () => {
  const m = make(), say = (key, other, decision) => m.call("post /api/donors/same", { body: { key, other, decision } });
  let v = say("RIVERS DANA|TN", "RIVERS DANA M MRS|TN", "same");
  assert.deepEqual([v.joined.map((x) => x.key), v.likely.map((x) => x.key)], [["RIVERS DANA M MRS|TN"], ["RIVERS DANA|NC"]]);
  // joined from the other spelling's side too, and through it to a third
  say("RIVERS DANA M MRS|TN", "RIVERS DANA|NC", "same");
  assert.deepEqual(m.api.joinedWith("RIVERS DANA|TN"), ["RIVERS DANA M MRS|TN", "RIVERS DANA|NC"]);
  assert.deepEqual(m.api.joinedWith("RIVERS DANA|NC"), ["RIVERS DANA M MRS|TN", "RIVERS DANA|TN"]);
  assert.deepEqual(m.call("get /api/donors/variants", { query: { key: "RIVERS DANA|TN" } }).joined.map((x) => [x.key, x.decision]), [["RIVERS DANA|NC", "same"], ["RIVERS DANA M MRS|TN", "same"]]);
  // "not the same" moves a possible spelling out of the way, and it stays there
  v = say("RIVERS DANA|TN", "DANA RIVERS|TN", "different");
  assert.deepEqual([v.possible, v.unlikely.map((x) => [x.key, x.decision])], [[], [["RIVERS DANA|MA", ""], ["DANA RIVERS|TN", "different"]]]);
  // taking a decision back
  v = say("RIVERS DANA|TN", "RIVERS DANA M MRS|TN", "");
  assert.deepEqual(m.api.joinedWith("RIVERS DANA|TN"), []);
  assert.deepEqual(m.api.joinedWith("RIVERS DANA|NC"), ["RIVERS DANA M MRS|TN"]);
  assert.deepEqual(m.db.prepare("SELECT a, b, decision, decided_at FROM donor_same ORDER BY a, b").all().map((r) => ({ ...r })), [{ a: "DANA RIVERS|TN", b: "RIVERS DANA|TN", decision: "different", decided_at: 1000 }, { a: "RIVERS DANA M MRS|TN", b: "RIVERS DANA|NC", decision: "same", decided_at: 1000 }]);
  assert.deepEqual([say("RIVERS DANA|TN", "RIVERS DANA|TN", "same").code, say("RIVERS DANA|TN", "NOBODY|TN", "same").code, say("RIVERS DANA|TN", "RIVERS DANA|NC", "maybe").code, say("", "", "same").code], [400, 404, 400, 400]);
});

test("tracking follows a join: a spelling joined to a tracked donor is tracked with it, and let go when separated", () => {
  const m0 = make(), list = new Map([["RIVERS DANA|TN", { donorKey: "RIVERS DANA|TN" }]]), log = [];
  const watch = { has: (k) => list.has(k), add: (w) => { list.set(w.donorKey, w); log.push(`+${w.donorKey}`); }, remove: (k) => { list.delete(k); log.push(`-${k}`); }, list: () => [...list.values()] };
  const routes = new Map(), app = { get: (p, fn) => routes.set(`get ${p}`, fn), post: (p, fn) => routes.set(`post ${p}`, fn) };
  const api = registerDonorSame(app, { db: m0.db, watch, now: () => 2000 });
  const call = (r, req = {}) => { let code = 200, body = null; const res = { status: (c) => { code = c; return res; }, json: (b) => { body = b; return res; } }; routes.get(r)({ query: {}, body: {}, ...req }, res); return { code, ...body }; };
  const say = (key, decision, ...others) => call("post /api/donors/same", { body: { key, others, decision } });
  // before anything is decided: the likely spellings of the tracked donor wait in one list
  let j = call("get /api/donors/joins");
  assert.deepEqual([j.groups, j.apart, j.waiting.map((w) => [w.key, w.other.key, w.other.why])], [[], [], [["RIVERS DANA|TN", "RIVERS DANA|NC", ["same employer"]], ["RIVERS DANA|TN", "RIVERS DANA M MRS|TN", ["same ZIP code", "same employer", "same city"]]]]);
  // "these are all the same person": both joined at one press, and both tracked from now on
  const v = say("RIVERS DANA|TN", "same", "RIVERS DANA|NC", "RIVERS DANA M MRS|TN");
  assert.deepEqual([v.joined.map((x) => x.key), v.likely, log], [["RIVERS DANA|NC", "RIVERS DANA M MRS|TN"], [], ["+RIVERS DANA|NC", "+RIVERS DANA M MRS|TN"]]);
  assert.deepEqual([list.get("RIVERS DANA|NC").displayName, list.get("RIVERS DANA|NC").state], ["RIVERS, DANA", "NC"]);
  j = v.all;
  assert.deepEqual([j.waiting, j.groups.length, j.groups[0].keys.map((k) => k.key), j.groups[0].gifts, j.groups[0].total, j.groups[0].tracked], [[], 1, ["RIVERS DANA|NC", "RIVERS DANA M MRS|TN", "RIVERS DANA|TN"], 4, 7300, true]);
  assert.deepEqual(api.groupOf("RIVERS DANA|NC"), ["RIVERS DANA|NC", "RIVERS DANA M MRS|TN", "RIVERS DANA|TN"]);
  // one spelling separated: it leaves the person and the tracked list; the other join stands
  const sep = say("RIVERS DANA|NC", "separate");
  assert.deepEqual([api.joinedWith("RIVERS DANA|TN"), log.slice(2), sep.all.groups[0].keys.map((k) => k.key), sep.all.waiting.map((w) => w.other.key)], [["RIVERS DANA M MRS|TN"], ["-RIVERS DANA|NC"], ["RIVERS DANA M MRS|TN", "RIVERS DANA|TN"], ["RIVERS DANA|NC"]]);
  // a spelling the reader tracked themself stays tracked when it is separated
  list.set("RIVERS DANA|NC", { donorKey: "RIVERS DANA|NC" }); log.length = 0;
  say("RIVERS DANA|TN", "same", "RIVERS DANA|NC"); say("RIVERS DANA|NC", "separate");
  assert.deepEqual([log, list.has("RIVERS DANA|NC")], [[], true]);
  // kept apart, listed, and undone
  const apart = say("RIVERS DANA|TN", "different", "DANA RIVERS|TN").all.apart;
  assert.deepEqual(apart.map((p) => [p.a.key, p.b.key]), [["DANA RIVERS|TN", "RIVERS DANA|TN"]]);
  assert.deepEqual(say("RIVERS DANA|TN", "", "DANA RIVERS|TN").all.apart, []);
  // two tracked spellings of one name are one question, asked of the one with the most money
  say("RIVERS DANA M MRS|TN", "separate"); say("RIVERS DANA|NC", "separate");
  list.clear(); list.set("RIVERS DANA|TN", { donorKey: "RIVERS DANA|TN" }); list.set("RIVERS DANA M MRS|TN", { donorKey: "RIVERS DANA M MRS|TN" });
  assert.deepEqual(call("get /api/donors/joins").waiting.map((w) => [w.key, w.other.key]), [["RIVERS DANA M MRS|TN", "RIVERS DANA|NC"], ["RIVERS DANA M MRS|TN", "RIVERS DANA|TN"]]);
  // "not the same" is said of the person: once two spellings are joined, a third kept apart from one is kept apart from both
  say("RIVERS DANA|TN", "same", "RIVERS DANA M MRS|TN");
  let apartAll = say("RIVERS DANA|TN", "different", "RIVERS DANA|NC");
  assert.deepEqual([apartAll.all.waiting, apartAll.unlikely.map((x) => [x.key, x.decision]).filter((x) => x[1])], [[], [["RIVERS DANA|NC", "different"]]]);
  assert.deepEqual(call("get /api/donors/variants", { query: { key: "RIVERS DANA M MRS|TN" } }).likely, [], "the other spelling of the person no longer offers it either");
  // joining it after all takes the "not the same" back
  apartAll = say("RIVERS DANA M MRS|TN", "same", "RIVERS DANA|NC");
  assert.deepEqual([apartAll.all.apart, api.joinedWith("RIVERS DANA|TN")], [[], ["RIVERS DANA M MRS|TN", "RIVERS DANA|NC"]]);
  say("RIVERS DANA|NC", "separate"); say("RIVERS DANA M MRS|TN", "separate");
  // a donor nobody tracks: joining its spellings tracks nothing
  list.clear(); log.length = 0; say("RIVERS DANA M MRS|TN", "separate");
  say("RIVERS DANA|TN", "same", "RIVERS DANA|NC");
  assert.deepEqual([log, api.joinedWith("RIVERS DANA|TN")], [[], ["RIVERS DANA|NC"]]);
});
