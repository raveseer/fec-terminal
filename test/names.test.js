// The name index, built by its real builder from a throwaway database.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dataDir = process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "fec-test-"));
const db = await import("../server/db.js");
const { createNames, wordsOf, parseQuery, matches } = await import("../server/names.js");
await import("../server/local.js").then((m) => m.registerLocal(new Proxy({}, { get: () => () => {} }))); // creates the local tables

let n = 0;
const gift = (name, state, amount, over = {}) => ({ source: "fec", subId: `g${++n}`, donorKey: `${name.replace(/[^A-Z0-9 ]/g, " ").replace(/\s+/g, " ").trim()}|${state}`, donorName: name, state, amount, recipientId: "C1", recipientName: "C1", cycle: "2026", date: "2026-01-02", ...over });
db.contribUpsertMany([gift("SMITH, JOHN", "TN", 100), gift("SMITH, JOHN", "TN", 50, { source: "tn", recipientId: "77" }), gift("SMITHSON, ANN", "TN", 5000, { employer: "PILOT" }), gift("O'BRIEN, PAT", "KY", 30),
  gift("JOHNSON, SMITH", "GA", 10, { employer: "ACME" }), gift("GOLDSMITH, LEE", "TN", 70), gift("SMITH, JANE", "TN", 900, { memo: 1 }), gift("NUÑEZ, JOSÉ", "TN", 20)]);
db.fecCandidateUpsertMany([{ candId: "H1", name: "SMITH, OLD", state: "TN", office: "H", district: "01", pcc: "C1", lastCycle: "2024" }, { candId: "S2", name: "SMITH, OTHER", state: "OH", office: "S", lastCycle: "2026" }]);
const raw = db.rawDb();
raw.prepare("INSERT INTO local_filer (filer_id, sub, county, display, office, status, norm, first_seen, fetched_at) VALUES ('F1', 'knoxcountytn', 'Knox', 'SMITH, PEG', 'Mayor', 'Active', 'SMITH PEG', 1, 1)").run();
raw.prepare("INSERT INTO local_item (sub, filer_id, kind, name, norm, amount, source, review) VALUES ('knoxcountytn', 'F1', 'contribution', 'SMITH, ZED', 'SMITH ZED', 40, 'portal', 'ok'), ('knoxcountytn', 'F1', 'contribution', 'SMITH, HELD', 'SMITH HELD', 40, 'ocr', 'pending')").run();

const names = createNames({ db: raw, dataDir });
after(() => { names.close(); fs.rmSync(names.dir, { recursive: true, force: true }); });

test("words: accents, apostrophes and word order do not matter", () => {
  assert.equal(wordsOf(["O'Brien, José"]), "O BRIEN JOSE OBRIEN");
  assert.deepEqual(parseQuery("smith  j"), { words: ["SMITH"], letters: ["J"] });
  assert.ok(matches("SMITH JOHN", parseQuery("joh smi")));
  assert.ok(!matches("GOLDSMITH LEE", parseQuery("smith")), "the start of a word, not its middle");
});

test("before the index is built, searches read the tables", () => {
  assert.equal(names.find("donor", "smith", 5), null);
  assert.ok(db.contribDonorGroups({ q: "smith john" }).some((d) => d.name === "SMITH, JOHN"));
});

test("the index answers by kind, biggest first, with totals from every source", async () => {
  assert.equal(await names.build(), true, names.state.error || "");
  db.setNameIndex(names);
  const donors = names.find("donor", "smith", 10);
  assert.deepEqual(donors.map((d) => d.name), ["SMITHSON, ANN", "SMITH, JOHN", "JOHNSON, SMITH"], "memo entries add nothing; GOLDSMITH does not start with it");
  assert.deepEqual([donors[1].total, donors[1].n, donors[1].src], [150, 2, "fec,tn"]);
  assert.deepEqual(names.find("donor", "smith j", 10).map((d) => d.name), ["SMITH, JOHN", "JOHNSON, SMITH"]);
  assert.equal(names.find("donor", "obrien", 5)[0].name, "O'BRIEN, PAT");
  assert.equal(names.find("donor", "o'brien", 5).length, 1);
  assert.equal(names.find("donor", "nunez jose", 5).length, 1);
  assert.deepEqual(names.find("donor", "j", 5), [], "one letter alone is not a search");
  assert.deepEqual(names.find("donor", '"; DROP* OR (', 5), []);
  assert.deepEqual(names.find("cand", "smith", 5).map((c) => c.key), ["H1", "S2"], "Tennessee first");
  assert.equal(names.find("local", "smith", 5)[0].county, "Knox");
  assert.deepEqual(names.find("localdonor", "smith", 5).map((d) => d.name), ["SMITH, ZED"], "entries waiting for review are left out");
  assert.equal(names.find("donor", "smith", 1).length, 1);
});

