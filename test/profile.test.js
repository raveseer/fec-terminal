// One search and one profile: a name, a company or an address brings up everything on file under it. A throwaway
// database with invented names is built into the index the way the app builds it, then read through the routes.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fec-profile-"));
process.env.DATA_DIR = dir;
const { rawDb } = await import("../server/db.js");
const { createNames } = await import("../server/names.js");
const { orgKey } = await import("../server/paid.js");
const { streetQuery, looksLikeAddress } = await import("../server/address.js");
const { registerRollup } = await import("../server/rollup.js");
const { registerProfile, SECTIONS } = await import("../server/profile.js");
const { registerLocal } = await import("../server/local.js");

const db = rawDb(), names = createNames({ db, dataDir: dir });
after(() => { names.close(); try { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(names.dir, { recursive: true, force: true }); } catch { /* temp */ } });
const routes = {}, app = new Proxy({}, { get: (_t, m) => (p, ...h) => { routes[`${m} ${p}`] = h[h.length - 1]; } });
const call = async (r, { query = {} } = {}) => { let code = 200, out, sent = null; const head = {}; const res = { status: (c) => { code = c; return res; }, json: (x) => { out = x; return res; }, setHeader: (k, v) => { head[k] = v; }, send: (x) => { sent = x; return res; } }; await routes[r]({ query, body: {}, params: {} }, res); return { code, sent, head, ...out }; };

test("an address is told from a name, and typed the way the index files it", () => {
  assert.deepEqual([looksLikeAddress("12 Elm St"), looksLikeAddress("PO Box 9"), looksLikeAddress("Dana Rivers"), looksLikeAddress("Made Up LLC")], [true, true, false, false]);
  assert.equal(streetQuery("12 Elm Street, Apt 4, Franklin"), "12 ELM ST FRANKLIN");
  assert.equal(streetQuery("p.o. box 9 Nashville"), "PO BOX 9 NASHVILLE");
});

// ---- a small database: every table the profile reads, made the way the app makes it ----
registerLocal(app);
db.exec(`CREATE TABLE IF NOT EXISTS tn_contract (contract TEXT NOT NULL, supplier TEXT NOT NULL, norm TEXT, type TEXT, descr TEXT, begin TEXT, expire TEXT, amount REAL, local_avail TEXT, fetched_at INTEGER NOT NULL, PRIMARY KEY (contract, supplier));
  CREATE TABLE IF NOT EXISTS tn_incentive (id INTEGER PRIMARY KEY, company TEXT NOT NULL, norm TEXT, landed TEXT, capital REAL, jobs_incent INTEGER, jobs_new INTEGER, type TEXT, county TEXT, tier TEXT, fjtap REAL, fidp REAL, ed REAL, total REAL, status TEXT NOT NULL, fetched_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS tn_payment (vendor TEXT NOT NULL, okey TEXT, fy INTEGER NOT NULL, amount REAL NOT NULL, fetched_at INTEGER NOT NULL, PRIMARY KEY (vendor, fy));
  CREATE TABLE IF NOT EXISTS tn_result (election TEXT NOT NULL, etype TEXT NOT NULL, office TEXT NOT NULL, county TEXT NOT NULL, candidate TEXT NOT NULL, party TEXT, votes INTEGER NOT NULL, PRIMARY KEY (election, etype, office, county, candidate));
  CREATE TABLE IF NOT EXISTS tn_lobby_employer (employer_id TEXT PRIMARY KEY, name TEXT NOT NULL, norm TEXT, address TEXT, city TEXT, state TEXT, zip TEXT, phone TEXT, year TEXT, fetched_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS tn_lobbyist (lobbyist_id TEXT PRIMARY KEY, name TEXT NOT NULL, last TEXT, first TEXT, city TEXT, state TEXT, zip TEXT, phone TEXT, fetched_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS ls_person (people_id INTEGER PRIMARY KEY, name TEXT, first TEXT, middle TEXT, last TEXT, nickname TEXT, party TEXT, role TEXT, district TEXT, year INTEGER);`);
