import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { registerWatchdog, parseInvestigations, parseAuditCounties, parseSummary, summaryUrl, countyOf, nameIn, withoutLetter, dayOf, SITE, INVESTIGATIONS, AUDITS } from "../server/watchdog.js";

// invented pages in the Comptroller's layout; no real site is asked
const COUNTIES = { "001": "Pickett", "003": "Van Buren", "005": "Madeup" };
const row = (path, title, date, exhibit) => `<tr><td><a title="Link" href="/content/dam/cot/ia/advanced-search/${path}" target="_blank">${title}</a>${exhibit ? ` and <a href="/content/dam/cot/ia/advanced-search/${exhibit}">Associated Exhibit</a>` : ""}</td><td>${date}</td></tr>`;
const filler = Array.from({ length: 50 }, (_, i) => row(`2019/other/Filler${i}Report.pdf`, `Filler Club ${i}`, "March 4, 2019")).join("");
const invPage = `<table><tbody><tr><th>Investigation</th><th>Date</th></tr>
  ${row("2026/county/PickettCountyClerkReport.pdf", "Pickett County Clerk&rsquo;s Office", "December 2, 2026", "2026/county/PickettCountyClerkExhibit.pdf")}
  ${row("2026/town/TownofMadeupvilleReport.pdf", "Town of Madeupville", "November 19, 2026")}
  ${row("2025/utility-district/NowhereUtilityDistrictReport.pdf", "Nowhere Utility District", "May 6, 2025")}${filler}</tbody></table>`;
const link = (c, tail = "") => `<h4><a href="/advanced-search.html#t&#61;advanced&amp;f-division&#61;[Local Government Audit]&amp;f-county&#61;[${c}]&amp;f-type&#61;[Audit]">${c}</a>${tail}</h4>`;
const auditPage = (n = 80) => `<div>${link("Pickett", " *")}${link("Van Buren", " *")}<h4><a href="/advanced-search.html#t&#61;advanced&amp;f-county&#61;[Madeup]">Madeu</a>p</h4>${Array.from({ length: n }, (_, i) => link(`Filler${i}`)).join("")}</div><p>* Audit Report available for Fiscal Year Ended June 30, 2026</p>`;
const summary = (county, year, body) => `      ANNUAL FINANCIAL REPORT SUMMARY\n      ${county} County, Tennessee\n   FOR THE YEAR ENDED   JUNE 30, ${year}\n\nRESULTS\nOur report on ${county} County’s financial statements is unmodified.\n\n${body}\n\n   CORDELL HULL BUILDING | Nashville\nDATA SNAPSHOT\n`;
const TWO = "Our audit resulted in two findings and recommendations, which we have reviewed.\n\nFINDINGS BY OFFICE\nThe following are summaries of the audit findings:\n\n   Office of County Mayor\n   • The office had deficiencies in purchasing\n     procedures.\n\n   Office of Trustee\n   • Bank accounts were not reconciled.\n";
const REPORT = `COMPTROLLER'S INVESTIGATIVE REPORT\nPickett County Clerk's Office\nDecember 2, 2026\n\nKim B. Ash\nComptroller of the Treasury\n\nCopies of this report are being forwarded to Governor Kim Ash, the State Attorney General and others.\n\nThe clerk, Dana Q. Rivers, kept collections of at least $4,100 for personal use. Investigators also spoke with Pat and Fox Supply about receipts.\nOn July 1, 2026, the grand jury indicted RIVERS, DANA on one count of theft.\n`;
const TOWN = `INVESTIGATIVE REPORT\nTown of Madeupville\n\nMadeupville is in Madeup County. The Madeup County district attorney was told. The town recorder is not named. Lee Orr signed the checks.\n`;

