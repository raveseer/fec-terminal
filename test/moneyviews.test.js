// Donor → PAC → candidate, shared addresses, state checkbook payments with PAC gifts and cycles, and late
// county reports: the pure parts first, then the routes on a throwaway database with invented names.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fec-views-"));
process.env.DATA_DIR = dir;
const { rawDb, settingGet, settingSet } = await import("../server/db.js");
const { createNames } = await import("../server/names.js");
const { tiers, registerFlows, P_OWN, P_NONE, P_OTHER } = await import("../server/flows.js");
const { streetKey, addressOf, clearOrg, isPacName, looseKey, nearKey, registerAddresses } = await import("../server/address.js");
const { registerPaid } = await import("../server/paid.js");
const { parsePayments, looksLikePerson, fiscalYearOf, checkbookUrl, AGENCIES } = await import("../server/tnstate.js");
const { registerLocal } = await import("../server/local.js");

const db = rawDb(), names = createNames({ db, dataDir: dir });
after(() => { names.close(); try { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(names.dir, { recursive: true, force: true }); } catch { /* temp */ } });
const routes = {}, app = new Proxy({}, { get: (_t, m) => (p, ...h) => { routes[`${m} ${p}`] = h[h.length - 1]; } });
const call = async (r, { query = {}, body = {} } = {}) => { let code = 200, out; const res = { status: (c) => { code = c; return res; }, json: (x) => { out = x; return res; } }; await routes[r]({ query, body, params: {} }, res); return { code, ...out }; };

test("three columns: a PAC's gifts are split among its donors by share, and the columns add up", () => {
  const gifts = [{ pac: "A", name: "A PAC", kind: "politician", rid: "1", to: "ONE", cyc: "2026", total: 600 }, { pac: "A", name: "A PAC", kind: "politician", rid: "2", to: "TWO", cyc: "2026", total: 400 },
    { pac: "B", name: "B PAC", kind: "interest", own: true, rid: "1", to: "ONE", cyc: "2026", total: 100 }, { pac: "C", name: "C PAC", kind: "unsorted", rid: "2", to: "TWO", cyc: "2026", total: 50 }];
  const shares = (id) => (id === "A" ? new Map([["x", { name: "X CO", share: 0.7 }], ["y", { name: "Y CO", share: 0.2 }], ["z", { name: "Z CO", share: 0.1 }]]) : new Map());
  const t = tiers(gifts, shares);
  assert.equal(t.total, 1150);
  assert.deepEqual(t.sources.map((s) => [s.id, s.total]), [["x", 700], ["y", 200], ["z", 100], [P_OWN, 100], [P_NONE, 50]]);
  assert.deepEqual(t.pacs.map((p) => [p.id, p.total]), [["A", 1000], ["B", 100], ["C", 50]]);
  assert.deepEqual(t.to.map((c) => [c.id, c.total]), [["1", 700], ["2", 450]]);
  for (const col of [t.sources, t.pacs, t.to]) assert.equal(col.reduce((a, x) => a + x.total, 0), 1150, "every column carries the same money");
  assert.equal(t.sp.find((l) => l.s === "x" && l.p === "A").total, 700);
  assert.equal(t.pr.find((l) => l.p === "A" && l.r === "2").total, 400);
  // one donor only: the PACs and candidates shrink to that donor's share, and untraced money drops out
  const y = tiers(gifts, shares, { src: (k) => k === "y" });
  assert.deepEqual([y.total, y.pacs.map((p) => p.total), y.to.map((c) => [c.id, c.total])], [200, [200], [["1", 120], ["2", 80]]]);
  // more names than fit: the smallest are drawn as one bar that says how many it holds
  const few = tiers(gifts, shares, { nSrc: 1, nPac: 1, nTo: 1 });
  assert.deepEqual(few.sources.map((s) => [s.id, s.total, s.other || 0]), [["x", 700, 0], [P_OWN, 100, 0], [P_NONE, 50, 0], [P_OTHER, 300, 2]]);
  assert.deepEqual([few.pacs.map((p) => p.name), few.counts], [["A PAC", "2 other PACs"], { sources: 3, pacs: 3, to: 2 }]);
  assert.equal(few.sp.reduce((a, l) => a + l.total, 0), 1150);
});

