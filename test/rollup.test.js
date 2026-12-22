// One stored figure per account and cycle: the rules first, then a throwaway database with invented names,
// built into the index the way the app builds it, and read back through the routes the pages use.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fec-roll-"));
process.env.DATA_DIR = dir;
const { rawDb } = await import("../server/db.js");
const { createNames } = await import("../server/names.js");
const { periodOf, isCycle, latestVersions, reportYear, addRolls, localCycleOf, localCycleSql, registerRollup } = await import("../server/rollup.js");
const { registerLocal } = await import("../server/local.js");

const db = rawDb(), names = createNames({ db, dataDir: dir });
after(() => { names.close(); try { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(names.dir, { recursive: true, force: true }); } catch { /* temp */ } });
const routes = {}, app = new Proxy({}, { get: (_t, m) => (p, ...h) => { routes[`${m} ${p}`] = h[h.length - 1]; } });
const call = async (r, { query = {}, body = {}, params = {} } = {}) => { let code = 200, out; const res = { status: (c) => { code = c; return res; }, json: (x) => { out = x; return res; } }; await routes[r]({ query, body, params }, res); return { code, ...out }; };

test("a cycle is two calendar years, named by the even year it ends in", () => {
  assert.deepEqual(periodOf("2026"), { cycle: "2026", label: "2025–2026", from: "2025-01-01", to: "2026-12-31" });
  assert.equal(periodOf("").label, "All years on file");
  assert.equal(periodOf("2025").cycle, "", "an odd year is not a cycle");
  assert.deepEqual([isCycle("2024"), isCycle(2026), isCycle("2025"), isCycle(""), isCycle("abcd")], [true, true, false, false, false]);
});

test("an amended state report replaces the one it amends, with or without an election", () => {
  const list = [
    { report_id: "1", election: "2026", report_name: "2nd Quarter 2026", amended: null, submitted: "07/10/2026" },
    { report_id: "2", election: "2026", report_name: "2nd Quarter 2026", amended: "Y", submitted: "07/13/2026" },
    { report_id: "3", election: null, report_name: "Annual Mid Year Supplemental 2023", amended: "Y", submitted: "02/02/2024" }, // a PAC: no election
    { report_id: "4", election: null, report_name: "Annual Mid Year Supplemental 2023", amended: null, submitted: "07/29/2023" },
    { report_id: "5", election: null, report_name: "2nd Quarter 2024", amended: null, submitted: "07/10/2024" },
    { report_id: "6", election: null, report_name: "2nd Quarter 2024", amended: null, submitted: "07/12/2024" }, // sent in twice: the later one
    { report_id: "7", election: "2026", report_name: "", amended: null, submitted: "01/02/2026" }, // no name: kept as it is
  ];
  assert.deepEqual(latestVersions(list).map((r) => r.report_id).sort(), ["2", "3", "6", "7"]);
  assert.deepEqual([reportYear({ report_name: "4th Quarter 2024", submitted: "01/20/2025" }), reportYear({ report_name: "Pre-Primary", election: "2026" }), reportYear({ report_name: "Pre-General", submitted: "10/27/2022" }), reportYear({})], ["2024", "2026", "2022", ""]);
});

test("a county row belongs to the cycle of its own date, else of the report it is in", () => {
  assert.equal(localCycleOf("2025-03-01", "2024-06-30", "", ""), "2026");
  assert.equal(localCycleOf("", "2024-06-30", "2024-01-01", "2024-07-10"), "2024");
  assert.equal(localCycleOf("92022-06-2", "", "2023-01-16", "2023-07-10"), "2024", "a date that cannot be read is passed over");
  assert.equal(localCycleOf(null, null, null, "2021-11-02T10:00:00"), "2022");
  assert.equal(localCycleOf("", "", "", ""), "");
});