function make({ pages = {}, counties = COUNTIES } = {}) {
  const db = new DatabaseSync(":memory:"), set = new Map(), routes = {}, asked = [];
  db.exec(`CREATE TABLE tn_interest (fid TEXT PRIMARY KEY, name TEXT, last TEXT, position TEXT, county TEXT, year TEXT);
    CREATE TABLE local_filer (filer_id TEXT PRIMARY KEY, county TEXT, display TEXT, first TEXT, last TEXT, office TEXT);
    CREATE TABLE local_item (id INTEGER PRIMARY KEY, filer_id TEXT, kind TEXT, name TEXT, norm TEXT, amount REAL, review TEXT);
    INSERT INTO tn_interest VALUES ('I1', 'DANA RIVERS', 'RIVERS', 'County Clerk', 'Pickett', '2026'), ('I2', 'KIM ASH', 'ASH', 'County Commission', 'Pickett', '2026'), ('I3', 'DANA RIVERS', 'RIVERS', 'School Board', 'Madeup', '2025');
    INSERT INTO local_filer VALUES ('F1', 'Pickett', 'Pat Fox', 'Pat', 'Fox', 'Sheriff'), ('F2', 'Madeup', 'Lee Orr', 'Lee', 'Orr', 'Mayor'), ('F3', 'Pickett', 'Friends of Pickett', '', '', NULL);
    INSERT INTO local_item VALUES (1, 'F1', 'contribution', 'RIVERS, DANA', 'DANA RIVERS', 500, 'ok'), (2, 'F1', 'contribution', 'STONE, CARLA', 'CARLA STONE', 250, 'ok'), (3, 'F1', 'contribution', 'RIVERS, DANA', 'DANA RIVERS', 900, 'pending'), (4, 'F1', 'contribution', 'MADE UP SUPPLY LLC', 'MADE UP SUPPLY', 800, 'ok');`);
  const app = { get: (p, f) => { routes[`get ${p}`] = f; }, post: (p, f) => { routes[`post ${p}`] = f; } };
  const fetcher = async (url) => { asked.push(url); const body = pages[url]; return body == null ? { ok: false, status: 404 } : { ok: true, status: 200, text: async () => body, arrayBuffer: async () => Buffer.from(body) }; };
  let t = Date.parse("2026-12-22T12:00:00Z");
  const w = registerWatchdog(app, { db, settingGet: (k) => set.get(k) ?? null, settingSet: (k, v) => { set.set(k, v); return true; }, counties, fetcher, toText: async (buf) => buf.toString("utf8"), gapMs: 0, background: false, now: () => t });
  const call = async (r, { query = {}, body = {} } = {}) => { let code = 200, out; const res = { status: (c) => { code = c; return res; }, json: (x) => { out = x; return res; } }; await routes[r]({ query, body }, res); return { code, ...out }; };
  return { db, w, call, asked, set, tick: (ms) => { t += ms; } };
}

test("the investigations page: one report per row, with its date, kind and exhibit", () => {
  const list = parseInvestigations(invPage);
  assert.equal(list.length, 53);
  assert.deepEqual(list[0], { url: `${SITE}/content/dam/cot/ia/advanced-search/2026/county/PickettCountyClerkReport.pdf`, title: "Pickett County Clerk’s Office", date: "2026-12-02", year: "2026", kind: "county", exhibit: `${SITE}/content/dam/cot/ia/advanced-search/2026/county/PickettCountyClerkExhibit.pdf` });
  assert.deepEqual([list[2].kind, list[2].exhibit, dayOf("May 6, 2025"), dayOf("no date")], ["utility district", "", "2025-05-06", ""]);
  assert.deepEqual(parseInvestigations(invPage + invPage).length, 53, "a report listed twice is one report");
});