test("an address is read off a report line and written one way", () => {
  assert.deepEqual(addressOf("RIVER BEND HOLDINGS LLC | 500 Church Street | Suite 200 | NASHVILLE, TN 37219 | | "), { street: "500 Church Street Suite 200", city: "NASHVILLE", state: "TN", zip: "37219" });
  assert.equal(addressOf("NO STREET LLC | NASHVILLE, TN 37219"), null);
  assert.deepEqual(streetKey("500 Church Street, Suite 200", "37219-1234"), { key: "500 CHURCH ST|37219", unit: "200", line: "500 CHURCH ST" });
  assert.deepEqual([streetKey("500 CHURCH ST STE310", "37219").key, streetKey("500 church st. #4", "37219").unit, streetKey("500 Church St 3rd Floor", "37219").unit], ["500 CHURCH ST|37219", "4", "3"]);
  assert.equal(streetKey("P.O. Box 12", "37201").key, "PO BOX 12|37201");
  assert.deepEqual([streetKey("Main Street", "37201"), streetKey("12 Main St", "")], [null, null], "no house number or no ZIP: too vague to group on");
  assert.deepEqual([clearOrg("RIVER BEND HOLDINGS LLC"), clearOrg("LONE OAK FARMS"), clearOrg("DOE, JOHN", "IND"), clearOrg("DOE, JOHN"), clearOrg("Jane Roe")], [true, true, false, false, false]);
  assert.deepEqual([isPacName("SAMPAC"), isPacName("RIVER BEND HOLDINGS LLC")], [true, false]);
  // one company written several ways is one; sister companies stay apart
  assert.equal(new Set(["HOLLOW CREEK & COMPANY", "HOLLOW CREEK & COMPANY INC (LLC)", "Hollow Creek & Co. Inc. LLC"].map(looseKey)).size, 1);
  assert.notEqual(looseKey("RIVER BEND HOLDINGS LLC"), looseKey("RIVER BEND DEVELOPMENT LLC"));
  assert.deepEqual([nearKey("HOLLOWCREEKMANAGEMENT", "HOLOWCREEKMANAGEMENT"), nearKey("HOLLOWCREEKMANAGEMENT", "HOLLOWCREEKMANAGEMENTS"), nearKey("HOLLOWCREEKMANAGEMENT", "HOLLOWBROOKMANAGEMENT"), nearKey("ABCD", "ABCE")], [true, true, false, false]);
});

test("the state checkbook export is read by its column names, and names that read as people are left out", () => {
  const rows = [["Vendor", "Year of Fiscal Year Date", "Sum of Monetary Amount"], ["ACME ROAD BUILDERS LLC", "2026", "1,000.50"], ["ACME ROAD BUILDERS LLC", "2026", "2"], ["", "2026", "5"], ["OLD CO", "2025", "-10"]];
  assert.deepEqual(parsePayments(rows), [{ fy: 2026, vendor: "ACME ROAD BUILDERS LLC", amount: 1002.5 }, { fy: 2025, vendor: "OLD CO", amount: -10 }]);
  assert.throws(() => parsePayments([["Payee", "Year", "Amount"]]), /layout has changed/);
  const given = new Set(["JOHN", "MARY"]);
  assert.deepEqual(["SMITH, JOHN", "John Smith", "Mary Q Jones", "Youth Villages", "John Smith LLC", "JOHN SMITH & SONS", "Mary Jones Consulting", "City of Oakville", "Zed Smith"].map((n) => looksLikePerson(n, given)), [true, true, true, false, false, false, false, false, false]);
  // with last names known too, a place or a business that starts with a first name is kept
  const family = new Set(["SMITH", "JONES", "HOUSE"]);
  assert.deepEqual(["John Smith", "Jones, Mary Q Jr", "John Halfway House", "Mary Peay Univ", "John Zed"].map((n) => looksLikePerson(n, given, family)), [true, true, false, false, false]);
  assert.deepEqual([fiscalYearOf(Date.UTC(2026, 11, 21)), fiscalYearOf(Date.UTC(2026, 5, 30))], [2027, 2026], "a fiscal year runs July to June and is named by the year it ends");
  assert.equal(AGENCIES.length, 56);
  assert.match(checkbookUrl(2026), /VendorDetailPhone\.csv\?:maxrows=0&year\(Fiscal%20Year%20Date\)=2026&Agency=.*Children%27s%20Services,/);
});

