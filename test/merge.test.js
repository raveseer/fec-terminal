// County and city donors beside state and federal ones: what merges by itself, what waits for a person.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dataDir = process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "fec-test-"));
const db = await import("../server/db.js");
const { createNames } = await import("../server/names.js");
const { registerMerge, weigh, parseLocal, compatible, isPlaceholder, countyFips } = await import("../server/merge.js");
const { registerLocal } = await import("../server/local.js");
const { registerCandidate } = await import("../server/candidate.js");

const routes = {}, app = new Proxy({}, { get: (_t, m) => (p, ...h) => { routes[`${m} ${p}`] = h[h.length - 1]; } });
const call = async (route, req = {}) => { let out, code = 200; const res = { status: (c) => { code = c; return res; }, json: (x) => { out = x; return res; } }; await routes[route]({ query: {}, params: {}, body: {}, ...req }, res); return { code, ...out }; };
registerLocal(app);
const raw = db.rawDb();
db.settingSet("tnZipCounty", JSON.stringify({ 37919: "093", 37201: "037", ...Object.fromEntries([...Array(400)].map((_, i) => [String(38000 + i), "157"])) })); // 093 = Knox

let n = 0;
const gift = (name, zip, amount, over = {}) => ({ source: "fec", subId: `g${++n}`, donorKey: `${name.replace(/[^A-Z0-9 ]/g, " ").replace(/\s+/g, " ").trim()}|${over.state || "TN"}`, donorName: name, state: "TN", zip, amount, recipientId: "C00000001", recipientName: "LEE FOR HOUSE", cycle: "2026", date: "2026-01-02", entityType: "IND", ...over });
db.contribUpsertMany([
  gift("ADAMS, AMY", "37919", 500),                                                  // only one, same county
  gift("BAKER, BOB", "37919", 100), gift("BAKER, BOB T", "37201", 300),               // two people
  gift("CRUZ, CAL", "37919", 900),                                                   // same ZIP as the local record
  gift("DUNN, DEE JR", "37919", 50),                                                 // son; the local donor is SR
  gift("EVANS, EVE", "30301", 70, { state: "GA" }),                                  // another state
  gift("KNOX REALTORS PAC", "37919", 5000, { entityType: "PAC" }),
]);
raw.prepare("INSERT INTO local_filer (filer_id, sub, county, first, last, display, office, status, norm, first_seen, fetched_at) VALUES ('LOCAL-1', 'knoxcountytn', 'Knox', 'Pat', 'Lee', 'Lee, Pat', 'Mayor', 'Active', 'LEE PAT', 1, 1)").run();
const item = raw.prepare("INSERT INTO local_item (sub, filer_id, kind, name, norm, date, amount, source, zip, review, recipient, office) VALUES ('knoxcountytn', 'LOCAL-1', ?, ?, ?, '2023-05-01', ?, 'portal', ?, ?, 'Lee, Pat', 'Mayor')");
for (const [name, amount, zip] of [["Adams, Amy", 25], ["Baker, Bob", 40], ["Cruz, Cal", 60, "37919"], ["Dunn, Dee Sr", 10], ["Evans, Eve", 15], ["Knox Realtors PAC", 1000], ["See Attached", 9999], ["Novak, Ned", 5]])
  item.run("contribution", name, name.toUpperCase().replace(/[^A-Z ]/g, " ").replace(/\b(SR|JR)\b/g, " ").replace(/\s+/g, " ").trim(), amount, zip || null, "ok");
item.run("contribution", "Held, Back", "HELD BACK", 77, null, "pending");
item.run("expenditure", "Sign Shop", "SIGN SHOP", 200, null, "ok");
db.fecCandidateUpsertMany([{ candId: "H1", name: "LEE, PAT", state: "TN", office: "H", district: "02", pcc: "C00000001", lastCycle: "2026" }]);
db.fecCommitteeUpsertMany([{ cmteId: "C00000001", name: "LEE FOR HOUSE", designation: "P", candId: "H1" }]);