test("the audit page: every county, a star where the newest year is out, and a county written with a letter outside its link", () => {
  const a = parseAuditCounties(auditPage(), ["Pickett", "Van Buren", "Madeup"]);
  assert.equal(a.year, "2026");
  assert.deepEqual(a.counties.map((c) => [c.county, c.ready]), [["Pickett", true], ["Van Buren", true], ["Madeup", false]]);
  assert.match(a.counties[1].link, /^https:\/\/comptroller\.tn\.gov\/advanced-search\.html#t=advanced&f-division=\[Local%20Government%20Audit\]&f-county=\[Van%20Buren\]/);
  assert.equal(summaryUrl("Van Buren", 2026), `${SITE}/content/dam/cot/la/advanced-search/2026/county/FY26VanBurenHotSheet.pdf`);
});

test("an audit summary: how many findings, and what they were by office", () => {
  const s = parseSummary(summary("Van Buren", "2026", TWO));
  assert.deepEqual([s.county, s.year, s.findings, s.opinion], ["Van Buren", "2026", 2, "unmodified"]);
  assert.deepEqual(s.offices, [{ office: "Office of County Mayor", items: ["The office had deficiencies in purchasing procedures."] }, { office: "Office of Trustee", items: ["Bank accounts were not reconciled."] }]);
  assert.deepEqual([parseSummary(summary("Pickett", "2025", "Our audit resulted in no findings.")).findings, parseSummary("nothing here").findings], [0, null]);
});

test("which county a report is about, and whether a name is in it", () => {
  const names = ["Van Buren", "Pickett", "Madeup"];
  assert.deepEqual(countyOf("Pickett County Clerk’s Office", "", names), { county: "Pickett", how: "title" });
  assert.deepEqual(countyOf("Town of Madeupville", TOWN, names), { county: "Madeup", how: "text" });
  assert.deepEqual(countyOf("Tennessee Board of Something", "A state agency.", names), { county: "", how: "" });
  assert.match(nameIn(REPORT, "DANA", "RIVERS"), /^The clerk, Dana Q\. Rivers, kept collections/);
  assert.match(nameIn("the grand jury indicted RIVERS, DANA on one count.", "Dana", "Rivers"), /RIVERS, DANA/);
  assert.equal(nameIn(REPORT, "Pat", "Fox"), null, "two words with 'and' between them are not a name");
  assert.equal(nameIn("Danarivers Road was closed.", "Dana", "Rivers"), null);
  assert.equal(nameIn(REPORT, "D", "Rivers"), null, "an initial is not enough");
  assert.ok(nameIn(REPORT, "Kim", "Ash"), "the letter's own names are in the text as written");
  assert.equal(nameIn(withoutLetter(REPORT), "Kim", "Ash"), null, "but the Comptroller who signs every report and the Governor it is sent to are not matched");
  assert.ok(nameIn(withoutLetter(REPORT), "Dana", "Rivers"));
});

test("the lists are taken weekly, reports are read once, and a name match is only 'possible'", async () => {
  const U = (p) => `${SITE}/content/dam/cot/ia/advanced-search/${p}`;
  const pages = { [INVESTIGATIONS]: invPage, [AUDITS]: auditPage(), [U("2026/county/PickettCountyClerkReport.pdf")]: REPORT, [U("2026/town/TownofMadeupvilleReport.pdf")]: TOWN, [U("2025/utility-district/NowhereUtilityDistrictReport.pdf")]: "A district in another place.",
    [summaryUrl("Pickett", 2026)]: summary("Pickett", "2026", TWO), [summaryUrl("Van Buren", 2026)]: summary("Van Buren", "2026", "Our audit resulted in no findings."), [summaryUrl("Pickett", 2025)]: summary("Pickett", "2025", "Our audit resulted in one finding.\n\nFINDINGS BY OFFICE\n   Office of Sheriff\n   • Receipts were not deposited within three days.\n") };
  const { w, call, asked, tick } = make({ pages });
  const d = await w.runAll({ budget: 3 });
  assert.deepEqual([d.lists, d.reports.read, d.summaries.read], [{ investigations: 53, audits: 2 }, 3, 3]);
  let st = (await call("get /api/tn/watchdog/status"));
  assert.deepEqual([st.investigations.listed, st.investigations.read, st.investigations.nowhere, st.audits.year, st.audits.summaries], [53, 3, 1, "2026", 3]);
  const n = asked.length;
  tick(3_600_000); await w.runAll({ budget: 2 });
  assert.equal(asked.filter((u) => u === INVESTIGATIONS || u === AUDITS).length, 2, "the two lists are not asked for again within the week");
  assert.ok(asked.length > n && !asked.slice(n).includes(U("2026/county/PickettCountyClerkReport.pdf")), "a report already read is not fetched again");

  const all = await call("get /api/tn/watchdog");
  assert.deepEqual(all.counties.find((c) => c.county === "Pickett"), { county: "Pickett", investigations: 1, read: 1, newest: "2026-12-02", audit: { year: "2026", findings: 2 }, officials: 2, accounts: 2 });
  assert.equal(all.counties.find((c) => c.county === "Madeup").investigations, 1, "a town's report goes to the county its text names");
  const p = await call("get /api/tn/watchdog/county", { query: { county: "pickett" } });
  assert.deepEqual(p.audits.map((a) => [a.year, a.findings, a.offices.length]), [["2026", 2, 2], ["2025", 1, 1]]);
  assert.deepEqual(p.investigations.map((i) => [i.title, i.how, i.read]), [["Pickett County Clerk’s Office", "title", true]]);
  assert.deepEqual(p.possible.map((x) => [x.name, x.kind]).sort(), [["DANA RIVERS", "official"], ["RIVERS, DANA", "donor"]], "the official and the donor of that name; Pat Fox and Kim Ash are not in the report");
  assert.match(p.possible[0].quote, /Dana Q\. Rivers, kept collections/);
  assert.equal(p.possible.find((x) => x.kind === "donor").as, "donor to county campaign accounts ($500 on file)", "a held gift is not counted");
  assert.ok(!("score" in p.possible[0]), "nothing is scored");
  const m = await call("get /api/tn/watchdog/county", { query: { county: "Madeup" } });
  assert.deepEqual(m.possible.map((x) => [x.name, x.kind, x.filerId]), [["Lee Orr", "filer", "F2"]], "the Madeup official named Dana Rivers is not matched to Pickett's report");
  assert.equal((await call("get /api/tn/watchdog/county", { query: { county: "Atlantis" } })).code, 404);
  assert.deepEqual(w.county("Pickett").investigations.map((i) => i.title), ["Pickett County Clerk’s Office"]);
});

test("a list that comes back short is not taken, a missing summary is noted once, and it can be paused", async () => {
  const short = make({ pages: { [INVESTIGATIONS]: "<table><tr><td>nothing</td></tr></table>", [AUDITS]: auditPage(3) } });
  await short.w.runAll();
  assert.deepEqual([short.w.status().investigations.listed, short.w.status().errors.length > 0], [0, true]);
  const { w, call, asked, set } = make({ pages: { [INVESTIGATIONS]: invPage, [AUDITS]: auditPage() } });
  await w.runAll({ budget: 2 });
  assert.equal(w.status().audits.missing, 2, "the two starred counties' summaries are not there, and that is kept");
  const n = asked.length; await w.summaries({ budget: 2 });
  assert.ok(!asked.slice(n).includes(summaryUrl("Pickett", 2026)), "not asked again the same week");
  await call("post /api/tn/watchdog/auto", { body: { on: false } });
  assert.equal(set.get("watchdogAuto"), "off");
  const before = asked.length; w.tick();
  assert.equal(asked.length, before, "paused: the timer asks nothing");
});