// ---- the routes ----
db.exec(`CREATE TABLE IF NOT EXISTS tn_incentive (id INTEGER PRIMARY KEY, company TEXT NOT NULL, norm TEXT, landed TEXT, capital REAL, jobs_incent INTEGER, jobs_new INTEGER, type TEXT, county TEXT, tier TEXT, fjtap REAL, fidp REAL, ed REAL, total REAL, status TEXT NOT NULL, fetched_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS tn_contract (contract TEXT NOT NULL, supplier TEXT NOT NULL, norm TEXT, type TEXT, descr TEXT, begin TEXT, expire TEXT, amount REAL, local_avail TEXT, fetched_at INTEGER NOT NULL, PRIMARY KEY (contract, supplier));
  CREATE TABLE IF NOT EXISTS tn_payment (vendor TEXT NOT NULL, okey TEXT, fy INTEGER NOT NULL, amount REAL NOT NULL, fetched_at INTEGER NOT NULL, PRIMARY KEY (vendor, fy));`);
const { orgKey } = await import("../server/paid.js");
db.prepare("INSERT INTO tn_contract VALUES ('1', 'ACME ROAD BUILDERS LLC', '', '', 'Paving', '2025-04-01', '2030-01-01', 500000, '', 1)").run();
for (const [v, fy, amt] of [["Acme Road Builders LLC", 2025, 120000], ["Acme Road Builders LLC", 2026, 80000], ["Big Brewing Company", 2026, 5000]]) db.prepare("INSERT INTO tn_payment VALUES (?, ?, ?, ?, 1)").run(v, orgKey(v), fy, amt);
const ent = db.prepare("INSERT INTO tn_entity (tn_id, year, kind, name, party, office, district, officers, first_seen, fetched_at) VALUES (?, '2026', ?, ?, ?, ?, ?, ?, 1, 1)");
ent.run("10", "candidate", "DOE, JANE Q.", "Republican", "Senate", "07", null);
ent.run("11", "candidate", "SPEAKER, SAM", "Republican", "House of Representatives", "08", null);
ent.run("20", "pac", "SAMPAC", null, "PAC", null, "SAMUEL SPEAKER");
ent.run("21", "pac", "HOUSE MAJORITY CAUCUS", null, "PAC", null, "");
ent.run("22", "pac", "ACME HOSPITAL PAC", null, "PAC", null, "");
const row = db.prepare("INSERT INTO contributions (source, sub_id, kind, donor_key, donor_name, employer, entity_type, recipient_id, date, cycle, amount, memo, first_seen, fetched_at) VALUES ('tn', ?, 'contribution', ?, ?, ?, ?, ?, ?, ?, ?, 0, 1, 1)");
let n = 0;
const give = (to, name, amount, { employer = null, type = null, date = "2026-03-01", sub = `g${++n}:c0` } = {}) => row.run(sub, `${name.replace(/[^A-Z ]/g, " ").replace(/\s+/g, " ").trim()}|TN`, name, employer, type, to, date, String(Number(date.slice(0, 4)) + (Number(date.slice(0, 4)) % 2)), amount);
// two reports as the state stores them: the line each gift came from carries the donor's address
const line = (name, street, city = "NASHVILLE, TN 37219", rest = "") => ({ name, contributor: `${name} | ${street} | ${city}${rest}` });
db.prepare("INSERT INTO tn_report_detail (report_id, tn_id, contribs_json, fetched_at) VALUES ('600', '10', ?, 1)").run(JSON.stringify([line("RIVER BEND HOLDINGS LLC", "500 Church Street | Suite 200"), line("RIVER BEND DEVELOPMENT LLC", "500 CHURCH ST STE 310"), line("LONE OAK FARMS LLC", "9 Oak Rd", "COLUMBIA, TN 38401"), line("DOE, JOHN", "500 Church Street", undefined, " | Engineer | River Bend"), line("SAMPAC", "1 Capitol Way", "NASHVILLE, TN 37201")]));
db.prepare("INSERT INTO tn_report_detail (report_id, tn_id, contribs_json, fetched_at) VALUES ('601', '11', ?, 1)").run(JSON.stringify([line("RIVER BEND HOLDINGS LLC", "500 Church St., Ste 200"), line("ACME ROAD BUILDERS LLC", "77 Quarry Ln", "KNOXVILLE, TN 37902")]));
give("10", "RIVER BEND HOLDINGS LLC", 1600, { sub: "600:c0" }); give("10", "RIVER BEND DEVELOPMENT LLC", 1600, { sub: "600:c1" }); give("10", "LONE OAK FARMS LLC", 100, { sub: "600:c2" });
give("10", "DOE, JOHN", 75, { sub: "600:c3", type: "IND", employer: "River Bend" }); give("10", "SAMPAC", 1000, { sub: "600:c4" });
give("11", "River Bend Holdings, L.L.C.", 500, { sub: "601:c0" }); give("11", "ACME ROAD BUILDERS LLC", 250, { sub: "601:c1" });
give("11", "ACME ROAD BUILDERS LLC", 300, { date: "2023-05-01" });
// SAMPAC is filled 3:1 by a brewer and the caucus; the caucus half and half by a bank and a road builder
give("20", "BIG BREWING COMPANY", 750); give("20", "HOUSE MAJORITY CAUCUS", 250); give("21", "FIRST BANK OF TENNESSEE", 1000); give("21", "ACME ROAD BUILDERS LLC", 1000);
give("22", "NURSE, NAN", 50, { type: "IND", employer: "Acme Hospital" }); // staff paying into the company's own PAC
give("10", "ACME HOSPITAL PAC", 500); give("11", "SAMPAC", 200);