db.prepare("INSERT INTO tn_entity (tn_id, year, kind, name, party, office, district, first_seen, fetched_at) VALUES ('10', '2026', 'candidate', 'RIVERS, DANA', 'R', 'Senate', '7', 1, 1)").run();
db.prepare("INSERT INTO tn_entity (tn_id, year, kind, name, first_seen, fetched_at) VALUES ('20', '', 'pac', 'COUNTY BANK PAC', 1, 1)").run();
const line = (name, street, where, job = "", employer = "") => ({ name, contributor: [name, street, where, job, employer].join(" | "), date: "03/01/2026", amount: 100 });
db.prepare("INSERT INTO tn_report_detail (report_id, tn_id, totals_json, contribs_json, expend_json, fetched_at) VALUES ('600', '10', ?, ?, ?, 1)").run(JSON.stringify({ receipts: 3000, expenditures: 400, closing: 2600 }),
  JSON.stringify([line("MADE UP LLC", "12 Elm Street | Suite 4", "FRANKLIN, TN 37064"), line("ORR, LEE", "12 ELM ST", "FRANKLIN, TN 37064", "ENGINEER", "MADE UP LLC"), line("FOX, PAT", "9 Oak Rd", "COLUMBIA, TN 38401")]), JSON.stringify([{ name: "MADE UP PRINTING", purpose: "signs" }]));
db.prepare("INSERT INTO tn_report_list (tn_id, report_id, election, report_name, amended, submitted, fetched_at) VALUES ('10', '600', '2026', '1st Quarter 2026', NULL, '04/10/2026', 1)").run();
db.prepare("INSERT INTO tn_report_list (tn_id, report_id, election, report_name, amended, submitted, fetched_at) VALUES ('10', '500', '2024', '3rd Quarter 2024', 'Y', '10/11/2024', 1)").run();
const gift = db.prepare("INSERT INTO contributions (source, sub_id, kind, donor_key, donor_name, employer, entity_type, recipient_id, recipient_name, city, state, date, cycle, amount, memo, first_seen, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1, 1)");
gift.run("tn", "600:c0", "contribution", "MADE UP LLC|TN", "MADE UP LLC", null, "ORG", "10", "RIVERS, DANA", "FRANKLIN", "TN", "2026-03-01", "2026", 1500);
gift.run("tn", "600:c1", "contribution", "ORR, LEE|TN", "ORR, LEE", "MADE UP LLC", "IND", "10", "RIVERS, DANA", "FRANKLIN", "TN", "2026-03-02", "2026", 250);
gift.run("tn", "600:c2", "contribution", "FOX, PAT|TN", "FOX, PAT", null, "IND", "10", "RIVERS, DANA", "COLUMBIA", "TN", "2026-03-03", "2026", 75);
gift.run("tn", "500:c0", "contribution", "MADE UP LLC|TN", "MADE UP LLC", null, "ORG", "20", "COUNTY BANK PAC", "FRANKLIN", "TN", "2024-09-09", "2024", 900);
gift.run("fec", "f1", "contribution", "ORR, LEE|TN", "ORR, LEE", "MADE UP LLC", "IND", "C00000001", "RIVERS FOR CONGRESS", "FRANKLIN", "TN", "2026-05-05", "2026", 2000);
gift.run("tn", "600:e0", "disbursement", "MADE UP PRINTING|TN", "MADE UP PRINTING", null, null, "10", "RIVERS, DANA", null, "TN", "2026-02-02", "2026", 400);
db.prepare("INSERT INTO tn_contract VALUES ('C-1', 'Made Up LLC', 'MADE UP', 'Agency Term', 'Paving', '2025-04-01', '2027-03-31', 500000, 'No', 1)").run();
db.prepare("INSERT INTO tn_incentive (id, company, norm, landed, jobs_new, type, county, total, status, fetched_at) VALUES (1, 'Made Up LLC', 'MADE UP', '2023-06-01', 40, 'Expansion', 'Maury', 250000, 'contracted', 1)").run();
for (const [fy, amt] of [[2025, 120000], [2026, 80000], [2021, 5000]]) db.prepare("INSERT INTO tn_payment VALUES ('Made Up LLC', ?, ?, ?, 1)").run(orgKey("Made Up LLC"), fy, amt);
for (const [county, votes] of [["Knox", 900], ["Maury", 300]]) db.prepare("INSERT INTO tn_result VALUES ('20260806', 'Republican Primary', 'Tennessee Senate District 7', ?, 'Dana Rivers', 'Republican', ?)").run(county, votes);
db.prepare("INSERT INTO tn_result VALUES ('20260806', 'Republican Primary', 'Tennessee Senate District 7', 'Knox', 'Pat Fox', 'Republican', 800)").run();
db.prepare("INSERT INTO tn_lobby_employer VALUES ('77', 'MADE UP LLC', 'MADE UP', '', 'FRANKLIN', 'TN', '37064', '', '2026', 1)").run();
db.prepare("INSERT INTO tn_lobbyist VALUES ('5', 'Lee Orr', 'ORR', 'LEE', 'Nashville', 'TN', '37219', '', 1)").run();
db.prepare("INSERT INTO ls_person VALUES (901, 'Dana Rivers', 'Dana', '', 'Rivers', '', 'R', 'Sen', 'SD-007', 2026)").run();
db.prepare("INSERT INTO local_filer (filer_id, sub, county, first, last, display, office, status, norm, first_seen, fetched_at) VALUES ('F1', 'knoxcountytn', 'Knox', 'Dana', 'Rivers', 'Rivers, Dana', 'Mayor', 'Active', 'RIVERS DANA', 1, 1)").run();
db.prepare("INSERT INTO local_doc (doc_id, filer_id, sub, name, kind, submitted, efiled, extract_status, first_seen) VALUES ('D1', 'F1', 'knoxcountytn', 'Pre-General 2022', 'cfd', '2022-10-25', 0, 'done', 1)").run();
db.prepare("INSERT INTO local_item (doc_id, sub, filer_id, kind, name, norm, date, amount, address, city, state, zip, source, review) VALUES ('D1', 'knoxcountytn', 'F1', 'contribution', 'Made Up LLC', 'MADE UP LLC', '2022-10-01', 300, '12 Elm St.', 'Franklin', 'TN', '37064', 'ocr', 'ok')").run();
db.prepare("INSERT INTO local_item (doc_id, sub, filer_id, kind, name, norm, date, amount, source, review) VALUES ('D1', 'knoxcountytn', 'F1', 'contribution', 'Made Up LLC', 'MADE UP LLC', '2022-10-02', 9999, 'ocr', 'pending')").run(); // waiting: nowhere
const cached = new Map([["lobby:lob:v1:5", { years: [{ year: "2026", items: [{ id: "77", name: "MADE UP LLC" }] }] }]]);
const votes = { votesOf: (person, { cycle }) => (person === 901 ? { n: cycle === "2024" ? 0 : 1, rows: cycle === "2024" ? [] : [{ date: "2026-03-10", bill: 44, number: "SB0001", title: "A made-up bill", chamber: "S", vote: "yes", passed: true, yeas: 20, nays: 9 }] } : null) };
const rollup = registerRollup(app, { names });
registerProfile(app, { db, names, rollup, bills: votes, cacheGet: (k) => cached.get(k) || null });
const sec = (d, id) => d.sections.find((s) => s.id === id);