const names = createNames({ db: raw, dataDir });
after(() => { names.close(); fs.rmSync(names.dir, { recursive: true, force: true }); });
const merge = registerMerge(app, { db: raw, names });
registerCandidate(app, { fecFetch: async () => { throw new Error("no web"); }, wantsRefresh: () => false, TTL: { tn: 1 }, normalizeDonorKey: (x) => x, normDate: (x) => x, ingestScheduleA: () => {}, moneySearchAll: async () => ({}), tnLedgerData: async () => ({}),
  parseTnContributor: () => ({}), normalizeEmployerName: (x) => x, lobbyIndex: async () => ({}), db: db.rawDb, merge, names });
const page = (over = {}) => call("post /api/tn/candidate/donors", { body: { committees: ["C00000001"], cycles: ["2026"], local: [{ filerId: "LOCAL-1" }], ...over } }).catch((e) => e);
const donor = (p, name) => p.donors.find((d) => d.name.toUpperCase() === name);
const A = "knoxcountytn|ADAMS AMY", B = "knoxcountytn|BAKER BOB";

test("evidence: county, employer, how many share the name", () => {
  const l = (name, over = {}) => ({ p: parseLocal(name), county: "Knox", ...over }), zipCounty = { 37919: "093", 37201: "037" };
  assert.equal(countyFips("Knox County"), "093");
  assert.equal(weigh(l("Adams, Amy"), { p: parseLocal("ADAMS, AMY"), zip: "37919", state: "TN" }, { zipCounty, rivals: 1 }).strength, 3);
  assert.equal(weigh(l("Adams, Amy"), { p: parseLocal("ADAMS, AMY"), zip: "37919", state: "TN" }, { zipCounty, rivals: 6 }).strength, 2);
  const far = weigh(l("Adams, Amy"), { p: parseLocal("ADAMS, AMY"), zip: "37201", state: "TN" }, { zipCounty, rivals: 6 });
  assert.equal(far.strength, 1);
  assert.deepEqual(far.con, ["lives in Davidson County", "6 people by this name in the state and federal records"]);
  assert.equal(weigh(l("Adams, Amy", { employer: "Pilot Inc." }), { p: parseLocal("ADAMS, AMY"), employer: "PILOT", zip: "37919" }, { zipCounty, rivals: 6 }).strength, 3);
  assert.equal(weigh(l("Adams, Amy", { employer: "Retired" }), { p: parseLocal("ADAMS, AMY"), employer: "RETIRED" }, { rivals: 6 }).strength, 1, "retired is not an employer");
  assert.equal(weigh(l("Adams, Amy & Al"), { p: parseLocal("ADAMS, AMY"), zip: "37919" }, { zipCounty, rivals: 1 }).strength, 2, "a couple's entry is never strong");
  assert.equal(weigh(l("Adams, Amy"), { p: parseLocal("ADAMS, AMY"), zip: "37901", city: "Knoxville", state: "TN" }, { zipCounty, cityCounty: { KNOXVILLE: "093" }, rivals: 1 }).strength, 3, "a post-office-box ZIP: the city decides");
  assert.deepEqual([parseLocal("Amazon.com Services, LLC").org, parseLocal("AMAZON.COM SERVICES LLC").org], ["AMAZON COM SERVICES", "AMAZON COM SERVICES"]);
  assert.equal(parseLocal("Coe, Ann").person && parseLocal("PACK, INCA").person, true);
  assert.ok(!compatible(parseLocal("Dunn, Dee Sr"), parseLocal("DUNN, DEE JR")));
  assert.ok(!compatible(parseLocal("Lee, Ann B"), parseLocal("LEE, ANN C")));
  assert.ok(isPlaceholder("SEE ATTACHED LIST") && isPlaceholder("Cash") && isPlaceholder("Unitemized"));
  assert.ok(!isPlaceholder("Cash, Johnny") && !isPlaceholder("Seeley, Ann") && !isPlaceholder("Noneman, Bo"), "people with such names are people");
});