test("the index builds, and money is followed from donor through PAC to candidate", async () => {
  registerFlows(app, { db, names, settingGet }); registerAddresses(app, { names, settingGet }); registerPaid(app, { db, names });
  assert.equal(await names.build(), true);
  const t = await call("get /api/tn/flow/through", { query: { cycle: "2026" } });
  assert.equal(t.total, 1700);
  assert.deepEqual(t.sources.map((s) => [s.name, s.total]), [["BIG BREWING COMPANY", 900], ["FIRST BANK OF TENNESSEE", 150], ["ACME ROAD BUILDERS LLC", 150], ["Company and trade PACs’ own money", 500]]);
  assert.deepEqual(t.pacs.map((p) => [p.name, p.total]), [["SAMPAC", 1200], ["ACME HOSPITAL PAC", 500]]);
  assert.deepEqual(t.to.map((c) => [c.name, c.total]), [["DOE, JANE Q.", 1500], ["SPEAKER, SAM", 200]]);
  // one candidate
  const one = await call("get /api/tn/flow/through", { query: { cycle: "2026", rid: "11" } });
  assert.deepEqual([one.total, one.sources.map((s) => s.total), one.focus.to], [200, [150, 25, 25], ["SPEAKER, SAM"]]);
  // one donor: only its share of each PAC's gifts
  const brewer = t.sources[0].id, b = await call("get /api/tn/flow/through", { query: { cycle: "2026", src: brewer } });
  assert.deepEqual([b.total, b.to.map((c) => [c.name, c.total]), b.focus.src], [900, [["DOE, JANE Q.", 750], ["SPEAKER, SAM", 150]], "BIG BREWING COMPANY"]);
  assert.equal((await call("get /api/tn/flow/through", { query: { cycle: "2026", q: "bank" } })).total, 150);
  assert.equal((await call("get /api/tn/flow/through", { query: { cycle: "2026", kind: "interest" } })).total, 500);
  assert.equal((await call("get /api/tn/flow/through", { query: { cycle: "2024" } })).total, 0);
});