test("a company brings up its gifts, its people's gifts, state payments, contracts, grants and lobbying", async () => {
  assert.equal((await call("get /api/profile", { query: { q: "made up" } })).code, 503, "nothing before the index is built");
  assert.equal(await names.build(), true);
  const d = await call("get /api/profile", { query: { q: "made up llc" } });
  assert.deepEqual(d.sections.map((s) => s.id), SECTIONS.map(([id]) => id));
  const kinds = Object.fromEntries(d.matched.map((g) => [g.kind, g.items.map((e) => e.name)]));
  assert.deepEqual([kinds.donor, kinds.localdonor, kinds.company], [["MADE UP LLC"], ["Made Up LLC"], ["Made Up LLC"]]);
  const gave = sec(d, "gave");
  assert.deepEqual([gave.count, gave.total], [4, 2950], "its own state gifts (1,500 + 900), its county gift (300) and an employee's gift (250); the waiting row is nowhere");
  assert.ok(gave.rows.some((r) => /lists MADE UP LLC as employer/.test(r.what) && r.who === "ORR, LEE" && r.amount === 250));
  assert.ok(gave.rows.some((r) => r.src === "local" && r.other === "Rivers, Dana" && r.amount === 300));
  assert.deepEqual([sec(d, "paid").count, sec(d, "paid").total], [3, 205000]);
  assert.deepEqual([sec(d, "deal").count, sec(d, "deal").total], [2, 750000]);
  assert.deepEqual(sec(d, "lobby").rows.map((r) => r.what), ["employs lobbyists, registered 2026 · open the employer to load its lobbyists"]);
  // the app's period: only what falls in the cycle (fiscal 2025 and 2026 for the state checkbook)
  const c26 = await call("get /api/profile", { query: { q: "made up llc", cycle: "2026" } });
  assert.deepEqual([c26.period.label, sec(c26, "gave").total, sec(c26, "paid").total, sec(c26, "deal").count], ["2025–2026", 1750, 200000, 1]);
  // keeping one matched name leaves the others out
  const one = await call("get /api/profile", { query: { q: "made up llc", only: "localdonor:MADE UP LLC" } });
  assert.deepEqual([sec(one, "gave").count, sec(one, "gave").total, sec(one, "paid").count], [1, 300, 0]);
});