test("lines add up; the balance on hand is the newest cycle's", () => {
  const sum = addRolls([{ cycle: "2024", itemizedIn: 10.1, gifts: 2, itemizedOut: 1, payments: 1, reportedIn: 12, reportedOut: 3, cash: 9, reports: 2, listed: 2, first: "2023-02-01", last: "2024-03-01" },
    { cycle: "2026", itemizedIn: 5.2, gifts: 1, itemizedOut: 0, payments: 0, reportedIn: null, reportedOut: null, cash: 4, reports: 0, listed: 1, first: "2025-02-01", last: "2025-03-01" }]);
  assert.deepEqual([sum.itemizedIn, sum.gifts, sum.reportedIn, sum.reportedOut, sum.cash, sum.reports, sum.listed, sum.first, sum.last], [15.3, 3, 12, 3, 4, 2, 3, "2023-02-01", "2025-03-01"]);
  assert.equal(addRolls([]).reportedIn, null, "nothing reported is not the same as zero reported");
});

// ---- a small database ----
db.prepare("INSERT INTO tn_entity (tn_id, year, kind, name, party, office, district, first_seen, fetched_at) VALUES ('10', '2026', 'candidate', 'RIVERS, DANA', 'R', 'Senate', '7', 1, 1)").run();
db.prepare("INSERT INTO tn_entity (tn_id, year, kind, name, first_seen, fetched_at) VALUES ('20', '', 'pac', 'MADE UP BUILDERS PAC', 1, 1)").run();
const gift = db.prepare("INSERT INTO contributions (source, sub_id, kind, donor_key, donor_name, recipient_id, date, cycle, amount, memo, first_seen, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1)");
let n = 0;
const add = (source, kind, to, date, cycle, amount, memo = 0) => gift.run(source, `r${++n}`, kind, `DONOR ${n}|TN`, `DONOR ${n}`, to, date, cycle, amount, memo);
add("tn", "contribution", "10", "2025-03-01", "2025", 1000);  // 2026 cycle by its date
add("tn", "contribution", "10", "2026-08-01", "2026", 500);
add("tn", "contribution", "10", "2023-05-05", "2023", 250);   // 2024 cycle
add("tn", "contribution", "10", "", "2021", 75);              // no date: the report's year → 2022
add("tn", "contribution", "10", "2026-08-02", "2026", 9999, 1); // a memo line never counts
add("tn", "disbursement", "10", "2026-02-02", "2026", 300);
add("fec", "contribution", "C00000001", "2025-01-15", "2026", 2000);
add("fec", "contribution", "C00000001", "2024-12-31", "2026", 100); // the FEC filed it under 2026: that decides
add("fec", "contribution", "C00000001", "2023-06-01", "2024", 40);
add("fec", "disbursement", "C00000001", "2025-02-01", "2026", 77);  // left out: the FEC's own file has this committee's 2026 payments
add("fec", "disbursement", "C00000001", "2023-02-01", "2024", 33);  // kept: the file has nothing for 2024
db.exec("CREATE TABLE IF NOT EXISTS fec_spend (sub_id TEXT PRIMARY KEY, cmte_id TEXT NOT NULL, cycle TEXT NOT NULL, date TEXT, amount REAL, payee TEXT, purpose TEXT, memo INTEGER DEFAULT 0)");
const spendCols = db.prepare("PRAGMA table_info(fec_spend)").all().map((c) => c.name);
const spend = (id, cmte, cycle, date, amount, memo = 0) => { const row = { sub_id: id, cmte_id: cmte, cycle, date, amount, payee: "MADE UP PRINTING", purpose: "signs", memo }, cols = spendCols.filter((c) => c in row); db.prepare(`INSERT INTO fec_spend (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`).run(...cols.map((c) => row[c])); };
spend("s1", "C00000001", "2026", "2025-03-03", 600); spend("s2", "C00000001", "2026", "2026-03-03", 150); spend("s3", "C00000001", "2026", "2026-03-04", 5000, 1);
const tot = db.prepare("INSERT INTO candidate_totals (cand_id, cycle, coverage_end, receipts, disbursements, cash_on_hand, first_seen, fetched_at) VALUES (?, ?, ?, ?, ?, ?, 1, 1)");
tot.run("S6TN00001", "2026", "2026-03-31", 9000, 4000, 5000); tot.run("S6TN00001", "2026", "2026-09-30", 20000, 12000, 8000); // each restates the cycle so far: the newest counts
const listed = db.prepare("INSERT INTO tn_report_list (tn_id, report_id, election, report_name, amended, submitted, fetched_at) VALUES ('10', ?, '2026', ?, ?, ?, 1)");
const detail = db.prepare("INSERT INTO tn_report_detail (report_id, tn_id, totals_json, contribs_json, expend_json, fetched_at) VALUES (?, '10', ?, '[]', '[]', 1)");
const totals = (receipts, expenditures, closing, more = {}) => JSON.stringify({ receipts, expenditures, closing, ...more });
listed.run("100", "1st Quarter 2026", null, "04/10/2026"); detail.run("100", totals(1500, 200, 1300));
listed.run("101", "2nd Quarter 2026", null, "07/10/2026"); detail.run("101", totals(9999, 9999, 9999));            // amended below: must not count
listed.run("102", "2nd Quarter 2026", "Y", "07/13/2026"); detail.run("102", totals(700, 400, 1600, { "Loans Received": 50, "TOTAL IN-KIND CONTRIBUTIONS": 25 }));
listed.run("103", "Pre-General 2026", null, "10/27/2026");                                                         // on the list, not read yet
listed.run("104", "Early Year End Supplemental 2023", null, "01/30/2024"); detail.run("104", totals(260, 10, 250));