test("companies at one street address are grouped; a person at that address and a lone company are not", async () => {
  const a = await call("get /api/tn/flow/addresses", { query: { cycle: "2026" } });
  // narrowed to the counties picked on the map: an address is placed by its ZIP code, with a made-up list of which county each lies in
  settingSet("tnZipCounty", JSON.stringify({ 37219: "037", 37902: "093" }));
  const here = await call("get /api/tn/flow/addresses", { query: { cycle: "2026", counties: "Davidson" } }), there = await call("get /api/tn/flow/addresses", { query: { cycle: "2026", counties: "Knox" } });
  assert.deepEqual([a.place, here.total, here.amount, here.place.counties, here.place.total, here.rows[0].zip, "co" in here.rows[0]], [null, a.total, a.amount, ["Davidson"], a.amount, "37219", false]);
  assert.deepEqual([there.total, there.amount, there.place.total, there.place.elsewhere.total], [0, 0, 0, a.amount], "none in Knox County: nothing, and the page says how much lies elsewhere");
  assert.deepEqual(a.rows.map((g) => [g.line, g.zip, g.orgs, g.names, g.total, g.gifts, g.recipients, g.together]), [["500 CHURCH ST", "37219", 2, ["RIVER BEND HOLDINGS LLC", "RIVER BEND DEVELOPMENT LLC"], 3700, 3, 2, 2]]);
  const d = await call("get /api/tn/flow/address", { query: { key: a.rows[0].key, cycle: "2026" } });
  assert.deepEqual(d.members.map((m) => [m.names.length, m.total, m.units]), [[2, 2100, ["200"]], [1, 1600, ["310"]]], "the same company spelled two ways is one member");
  assert.deepEqual(d.recipients.map((r) => [r.name, r.from, r.total]), [["DOE, JANE Q.", 2, 3200], ["SPEAKER, SAM", 1, 500]]);
  assert.equal((await call("get /api/tn/flow/addresses", { query: { cycle: "2024" } })).total, 0);
  assert.equal((await call("get /api/tn/flow/addresses", { query: { cycle: "2026", pacs: "1", topacs: "1" } })).total, 1, "counting PACs adds no group here: SAMPAC is alone at its address");
  assert.equal((await call("get /api/tn/flow/addresses", { query: { cycle: "2026", q: "quarry" } })).total, 0);
  assert.equal((await call("get /api/tn/flow/address", { query: { key: "nowhere" } })).code, 404);
});

test("a company's payments from the state checkbook, its gifts to politicians' PACs, and one cycle at a time", async () => {
  const all = await call("get /api/tn/paid");
  const pick = (d) => Object.fromEntries(d.rows.map((r) => [r.name, [r.given, r.toPacs, r.paid, r.contracts]]));
  assert.deepEqual(pick(all), { "ACME ROAD BUILDERS LLC": [1550, 1000, 200000, 1], "Big Brewing Company": [750, 750, 5000, 0] });
  assert.deepEqual([all.cycles, all.paidYears], [["2026", "2024"], null]);
  assert.deepEqual(pick(await call("get /api/tn/paid", { query: { cycle: "2026" } })), { "ACME ROAD BUILDERS LLC": [1250, 1000, 200000, 1], "Big Brewing Company": [750, 750, 5000, 0] });
  const old = await call("get /api/tn/paid", { query: { cycle: "2024" } });
  assert.deepEqual([pick(old), old.paidYears], [{ "ACME ROAD BUILDERS LLC": [300, 0, 0, 1] }, [2023, 2024]]);
  assert.deepEqual(pick(await call("get /api/tn/paid", { query: { to: "cand" } })), { "ACME ROAD BUILDERS LLC": [550, 0, 200000, 1] });
  assert.deepEqual(pick(await call("get /api/tn/paid", { query: { to: "pac", sort: "paid" } })), { "ACME ROAD BUILDERS LLC": [1000, 1000, 200000, 1], "Big Brewing Company": [750, 750, 5000, 0] });
  assert.deepEqual(Object.keys(pick(await call("get /api/tn/paid", { query: { min: "100000" } }))), ["ACME ROAD BUILDERS LLC"], "a name the state pays only a little can be left out");
  const c = await call("get /api/tn/paid/company", { query: { key: all.rows.find((r) => r.contracts).key } });
  assert.deepEqual([c.paid, c.paidBy, c.toPacs], [200000, [{ fy: 2026, amount: 80000 }, { fy: 2025, amount: 120000 }], 1000]);
  assert.deepEqual(c.list.filter((g) => g.pac).map((g) => [g.recipient, g.amount]), [["HOUSE MAJORITY CAUCUS", 1000]]);
  assert.equal(names.handle().prepare("SELECT COUNT(*) n FROM pgift WHERE rid = '22'").get().n, 0, "staff paying into their company's own PAC is not a gift to a politician");
});