test("the search offers local accounts by name", async () => {
  const f = await call("get /api/tn/candidate/find", { query: { q: "pat lee" } });
  assert.equal(f.federal[0].candId, "H1");
  assert.deepEqual(f.local.map((x) => [x.filerId, x.raised]), [["LOCAL-1", 11154]]);
});

test("name and ZIP merge by themselves; a name alone is only possible", async () => {
  const p = await page();
  assert.deepEqual([donor(p, "CRUZ, CAL").federal, donor(p, "CRUZ, CAL").localAmt, donor(p, "CRUZ, CAL").total], [900, 60, 960]);
  assert.equal(donor(p, "ADAMS, AMY").total, 500, "not added together");
  const alone = p.donors.find((d) => d.local === A);
  assert.deepEqual([alone.localAmt, alone.possible, alone.county], [25, 1, "Knox"]);
  assert.deepEqual(p.queue.items.map((i) => i.name).sort(), ["Adams, Amy", "Baker, Bob", "Evans, Eve", "Knox Realtors PAC"], "not the father, not the placeholder, not a name nobody else has");
  assert.equal(p.queue.items.find((i) => i.local === B).matches.length, 2);
  assert.equal(p.totals.local, 11154);
  assert.deepEqual([p.localAccounts[0].held, p.localAccounts[0].heldAmt], [1, 77]);
  assert.equal(p.totals.both, 1);
});

test("the queue over every county, with the same evidence", async () => {
  assert.equal((await call("get /api/tn/merge/queue")).building, true);
  assert.equal(await names.build(), true, names.state.error || "");
  const q = await call("get /api/tn/merge/queue");
  assert.deepEqual(q.items.map((i) => i.name).sort(), ["Adams, Amy", "Baker, Bob", "Evans, Eve", "Knox Realtors PAC"]);
  assert.deepEqual(q.counts, { strong: 2, fair: 1, weak: 1 });
  assert.equal(q.single, 2);
  assert.equal(q.items.find((i) => i.local === A).to[0].recipient, "Lee, Pat");
  assert.equal((await call("get /api/tn/merge/queue", { query: { strength: "weak" } })).items[0].name, "Evans, Eve");
  assert.equal((await call("get /api/tn/merge/queue", { query: { county: "shelbycountytn" } })).total, 0);
});

test("approving merges everywhere at once; undo takes it back", async () => {
  const key = "ADAMS AMY|TN";
  assert.equal((await call("post /api/tn/merge", { body: { decision: "same", items: [{ local: "knoxcountytn|NOBODY", donor: key }] } })).code, 404);
  assert.equal((await call("post /api/tn/merge", { body: { decision: "same", items: [{ local: A, donor: "MADE UP|TN" }] } })).code, 404);
  const r = await call("post /api/tn/merge", { body: { decision: "same", items: [{ local: A, donor: key }] } });
  assert.equal(r.changed, 1);
  const p = await page();
  assert.deepEqual([donor(p, "ADAMS, AMY").total, donor(p, "ADAMS, AMY").approved, p.donors.some((d) => d.local === A)], [525, 1, false]);
  assert.equal(p.totals.local, 11154, "merging moves money between rows, never adds any");
  assert.ok(!p.queue.items.some((i) => i.local === A));
  assert.equal((await call("get /api/tn/merge/queue")).total, 3);
  assert.equal(merge.localGiftsOf([key]).total, 25);
  assert.equal((await call("get /api/tn/merge/done")).items[0].donorName, "ADAMS, AMY");
  await call("post /api/tn/merge/undo", { body: { batch: r.batch } });
  assert.equal(donor(await page(), "ADAMS, AMY").total, 500);
  assert.equal(merge.localGiftsOf([key]), null);
});