registerLocal(app);
db.prepare("INSERT INTO local_filer (filer_id, sub, county, first, last, display, office, status, norm, first_seen, fetched_at) VALUES ('F1', 'knoxcountytn', 'Knox', 'Lee', 'Orr', 'Orr, Lee', 'Mayor', 'Active', 'ORR LEE', 1, 1)").run();
db.prepare("INSERT INTO local_filer (filer_id, sub, county, first, last, display, office, status, norm, first_seen, fetched_at) VALUES ('F2', 'knoxcountytn', 'Knox', 'Pat', 'Fox', 'Fox, Pat', 'Mayor', 'Active', 'FOX PAT', 1, 1)").run();
const doc = db.prepare("INSERT INTO local_doc (doc_id, filer_id, sub, name, kind, submitted, efiled, extract_status, totals, period_start, period_end, first_seen) VALUES (?, ?, 'knoxcountytn', 'Report', 'cfd', ?, 0, ?, ?, ?, ?, 1)");
doc.run("D1", "F1", "2024-07-10", "done", JSON.stringify({ receipts: 800, disbursements: 100, balance: 700 }), "2024-01-01", "2024-06-30");
doc.run("D2", "F1", "2026-01-25", "done", JSON.stringify({ receipts: 300, disbursements: 50, balance: 950 }), "2025-07-01", "2026-01-15");
doc.run("D3", "F1", "2026-07-12", "none", null, null, null); // not read: on the list only
doc.run("D4", "F2", "2022-04-11", "done", null, null, null);
const item = db.prepare("INSERT INTO local_item (doc_id, sub, filer_id, kind, name, norm, date, amount, source, review) VALUES (?, 'knoxcountytn', ?, ?, ?, ?, ?, ?, 'ocr', ?)");
item.run("D1", "F1", "contribution", "Made Up LLC", "MADE UP LLC", "2024-02-02", 500, "ok");
item.run("D1", "F1", "contribution", "Dana Rivers", "RIVERS DANA", "", 200, "approved");         // no date: the report's period → 2024
item.run("D1", "F1", "inkind", "Made Up LLC", "MADE UP LLC", "2024-03-03", 40, "edited");
item.run("D1", "F1", "expenditure", "Made Up Printing", "MADE UP PRINTING", "2024-04-04", 90, "ok");
item.run("D1", "F1", "loan", "Lee Orr", "ORR LEE", "2024-01-05", 1000, "ok");
item.run("D1", "F1", "contribution", "County Bank PAC", "COUNTY BANK PAC", "2024-05-05", 5000, "pending"); // waiting: in no total
item.run("D1", "F1", "contribution", "Made Up LLC", "MADE UP LLC", "2024-02-02", 500, "repeat");            // a repeat: nowhere
item.run("D2", "F1", "contribution", "Made Up LLC", "MADE UP LLC", "2025-09-09", 300, "ok");
item.run("D2", "F1", "expenditure", "Made Up Printing", "MADE UP PRINTING", "92025-10-1", 45, "ok");        // unreadable date: the report's period → 2026
item.run("D4", "F2", "contribution", "Dana Rivers", "RIVERS DANA", "", 60, "ok");                          // no date and no period: the day it was sent in → 2022
const roll = registerRollup(app, { names });