test("a donor stored after the build is found at once, with live totals", () => {
  db.contribUpsertMany([gift("SMITHERS, WAYLON", "TN", 7777), gift("SMITH, JOHN", "TN", 1000)]);
  assert.ok(names.freshDonorKeys("smithers").length === 1);
  const groups = db.contribDonorGroups({ q: "smith" });
  assert.deepEqual(groups.slice(0, 3).map((d) => [d.name, d.total]), [["SMITHERS, WAYLON", 7777], ["SMITHSON, ANN", 5000], ["SMITH, JOHN", 1150]]);
});

test("state and employer narrow a name search; letters from inside a name still work", () => {
  assert.deepEqual(db.contribDonorGroups({ q: "smith", employer: "acme" }).map((d) => d.name), ["JOHNSON, SMITH"]);
  assert.deepEqual(db.contribDonorGroups({ q: "smith", state: "ga" }).map((d) => d.name), ["JOHNSON, SMITH"]);
  assert.deepEqual(db.contribDonorGroups({ q: "oldsmi" }).map((d) => d.name), ["GOLDSMITH, LEE"]);
  assert.deepEqual(db.contribDonorGroups({ q: "nobody" }), []);
  assert.equal(db.contribFieldAgg({ q: "pilo" }).donors[0].name, "SMITHSON, ANN");
  assert.equal(db.contribFieldAgg({ q: "nothing like it" }).totals.count, 0);
});

test("near misses for a misspelled name", () => {
  assert.ok(names.nearDonors("smithsen").some((d) => d.name === "SMITHSON, ANN"));
});

test("candidate search uses stored records, and the web only when asked", async () => {
  const { registerCandidate } = await import("../server/candidate.js");
  const routes = {};
  let asked = 0;
  registerCandidate(new Proxy({}, { get: (_t, m) => (p, h) => { routes[`${m} ${p}`] = h; } }), {
    fecFetch: async (p) => { asked++; if (p === "candidates/search/") return { results: [{ candidate_id: "H1", name: "SMITH, OLD", office: "H", district: "01", cycles: [2022, 2024], candidate_status: "C", principal_committees: [{ committee_id: "C1", name: "SMITH FOR HOUSE", cycles: [2024] }] }] }; return { results: p === "committees/" ? [{ committee_id: "C9", name: "SMITH PAC", cycles: [2024] }] : [] }; },
    wantsRefresh: () => false, TTL: { tn: 1 }, normalizeDonorKey: (x) => x, normDate: (x) => x, ingestScheduleA: () => {}, moneySearchAll: async () => ({}), tnLedgerData: async () => ({}), parseTnContributor: () => ({}), normalizeEmployerName: (x) => x, lobbyIndex: async () => ({}) });
  const find = async (query) => { let out; await routes["get /api/tn/candidate/find"]({ query }, { json: (x) => { out = x; }, status: () => ({ json: (x) => { out = x; } }) }); return out; };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("no network in tests"); };
  try {
    const stored = await find({ q: "old smith" });
    assert.equal(asked, 0, "no request leaves the app");
    assert.deepEqual([stored.stored, stored.federal.length, stored.federal[0].committees[0].id, stored.federal[0].checkedAt], [true, 1, "C1", null]);
    assert.deepEqual(stored.federal[0].cycles, ["2026", "2024"]);
    const web = await find({ q: "smith old", web: "1" });
    assert.ok(asked > 0);
    assert.deepEqual(web.federal[0].committees.map((c) => c.role), ["principal", "leadership PAC"]);
    assert.match(web.notes.join(), /State lookup failed/);
    const before = asked, again = await find({ q: "smith old" });
    assert.equal(asked, before);
    assert.deepEqual(again.federal[0].committees.map((c) => c.id), ["C1", "C9"], "what the FEC said is remembered");
    assert.ok(again.checkedAt > 0);
  } finally { globalThis.fetch = realFetch; }
});

test("a second build replaces the first: new donors move into it, the old file goes", async () => {
  const before = fs.readdirSync(names.dir);
  assert.equal(await names.build(), true);
  const now = fs.readdirSync(names.dir);
  assert.equal(now.length, 1);
  assert.notDeepEqual(now, before);
  assert.deepEqual(names.freshDonorKeys("smithers"), []);
  assert.equal(names.find("donor", "smithers", 5)[0].total, 7777);
});