test("late county reports list every late gift once, with what became of it", async () => {
  registerLocal(app);
  db.prepare("INSERT OR IGNORE INTO local_source (sub, county) VALUES ('knoxcountytn', 'Knox')").run();
  db.prepare("INSERT INTO local_filer (filer_id, sub, county, first, last, display, office, status, norm, first_seen, fetched_at) VALUES ('F1', 'knoxcountytn', 'Knox', 'Ann', 'Lee', 'Lee, Ann', 'Mayor', 'Active', 'LEE ANN', 1, 1)").run();
  const doc = db.prepare("INSERT INTO local_doc (doc_id, filer_id, sub, name, kind, submitted, efiled, extract_status, first_seen) VALUES (?, 'F1', 'knoxcountytn', ?, ?, ?, 0, ?, 1)");
  doc.run("L1", "Interim Report", "interim", "2026-07-30", "done"); doc.run("L2", "Interim Report", "interim", "2024-07-28", "none"); doc.run("R1", "Pre-General", "cfd", "2026-10-01", "done");
  const item = db.prepare("INSERT INTO local_item (doc_id, sub, filer_id, kind, name, norm, date, amount, source, review) VALUES (?, 'knoxcountytn', 'F1', ?, ?, ?, ?, ?, 'ocr', ?)");
  item.run("L1", "contribution", "BIG BREWING COMPANY", "BIG BREWING COMPANY", "2026-07-29", 5000, "ok"); item.run("L1", "contribution", "RAY, BOB", "RAY BOB", "2026-07-28", 2500, "pending");
  item.run("L1", "loan", "LEE, ANN", "LEE ANN", "2026-07-29", 9000, "repeat"); item.run("L1", "contribution", "TYPO", "TYPO", "2026-07-29", 1, "rejected"); item.run("L1", "expenditure", "AD SHOP", "AD SHOP", "2026-07-29", 700, "ok");
  item.run("R1", "contribution", "LATER, LOU", "LATER LOU", "2026-09-01", 40, "ok");
  const d = await call("get /api/tn/local/late");
  assert.deepEqual(d.gifts.map((g) => [g.name, g.amount, g.became, g.filer, g.county]), [["LEE, ANN", 9000, "repeat", "Lee, Ann", "Knox"], ["BIG BREWING COMPANY", 5000, "counted", "Lee, Ann", "Knox"], ["RAY, BOB", 2500, "held", "Lee, Ann", "Knox"]]);
  assert.deepEqual([d.totals.reports, d.totals.read, d.totals.unread, d.totals.gifts, d.totals.amount, d.totals.held, d.totals.heldAmount, d.totals.repeat, d.years], [2, 1, 1, 3, 16500, 1, 2500, 1, ["2026", "2024"]]);
  assert.deepEqual(d.reports.map((r) => [r.id, r.gifts, r.total, r.biggest, r.held]), [["L1", 3, 16500, 9000, 1], ["L2", 0, 0, 0, 0]]);
  const big = await call("get /api/tn/local/late", { query: { min: "5000", q: "brewing", year: "2026" } });
  assert.deepEqual([big.gifts.map((g) => g.name), big.totals.amount, big.totals.reports], [["BIG BREWING COMPANY"], 5000, 1]);
});