test("the index holds one line per account and cycle, and both measures are kept apart", async () => {
  assert.equal(roll.one("tn", "10"), null, "nothing can be read before the index is built");
  assert.equal(await names.build(), true);
  const c26 = roll.one("tn", "10", "2026");
  assert.deepEqual([c26.itemizedIn, c26.gifts, c26.itemizedOut, c26.payments], [1500, 2, 300, 1]);
  assert.deepEqual([c26.reportedIn, c26.reportedOut, c26.cash, c26.reports, c26.listed, c26.loans, c26.inkind], [2200, 600, 1600, 2, 3, 50, 25], "the amended report replaces the first; the unread one is listed only");
  assert.deepEqual([roll.one("tn", "10", "2024").itemizedIn, roll.one("tn", "10", "2024").reportedIn, roll.one("tn", "10", "2022").itemizedIn], [250, 260, 75]);
  const all = roll.one("tn", "10");
  assert.deepEqual([all.itemizedIn, all.gifts, all.reportedIn, all.cash, all.first, all.last], [1825, 4, 2460, 1600, "2023-05-05", "2026-08-01"]);
  assert.deepEqual(roll.cyclesOf("tn", "10").map((r) => r.cycle), ["2026", "2024", "2022"]);
  // federal: gifts by the period the FEC filed them under; payments from the FEC's own file where it has the cycle
  const f26 = roll.one("fec", "C00000001", "2026"), f24 = roll.one("fec", "C00000001", "2024");
  assert.deepEqual([f26.itemizedIn, f26.gifts, f26.itemizedOut, f26.payments, f24.itemizedIn, f24.itemizedOut], [2100, 2, 750, 2, 40, 33]);
  const cand = roll.one("fec", "S6TN00001", "2026");
  assert.deepEqual([cand.reportedIn, cand.reportedOut, cand.cash, cand.reports], [20000, 12000, 8000, 1], "the newest totals, not the two added together");
  // an account with nothing in a cycle reads as an empty line, not as a missing one
  assert.deepEqual([roll.one("tn", "10", "2010").itemizedIn, roll.one("tn", "10", "2010").reportedIn, roll.one("tn", "nobody").gifts], [0, null, 0]);
});

test("county accounts: counted rows, waiting rows, and what the reports say", () => {
  const a = roll.one("local", "F1", "2024"), b = roll.one("local", "F1", "2026");
  assert.deepEqual([a.itemizedIn, a.gifts, a.inkind, a.itemizedOut, a.loans, a.waitingIn, a.waiting, a.reportedIn, a.reportedOut, a.cash, a.reports, a.listed], [740, 3, 40, 90, 1000, 5000, 1, 800, 100, 700, 1, 1]);
  assert.deepEqual([b.itemizedIn, b.itemizedOut, b.reportedIn, b.cash, b.reports, b.listed], [300, 45, 300, 950, 1, 2]);
  assert.equal(roll.one("local", "F2", "2022").itemizedIn, 60);
  const many = roll.many("local", ["F1", "F2", "F9"], "2024");
  assert.deepEqual([many.get("F1").itemizedIn, many.get("F2").itemizedIn, many.get("F9").itemizedIn], [740, 0, 0]);
  assert.equal(roll.many("local", ["F1"]).get("F1").itemizedIn, 1040, "no cycle: every year");
});

