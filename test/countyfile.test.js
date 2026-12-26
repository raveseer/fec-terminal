import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { registerCountyFile, reportsStanding } from "../server/countyfile.js";

// Invented counties, people and companies. Nothing here asks any source.
const COUNTIES = { "001": "Pickett", "003": "Van Buren", "005": "Madeup", "007": "Lonepine" };
const isCycle = (c) => /^(19|20)\d\d$/.test(String(c ?? "")) && Number(c) % 2 === 0;
const periodOf = (c) => (isCycle(c) ? { cycle: String(c), label: `${Number(c) - 1}–${c}` } : { cycle: "", label: "All years on file" });

function make({ rolls = true, records = true } = {}) {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE local_source (sub TEXT PRIMARY KEY, county TEXT);
    CREATE TABLE local_filer (filer_id TEXT PRIMARY KEY, sub TEXT, county TEXT, display TEXT, office TEXT);
    CREATE TABLE local_doc (doc_id TEXT PRIMARY KEY, filer_id TEXT, sub TEXT, kind TEXT, submitted TEXT, efiled INTEGER, extract_status TEXT);
    CREATE TABLE local_item (id INTEGER PRIMARY KEY, filer_id TEXT, review TEXT);
    CREATE TABLE tn_interest (fid TEXT PRIMARY KEY, name TEXT, position TEXT, county TEXT, year TEXT, read_at INTEGER);
    CREATE TABLE tn_audit (county TEXT, year TEXT, url TEXT, findings INTEGER, opinion TEXT, error TEXT);
    CREATE TABLE tn_investigation (url TEXT PRIMARY KEY, title TEXT, date TEXT, kind TEXT, county TEXT);
    CREATE TABLE tn_incentive (id INTEGER PRIMARY KEY, company TEXT, landed TEXT, capital REAL, jobs_new INTEGER, type TEXT, county TEXT, total REAL);
    INSERT INTO local_source VALUES ('pickettcountytn', 'Pickett'), ('statelate', 'State');
    INSERT INTO local_filer VALUES ('f1', 'pickettcountytn', 'Pickett', 'Dana Rivers', 'County Mayor'), ('f2', 'pickettcountytn', 'Pickett', 'Pat Fox', 'Sheriff'), ('f3', 'pickettcountytn', 'Pickett', 'Lee Orr', 'School Board'), ('f9', 'uploads', 'Van Buren', 'Carla Stone', 'Trustee');
    INSERT INTO local_doc VALUES ('d1', 'f1', 'pickettcountytn', 'cfd', '2026-07-10', 1, 'none'), ('d2', 'f1', 'pickettcountytn', 'cfd', '2026-01-31', 0, 'done'), ('d3', 'f2', 'pickettcountytn', 'cfd', '2025-07-15', 0, 'none'),
      ('d4', 'f2', 'pickettcountytn', 'interim', '2026-07-30', 1, 'none'), ('d5', 'f3', 'pickettcountytn', 'interim', '2022-07-29', 1, 'none'), ('d6', 'f1', 'pickettcountytn', 'other', '2026-02-01', 0, 'none'),
      ('d7', 'f9', 'uploads', 'cfd', '2026-03-01', 0, 'done'), ('d8', NULL, 'statelate', 'interim', '2026-10-30', 1, 'none');
    INSERT INTO local_item (filer_id, review) VALUES ('f1', 'pending'), ('f1', 'ok'), ('f2', 'pending'), ('f9', 'ok');
    INSERT INTO tn_interest VALUES ('s1', 'RIVERS, DANA', 'County Mayor', 'Pickett', '2026', 5), ('s2', 'RIVERS, DANA', 'County Mayor', 'Pickett', '2025', NULL), ('s3', 'FOX, PAT', 'Sheriff', 'Pickett', '2026', 6),
      ('s4', 'ORR, LEE', 'School Board', 'Pickett', '2023', 7), ('s5', 'ASH, KIM', 'County Commissioner', 'Madeup', '2026', NULL);
    INSERT INTO tn_audit VALUES ('Pickett', '2024', 'https://audits.invalid/pickett-2024', 5, 'Unmodified', NULL), ('Pickett', '2025', 'https://audits.invalid/pickett-2025', 2, 'Unmodified', NULL),
      ('Van Buren', '2025', 'https://audits.invalid/vanburen-2025', 0, 'Unmodified', NULL), ('Madeup', '2024', 'https://audits.invalid/madeup-2024', 7, '', NULL), ('Madeup', '2025', NULL, NULL, NULL, 'no summary is posted at the usual address');
    INSERT INTO tn_investigation VALUES ('https://inv.invalid/1', 'Pickett County Clerk', '2024-03-01', 'county', 'Pickett'), ('https://inv.invalid/2', 'Pine Ridge Utility District', '2025-05-02', 'utility', 'Pickett'),
      ('https://inv.invalid/3', 'Pickett County Schools', '2026-06-03', 'school', 'Pickett'), ('https://inv.invalid/4', 'Town of Oak Hollow', '2026-09-04', 'city', 'Pickett'), ('https://inv.invalid/5', 'A nonprofit elsewhere', '2026-01-01', 'non profit', '');
    INSERT INTO tn_incentive (company, landed, capital, jobs_new, type, county, total) VALUES ('Lakeside Builders', '2019-04-01', 9000000, 120, 'Expansion', 'Pickett', 750000), ('Oak Hollow Foods', '2023-08-15', 30000000, 300, 'Recruitment', 'Pickett', 4250000),
      ('Pine Ridge Tool', '2021-02-02', 1000000, 20, 'Expansion', 'Madeup', 250000.4);`);
  const lines = { // the Records requests page's line for each county
    Pickett: { county: "Pickett", need: "portal", portal: { url: "https://pickettcountytn.filings.invalid", reports: 5, newest: "2026-07-30", current: true, site: false }, decision: "", status: "", uploaded: 0 },
    "Van Buren": { county: "Van Buren", need: "request", portal: null, decision: "generate", status: "received", sentAt: "2026-10-01", answeredAt: "2026-10-09", receivedAt: "2026-10-20", uploaded: 1 },
    Madeup: { county: "Madeup", need: "request", portal: null, decision: "generate", status: "sent", sentAt: "2026-11-02", uploaded: 0 },
    Lonepine: { county: "Lonepine", need: "request", portal: null, decision: "", status: "", uploaded: 0 },
  };
  const many = (src, ids, cycle) => (rolls ? new Map([["f1", { itemizedIn: cycle === "2026" ? 12000.4 : 30000, reports: 2 }], ["f2", { itemizedIn: cycle === "2026" ? 48000 : 50000, reports: 2 }], ["f3", { itemizedIn: 0, reports: 1 }]].filter(([id]) => src === "local" && ids.includes(id))) : null);
  const routes = new Map(), app = { get: (p, fn) => routes.set(p, fn) };
  const api = registerCountyFile(app, { db, counties: COUNTIES, rollup: { many }, records: records ? { list: () => Object.values(lines) } : null, isCycle, periodOf });
  const call = (p, query = {}) => { let code = 200, body = null; const res = { status: (c) => { code = c; return res; }, json: (b) => { body = b; return res; } }; routes.get(p)({ query }, res); return { code, ...body }; };
  return { api, call, lines };
}

test("a county's campaign reports stand on one of four steps, the same way the Records requests page counts them", () => {
  assert.deepEqual(reportsStanding({ portal: { reports: 40, current: true, site: false } }), { level: 3, how: "portal" });
  assert.deepEqual(reportsStanding({ portal: { reports: 40, current: true, site: true } }), { level: 3, how: "site" });
  assert.deepEqual(reportsStanding({ portal: { reports: 40, current: false } }), { level: 2, how: "old" });
  assert.deepEqual(reportsStanding({ portal: null, uploaded: 3, status: "received" }), { level: 2, how: "uploaded" });
  assert.deepEqual(reportsStanding({ portal: null, decision: "generate", status: "sent" }), { level: 1, how: "sent" });
  assert.deepEqual(reportsStanding({ portal: null, decision: "generate", status: "" }), { level: 1, how: "tosend" });
  assert.deepEqual(reportsStanding({ portal: { reports: 0, current: false }, decision: "" }), { level: 0, how: "empty" }); // a filing site that lists nothing
  assert.deepEqual(reportsStanding({ portal: null, decision: "ignore" }), { level: 0, how: "ignored" });
  assert.deepEqual(reportsStanding({ portal: null }), { level: 0, how: "none" });
  assert.deepEqual(reportsStanding(null), { level: 0, how: "none" });
});

test("the map gets one line for every county, with a plain nothing where nothing is on file", () => {
  const m = make(), d = m.call("/api/tn/county/map"), by = Object.fromEntries(d.counties.map((c) => [c.county, c]));
  assert.deepEqual(d.counties.map((c) => c.county), ["Lonepine", "Madeup", "Pickett", "Van Buren"]);
  assert.deepEqual(by.Pickett.reports, { level: 3, how: "portal", n: 5, newest: "2026-07-30", status: "", decision: "" });
  assert.deepEqual([by.Pickett.fips, by.Pickett.accounts, by.Pickett.investigations, by.Pickett.newestInvestigation, by.Pickett.statements, by.Pickett.officials], ["001", 3, 4, "2026-09-04", 4, 3]);
  assert.deepEqual(by.Pickett.audit, { year: "2025", findings: 2 }); // the newest audit, not the one with the most findings
  assert.deepEqual(by.Pickett.grants, { n: 2, total: 5000000 });
  assert.deepEqual(by["Van Buren"].reports, { level: 2, how: "uploaded", n: 1, newest: "", status: "received", decision: "generate" });
  assert.deepEqual(by["Van Buren"].audit, { year: "2025", findings: 0 }); // an audit with no findings is not "no audit"
  assert.deepEqual(by.Madeup.reports.level, 1);
  assert.deepEqual(by.Madeup.audit, { year: "2024", findings: 7 }); // the 2025 summary could not be read, so the newest one that could
  assert.deepEqual(by.Madeup.grants, { n: 1, total: 250000 });
  assert.deepEqual([by.Lonepine.reports.level, by.Lonepine.reports.how, by.Lonepine.accounts, by.Lonepine.audit, by.Lonepine.investigations, by.Lonepine.grants.n, by.Lonepine.statements], [0, "none", 0, null, 0, 0, 0]);
  assert.deepEqual([d.grantsFrom, d.grantsTo], ["2019", "2023"]);
});

test("a county lists its campaign accounts, reports and the most gifts listed by name for the app's period", () => {
  const m = make(), d = m.call("/api/tn/county/file", { county: "pickett county", cycle: "2026" }), c = d.campaigns;
  assert.deepEqual([d.county, d.fips, d.period.label], ["Pickett", "001", "2025–2026"]);
  assert.deepEqual([c.level, c.how, c.source, c.accounts, c.reports, c.paper, c.paperRead, c.held, c.building], [3, "portal", "pickettcountytn", 3, 5, 2, 1, 2, false]); // "other" documents and the state's late reports are not this county's reports
  assert.deepEqual(c.online, { url: "https://pickettcountytn.filings.invalid", reports: 5, newest: "2026-07-30", current: true, site: false });
  assert.deepEqual(c.top, [{ id: "f2", name: "Pat Fox", office: "Sheriff", listed: 48000, reports: 2 }, { id: "f1", name: "Dana Rivers", office: "County Mayor", listed: 12000, reports: 2 }]); // an account with nothing listed is left off
  assert.deepEqual(c.late, { n: 1, newest: "2026-07-30" }); // the 2022 late report is outside the period
  assert.deepEqual(c.request.need, "portal");
  const every = m.call("/api/tn/county/file", { county: "Pickett" });
  assert.deepEqual([every.period.label, every.campaigns.late.n, every.campaigns.top[0].listed], ["All years on file", 2, 50000]);
});

test("a county's other sections count only that county, in the period", () => {
  const m = make(), d = m.call("/api/tn/county/file", { county: "Pickett", cycle: "2026" });
  assert.deepEqual(d.interests, { statements: 3, officials: 2, read: 2, everyYear: 4, positions: [{ position: "County Mayor", n: 1 }, { position: "Sheriff", n: 1 }] });
  assert.deepEqual(d.audit, { year: "2025", findings: 2, opinion: "Unmodified", url: "https://audits.invalid/pickett-2025" });
  assert.equal(d.auditMissing, null);
  assert.deepEqual([d.investigations.n, d.investigations.newest.map((x) => x.title)], [4, ["Town of Oak Hollow", "Pickett County Schools", "Pine Ridge Utility District"]]);
  assert.deepEqual(d.grants, { n: 2, total: 5000000, capital: 39000000, jobs: 420, from: "2019", to: "2023", top: [{ company: "Oak Hollow Foods", total: 4250000, year: "2023", type: "Recruitment" }, { company: "Lakeside Builders", total: 750000, year: "2019", type: "Expansion" }] });
  const other = m.call("/api/tn/county/file", { county: "Madeup", cycle: "2026" });
  assert.deepEqual([other.audit.year, other.audit.findings, other.auditMissing], ["2024", 7, { year: "2025", why: "no summary is posted at the usual address" }]);
  assert.deepEqual([other.campaigns.level, other.campaigns.how, other.campaigns.reports, other.campaigns.accounts, other.campaigns.top, other.campaigns.request.status, other.campaigns.request.sentAt], [1, "sent", 0, 0, null, "sent", "2026-11-02"]);
});

test("reports the reader uploaded count for their county, and a county with nothing says nothing, never zero dollars", () => {
  const m = make(), up = m.call("/api/tn/county/file", { county: "Van Buren", cycle: "2026" });
  assert.deepEqual([up.campaigns.level, up.campaigns.how, up.campaigns.reports, up.campaigns.paper, up.campaigns.paperRead, up.campaigns.accounts, up.campaigns.uploaded, up.campaigns.source], [2, "uploaded", 1, 1, 1, 1, 1, ""]);
  assert.deepEqual(up.campaigns.top, []); // an account on file with no gifts listed for the period
  const none = m.call("/api/tn/county/file", { county: "Lonepine", cycle: "2026" });
  assert.deepEqual([none.campaigns.level, none.campaigns.reports, none.campaigns.accounts, none.campaigns.top, none.campaigns.held, none.campaigns.late.n], [0, 0, 0, null, 0, 0]);
  assert.deepEqual([none.interests.statements, none.audit, none.auditMissing, none.investigations.n, none.grants.n, none.grants.top], [0, null, null, 0, 0, []]);
  assert.deepEqual([m.call("/api/tn/county/file", { county: "Nowhere" }).code, m.call("/api/tn/county/file", {}).code], [404, 404]);
});

test("while the stored totals are being rebuilt the county says so, and it still answers without the Records page", () => {
  const building = make({ rolls: false }).call("/api/tn/county/file", { county: "Pickett", cycle: "2026" });
  assert.deepEqual([building.campaigns.top, building.campaigns.building, building.campaigns.reports], [null, true, 5]);
  const bare = make({ records: false }), d = bare.call("/api/tn/county/file", { county: "Pickett", cycle: "2026" });
  assert.deepEqual([d.campaigns.level, d.campaigns.online, d.campaigns.request, d.campaigns.reports], [0, null, null, 5]);
  assert.equal(bare.call("/api/tn/county/map").counties.length, 4);
});

test("the county map's own code asks nothing of the web", () => {
  const src = fs.readFileSync(new URL("../server/countyfile.js", import.meta.url), "utf8");
  assert.equal(/\bfetch\s*\(|https?:\/\/|fetcher|execFile|child_process/.test(src), false);
});