test("ruling out one match keeps the others; ruling out all ends the question", async () => {
  await call("post /api/tn/merge", { body: { decision: "different", items: [{ local: B, donor: "BAKER BOB T|TN" }] } });
  assert.deepEqual((await page()).queue.items.find((i) => i.local === B).matches.map((m) => m.donorKey), ["BAKER BOB|TN"]);
  await call("post /api/tn/merge", { body: { decision: "different", items: [{ local: B }] } });
  assert.ok(!(await page()).queue.items.some((i) => i.local === B));
  assert.ok(!(await call("get /api/tn/merge/queue")).items.some((i) => i.local === B));
});

test("one local donor is one person: a second approval replaces the first", async () => {
  await call("post /api/tn/merge", { body: { decision: "same", items: [{ local: B, donor: "BAKER BOB|TN" }] } });
  await call("post /api/tn/merge", { body: { decision: "same", items: [{ local: B, donor: "BAKER BOB T|TN" }] } });
  const p = await page();
  assert.deepEqual([donor(p, "BAKER, BOB").total, donor(p, "BAKER, BOB T").total], [100, 340]);
});

test("approving all strong matches needs the number that was on screen", async () => {
  assert.equal((await call("post /api/tn/merge/strong", { body: { expect: 99 } })).code, 409);
  const r = await call("post /api/tn/merge/strong", { body: { expect: 2 } });
  assert.equal(r.changed, 2);
  assert.equal((await call("get /api/tn/merge/queue")).counts.strong, 0);
  assert.equal((await call("post /api/tn/merge/undo", { body: { batch: r.batch } })).changed, 2);
});

test("a candidate with only a local account has a page too", async () => {
  const p = await page({ committees: [], cycles: [] });
  assert.equal(p.donors.length, 8);
  assert.equal(p.totals.federal, 0);
});

test("a federal candidate's committees are found by the candidate's id alone, from the stored files", async () => {
  db.fecCandidateUpsertMany([{ candId: "H6TN00901", name: "RIVERS, DANA", state: "TN", office: "H", district: "01", pcc: "C00000901", lastCycle: "2026" },
    { candId: "H6TN00902", name: "FOX, PAT", state: "TN", office: "H", district: "01", lastCycle: "2026" }, { candId: "S6TN00903", name: "ORR, LEE", state: "TN", office: "S", pcc: "C00000905", lastCycle: "2026" }]);
  db.fecCommitteeUpsertMany([{ cmteId: "C00000901", name: "RIVERS FOR CONGRESS", designation: "P", candId: "H6TN00901", lastCycle: "2026" }, { cmteId: "C00000903", name: "RIVERS VICTORY FUND", designation: "J", candId: "H6TN00901", lastCycle: "2024" }]);
  const one = await call("get /api/tn/candidate/committees", { query: { cand: "h6tn00901" } });
  assert.deepEqual([one.candId, one.name], ["H6TN00901", "RIVERS, DANA"]);
  assert.deepEqual(one.committees, [{ id: "C00000901", name: "RIVERS FOR CONGRESS", role: "principal", cycles: ["2026"] }, { id: "C00000903", name: "RIVERS VICTORY FUND", role: "joint fundraising", cycles: ["2024"] }]);
  // a candidate with no committee on file is an empty list, not an error
  assert.deepEqual((await call("get /api/tn/candidate/committees", { query: { cand: "H6TN00902" } })).committees, []);
  // the candidate list names a main committee that the committee file does not have yet: it is still theirs
  assert.deepEqual((await call("get /api/tn/candidate/committees", { query: { cand: "S6TN00903" } })).committees, [{ id: "C00000905", name: "C00000905", role: "principal", cycles: [] }]);
  assert.deepEqual((await call("get /api/tn/candidate/committees", { query: { cand: "H9XX00000" } })).committees, []);
  assert.equal((await call("get /api/tn/candidate/committees", { query: { cand: "not an id" } })).code, 400);
});