test("the rule written as SQL gives the same cycle as the rule that builds the index", () => {
  const sql = db.prepare(`SELECT i.filer_id id, ${localCycleSql("i", "d")} cyc, SUM(i.amount) total FROM local_item i LEFT JOIN local_doc d ON d.doc_id = i.doc_id
    WHERE i.kind IN ('contribution', 'inkind') AND i.review IN ('ok', 'approved', 'edited') GROUP BY 1, 2 ORDER BY 1, 2`).all().map((r) => [r.id, r.cyc, r.total]);
  assert.deepEqual(sql, [["F1", "2024", 740], ["F1", "2026", 300], ["F2", "2022", 60]]);
  for (const [id, cyc, total] of sql) assert.equal(roll.one("local", id, cyc).itemizedIn, total);
});

test("the routes pages read: periods, and figures for several accounts at once", async () => {
  const p = await call("get /api/periods");
  assert.equal(p.ready, true);
  assert.deepEqual(p.cycles.map((c) => c.cycle).slice(0, 3), ["2026", "2024", "2022"]);
  assert.equal(p.cycles[0].label, "2025–2026");
  const r = await call("get /api/rollup", { query: { ids: "tn:10,fec:C00000001,local:F1,bogus:1", cycle: "2026" } });
  assert.deepEqual([r.period.label, r.accounts.length, r.sum.itemizedIn, r.sum.reportedIn, r.sum.cash], ["2025–2026", 3, 3900, 2500, 2550], "balances of separate accounts are added");
  assert.deepEqual(r.accounts[0].cycles.map((c) => c.cycle), ["2026", "2024", "2022"]);
  const every = await call("get /api/rollup", { query: { ids: "tn:10" } });
  assert.deepEqual([every.period.label, every.sum.itemizedIn], ["All years on file", 1825]);
  assert.equal((await call("get /api/rollup", { query: { ids: "" } })).code, 400);
  assert.deepEqual(roll.top("2026", 5).map((t) => [t.id, t.name, t.total]), [["10", "RIVERS, DANA", 1500]]);
  assert.equal(roll.top("", 5)[0].total, 1825);
});

test("county pages show the same figures as the index, for the period asked for", async () => {
  const { registerLocal: again } = await import("../server/local.js");
  const routes2 = {}, app2 = new Proxy({}, { get: (_t, m) => (p, ...h) => { routes2[`${m} ${p}`] = h[h.length - 1]; } });
  again(app2, { rollup: roll });
  const ask = async (r, opt = {}) => { let out; const res = { status: () => res, json: (x) => { out = x; return res; } }; await routes2[r]({ query: {}, body: {}, params: {}, ...opt }, res); return out; };
  const list = await ask("get /api/tn/local/filers", { query: { sub: "knoxcountytn", cycle: "2024" } });
  assert.equal(list.period.label, "2023–2024");
  assert.deepEqual(list.filers.map((f) => [f.id, f.raised, f.spent]), [["F1", 740, 90], ["F2", 0, 0]]);
  const every = await ask("get /api/tn/local/filers", { query: { sub: "knoxcountytn" } });
  assert.deepEqual(every.filers.map((f) => [f.id, f.raised]), [["F1", 1040], ["F2", 60]]);
  const one = await ask("get /api/tn/local/filer/:id", { params: { id: "F1" }, query: { cycle: "2026" } });
  assert.deepEqual([one.period.label, one.totals.raised, one.totals.spent, one.donors.length, one.payees.length, one.roll.itemizedIn, one.cycles], ["2025–2026", 300, 45, 1, 1, 300, ["2026", "2024"]]);
  const whole = await ask("get /api/tn/local/filer/:id", { params: { id: "F1" }, query: {} });
  assert.deepEqual([whole.totals.raised, whole.totals.spent, whole.totals.loans, whole.totals.pending, whole.roll.itemizedIn], [1040, 135, 1000, 1, 1040]);
  const found = await ask("get /api/tn/local/search", { query: { q: "made up", cycle: "2024" } });
  assert.deepEqual([found.total, found.amount, found.period.cycle], [2, 540, "2024"]);
});