test("a person brings up gifts, the accounts under that name, filings, elections, votes and lobbying", async () => {
  const d = await call("get /api/profile", { query: { q: "dana rivers" } });
  const got = sec(d, "got");
  assert.ok(got.rows.some((r) => r.who === "RIVERS, DANA" && /^raised in 2025–2026, listed by name · reports say \$3,000, 1 of 1 read$/.test(r.what) && r.amount === 1825));
  assert.ok(got.rows.some((r) => r.who === "Rivers, Dana" && r.src === "local" && r.amount === 300));
  assert.deepEqual(sec(d, "filed").rows.map((r) => [r.date, r.what, r.src]), [["2026-04-10", "1st Quarter 2026", "state"], ["2024-10-11", "3rd Quarter 2024 · amended", "state"], ["2022-10-25", "Pre-General 2022 · read", "local"]]);
  assert.deepEqual(sec(d, "ran").rows.map((r) => [r.date, r.other, r.what, r.votes]), [["2026-08-06", "Tennessee Senate District 7 · Republican Primary", "1,200 votes, 60% of those cast across 2 counties", 1200]]);
  assert.deepEqual(sec(d, "votes").rows.map((r) => [r.other, r.what]), [["SB0001: A made-up bill", "voted yes · Senate floor, 20–9, passed"]]);
  const lee = await call("get /api/profile", { query: { q: "lee orr" } });
  assert.deepEqual([sec(lee, "gave").count, sec(lee, "gave").total], [2, 2250], "state and federal gifts together");
  assert.deepEqual(sec(lee, "lobby").rows.map((r) => r.other), ["Tennessee Ethics Commission", "MADE UP LLC"]);
  const paid = await call("get /api/profile", { query: { q: "made up printing" } });
  assert.deepEqual([sec(paid, "paid").count, sec(paid, "paid").total, sec(paid, "paid").rows[0].other], [1, 400, "RIVERS, DANA"]);
});

test("an address brings up every gift reported from it, however it was written", async () => {
  const d = await call("get /api/profile", { query: { q: "12 Elm Street Franklin" } });
  assert.equal(d.address, true);
  const spot = d.matched.find((g) => g.kind === "addr").items;
  assert.deepEqual(spot.map((s) => s.name), ["12 ELM ST, FRANKLIN, TN 37064"]);
  const rows = sec(d, "gave").rows.filter((r) => /^addr:/.test(r.ent));
  assert.deepEqual(rows.map((r) => [r.who, r.amount, r.src]).sort(), [["MADE UP LLC", 1500, "state"], ["Made Up LLC", 300, "local"], ["ORR, LEE", 250, "state"]].sort());
  assert.ok(rows.some((r) => /unit 4/.test(r.what)));
  assert.equal((await call("get /api/profile", { query: { q: "9 oak rd" } })).matched.find((g) => g.kind === "addr").items.length, 1);
});

test("the search box's list, and the whole result as a spreadsheet file", async () => {
  const s = await call("get /api/search", { query: { q: "made up" } });
  assert.deepEqual(s.groups.map((g) => g.kind).sort(), ["company", "donor", "localdonor", "payee"]);
  assert.equal(s.groups.find((g) => g.kind === "company").items[0].sub, "paid by the state · 1 contract · state grant · employs lobbyists");
  const f = await call("get /api/profile.csv", { query: { q: "made up llc", sections: "gave,paid", min: "1000" } });
  const lines = f.sent.replace(/^\uFEFF/, "").trim().split("\n");
  assert.equal(lines[0], "section,date,name,with,what,amount,source,place,matched_as");
  assert.equal(lines.length, 5, "the header and four rows of $1,000 or more");
  assert.ok(lines.some((l) => l.startsWith("Gifts given,2026-03-01,MADE UP LLC,\"RIVERS, DANA\"")));
  assert.match(f.head["content-disposition"], /on-file-made-up-llc\.csv/);
  assert.equal((await call("get /api/profile", { query: { q: "x" } })).code, 400);
});
