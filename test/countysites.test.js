// Counties that post reports on their own web sites (server/countysites.js): what each site's pages say, how one
// candidate's long scan is cut into reports, and that nothing is listed twice. Every name here is invented, and the
// sites are stood in for: nothing is asked of any real one.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fec-sites-"));
process.env.DATA_DIR = dir;
const { rawDb } = await import("../server/db.js");
const { SITES, NOT_READ, siteDocKind, splitLabel, personParts, labelDate, parseSumnerMenu, parseSumnerCycle, parseWilsonIndex, parseAccountTitle, parseWilsonAccount, parseArchiveList, pageRole, pageFacts, splitBundle, pageRange } = await import("../server/countysites.js");
const { localCycleOf } = await import("../server/rollup.js");

test("a file is judged by the name its county gave it", () => {
  assert.deepEqual(["Dana Rivers Q1 2026 Report", "Rivers, Dana 4th Qtr 01262015", "Dana Rivers Pre-Gen Aug 2026 Rpt", "Dana Rivers Interim 10302026", "Dana Rivers AOPT 03052026", "Rivers,Dana Appt Treas 09172014", "Dana Rivers Non- Disclosure", "Friends of Made Up PAC Form"].map(siteDocKind),
    ["cfd", "cfd", "cfd", "interim", "treasurer", "treasurer", "other", "other"]);
  assert.deepEqual(splitLabel("Dana Q. Rivers Second Quarter 2022 Report"), { name: "Dana Q. Rivers", report: "Second Quarter 2022 Report" });
  assert.deepEqual(splitLabel("Rivers, Dana 07032017 (Council Final)"), { name: "Rivers, Dana", report: "07032017 (Council Final)" });
  assert.deepEqual(splitLabel("Kim Earley Ash YE 2023 Report").name, "Kim Earley Ash", "a word inside a name is not a report word");
  assert.deepEqual([personParts("Rivers, Dana"), personParts("Dana Q Rivers"), personParts("Rivers, Jr., Dana"), personParts('Dana "Dee" Rivers'), personParts("Rivers, Dana Lee Jr.")],
    [{ first: "Dana", middle: "", last: "Rivers" }, { first: "Dana", middle: "Q", last: "Rivers" }, { first: "Dana", middle: "", last: "Rivers" }, { first: "Dana", middle: "", last: "Rivers" }, { first: "Dana", middle: "Lee", last: "Rivers" }]);
  assert.deepEqual(["Dana Rivers 1st Qtr 04152026", "Rivers,Dana Pre Gen 10282014", "Dana Rivers 13452026", "Dana Rivers Q1 2026"].map(labelDate), ["2026-04-15", "2014-10-28", null, null]);
});

// ---- Sumner ----
const file = (name, label) => `<li><a class="fr-file" href="/uploads/files/${name}.pdf" rel="noopener noreferrer" target="_blank">${label}</a></li>`;
const sumner2026 = `<html><body><nav><a href="/financial-disclosures-2026-election-cycle/">2026</a><a href="/financial-disclosures-2024-election-cycle/">2024</a><a href="/financial-disclosures-2016-and-2018-election-cycles/">older</a><a href="/voter-info/">Voters</a></nav>
  <h1>Campaign Financial Disclosures 2026 Election Cycle</h1><p><strong>Disclaimer:</strong> as filed.</p>
  <h2>Statements of Non-Disclosure</h2><ul>${file("aaa1", "Dana Rivers Non-Disclosure")}${file("aaa2", "Pat Fox Q9 Oddity")}</ul>
  <div><h2><span>County Offices</span></h2><h3>County Mayor</h3><h4>Dana Rivers</h4><ul>${file("bbb1", "Dana Rivers Q1 2026 Report")}${file("bbb2", "Dana Rivers Pre-Gen Aug 2026 Rpt")}${file("bbb3", "Dana Rivers AOPT 2026")}</ul>
  <h3>County Commissioners</h3><h4>District 1</h4><p><strong>Pat Fox</strong></p><ul>${file("ccc1", "Pat Fox Q2 2026 Report")}</ul><p><strong>Lee Orr</strong></p><ul><li><strong><a class="fr-file" href="/uploads/files/ccc2.pdf">Lee Orr Q2 2026 Report</a></strong></li></ul>
  <h4>District 2</h4><p><strong>Carla Stone</strong></p><p><strong>Sam Reeve, Jr.</strong></p><ul>${file("ccc3", "Sam Reeve Mid-Yr Report")}</ul>
  <h2>Municipal Offices</h2><h3>City of Madeupville</h3><h4>Mayor</h4><p><strong>Dana Rivers</strong></p><ul>${file("ddd1", "Dana Rivers Q3 2026 Report")}</ul></div><p><strong>Street Address:</strong> 1 Nowhere Rd</p></body></html>`;
const sumner2024 = `<html><body><h2>County Offices</h2><p><strong>COUNTY COMMISSION</strong></p><p><strong>District 1</strong></p><p><strong>Pat Fox</strong></p><ul>${file("eee1", "Pat Fox Fourth Quarter 2024 Report")}${file("ccc1", "Pat Fox Q2 2026 Report")}</ul>
  <p><strong>SCHOOL BOARD</strong></p><p><strong>Kim Ash</strong></p><ul>${file("eee2", "Kim Ash Year-End 2023 Report")}</ul></body></html>`;

test("Sumner: a page for each cycle, headed by office and candidate", () => {
  assert.deepEqual(parseSumnerMenu(sumner2026), ["/financial-disclosures-2026-election-cycle/", "/financial-disclosures-2024-election-cycle/", "/financial-disclosures-2016-and-2018-election-cycles/"]);
  const rows = parseSumnerCycle(sumner2026, "2026");
  assert.deepEqual(rows.map((r) => [r.name, r.office, r.label, r.kind, r.year]), [
    ["Dana Rivers", "County Mayor", "Dana Rivers Q1 2026 Report", "cfd", "2026"], ["Dana Rivers", "County Mayor", "Dana Rivers Pre-Gen Aug 2026 Rpt", "cfd", "2026"],
    ["Pat Fox", "County Commissioners District 1", "Pat Fox Q2 2026 Report", "cfd", "2026"], ["Lee Orr", "County Commissioners District 1", "Lee Orr Q2 2026 Report", "cfd", "2026"],
    ["Sam Reeve, Jr.", "County Commissioners District 2", "Sam Reeve Mid-Yr Report", "cfd", "2026"], ["Dana Rivers", "City of Madeupville Mayor", "Dana Rivers Q3 2026 Report", "cfd", "2026"]],
  "statements that are not reports, and a treasurer's appointment, are left out; a report goes to the candidate its own name gives");
  assert.deepEqual(parseSumnerCycle(sumner2024, "2024").map((r) => [r.name, r.office, r.year]), [["Pat Fox", "County Commission District 1", "2024"], ["Pat Fox", "County Commission District 1", "2026"], ["Kim Ash", "School Board", "2023"]], "an older page marks office, district and candidate the same way");
});

// ---- Wilson ----
const account = (id, slug, title, status = "Active Accounts") => `<!-- ::: financial-disclosures-list-item -->\n<div class="col-md-12" data-status="${status}"><div class="card"><a href="/financials/${id}/${slug}/"><div class="card-body"><h4 class="card-title">\n ${title}\n</h4><h5>View Financial Disclosures +</h5></div></a></div></div>`;
const filesOf = (id, list) => `<html><body><h1 class="h2">x</h1><div class="custom-files-container"><ul>${list.map(([serial, label]) => `<div class="card"><a href="/uploads/files.php?type=financial-disclosures&amp;field=reports&amp;uniqueno=${id}&amp;serial=${serial}" target="_blank"><h5 class="card-title">\n ${label}\n</h5></a></div>`).join("")}</ul></div></body></html>`;

test("Wilson: an index of accounts, and each account's files", () => {
  const list = parseWilsonIndex(`<html><body>${account("1700000001", "rivers-dana", "Rivers, Dana- County Commission District 4- 2026")}${account("1500000002", "fox-pat", "Fox, Pat (County Commission Dist 24-2014)", "Archived Accounts")}${account("1700000001", "again", "Listed twice")}</body></html>`);
  assert.deepEqual(list, [{ id: "1700000001", href: "/financials/1700000001/rivers-dana/", title: "Rivers, Dana- County Commission District 4- 2026", active: true }, { id: "1500000002", href: "/financials/1500000002/fox-pat/", title: "Fox, Pat (County Commission Dist 24-2014)", active: false }]);
  assert.deepEqual(["Fox, Pat (County Commission Dist 24-2014)", "Rivers, Dana- School Board Zone 5- 2026", "Orr, Lee Mt Madeup Commission 2018", "Ash, Kim - (Madeup Council 4) 2014", "Stone, Carla -County Commission District 12-2018", "Reeve, Sam (Sheriff)", "Reeve-Vale, Sam J (Trustee) 2022", "Citizens for a Made Up Town - 2012", "Stand for Somewhere 2022"].map(parseAccountTitle), [
    { name: "Fox, Pat", office: "County Commission Dist 24", year: "2014", person: true }, { name: "Rivers, Dana", office: "School Board Zone 5", year: "2026", person: true }, { name: "Orr, Lee", office: "Mt Madeup Commission", year: "2018", person: true },
    { name: "Ash, Kim", office: "Madeup Council 4", year: "2014", person: true }, { name: "Stone, Carla", office: "County Commission District 12", year: "2018", person: true }, { name: "Reeve, Sam", office: "Sheriff", year: "", person: true },
    { name: "Reeve-Vale, Sam J", office: "Trustee", year: "2022", person: true }, { name: "Citizens for a Made Up Town", office: "", year: "2012", person: false }, { name: "Stand for Somewhere", office: "", year: "2022", person: false }]);
  assert.deepEqual(parseWilsonAccount(filesOf("1700000001", [["2", "Dana Rivers AOPT 03052026"], ["4", "Dana Rivers 1st Qtr 04152026"], ["6", "Rivers,Dana Pre Gen 10282026"]])).map((f) => [f.id, f.serial, f.kind, f.date, f.href]),
    [["1700000001", "2", "treasurer", "2026-03-05", "/uploads/files.php?type=financial-disclosures&field=reports&uniqueno=1700000001&serial=2"], ["1700000001", "4", "cfd", "2026-04-15", "/uploads/files.php?type=financial-disclosures&field=reports&uniqueno=1700000001&serial=4"], ["1700000001", "6", "cfd", "2026-10-28", "/uploads/files.php?type=financial-disclosures&field=reports&uniqueno=1700000001&serial=6"]]);
});

// ---- Blount ----
const COVER = "CAMPAIGN FINANCIAL DISCLOSURE STATEMENT For State and Local Candidates 1. DATE OF REPORT 2.a. NAME OF CANDIDATE OR COMMITTEE", SUMMARY = "SUMMARY PAGE - CANDIDATE 13. NAME OF CANDIDATE 14. REPORT COVERING THE PERIOD", LIST = "ITEMIZED STATEMENT OF CONTRIBUTIONS - CANDIDATE 1. NAME OF CANDIDATE";
const TREASURER = "Appointment of Political Treasurer For State and Local Candidates INSTRUCTIONS", EXEMPT = "FINANCIAL DISCLOSURE STATEMENT EXEMPTION Pursuant to TCA", LETTER = "Dear Candidate, thank you for your letter of last week about parking.";

test("Blount: one candidate's long scan is cut into reports at each cover page", () => {
  assert.deepEqual([COVER, `RECEIVED JUN 27 2022 ELECTION COMMISSION ${COVER}`, SUMMARY, LIST, TREASURER, EXEMPT, LETTER, "CAMPAIGN FINANCIAL DISCLOSURE INTERIM REPORT name"].map(pageRole), ["cover", "cover", "page", "page", "treasurer", "other", "unknown", "interim"]);
  assert.deepEqual(pageFacts(`${SUMMARY} FROM01/16/2022 | T0:03/31/2022 RECEIPTS`, 2026), { role: "page", year: "2022", from: "2022-01-16", to: "2022-03-31" });
  assert.deepEqual(pageFacts(`${COVER} 4/25/22 Dana Rivers 3. ELECTION DATE 05/03/2022 signed 4/25/22 and 1/1/2099`, 2026), { role: "cover", year: "2022", from: null, to: null }, "a year that cannot be right is passed over");
  const page = (id, role, extra = {}) => ({ id, role, year: "", from: null, to: null, ...extra });
  const segs = splitBundle([page("p9", "unknown"), page("p1", "cover", { year: "2022" }), page("p2", "cover", { year: "2022" }), page("p3", "page", { year: "2022", from: "2022-01-16", to: "2022-03-31" }), page("p4", "unknown"), page("p5", "page"), page("p6", "unknown"), page("p7", "other"), page("p8", "unknown"), page("p10", "page", { year: "2018" }), page("p11", "treasurer"), page("p12", "interim", { year: "2020" })]);
  assert.deepEqual(segs.map((s) => [s.kind, s.cover, s.ids.join(","), s.year, s.from]), [["cfd", true, "p1", "2022", null], ["cfd", true, "p2,p3,p4,p5", "2022", "2022-01-16"], ["cfd", false, "p10", "2018", null], ["interim", true, "p12", "2020", null]],
    "a loose page inside a report stays with it; one after its last page, and anything after a form that is not a report, is left off");
  assert.deepEqual([pageRange([3, 4, 5, 9]), pageRange([7]), pageRange([1, 2, 4, 5])], ["3 - 5, 9", "7", "1 - 2, 4 - 5"]);
  const listed = parseArchiveList({ data: { totalEntries: 2, colTypes: [{ name: "Name" }, { name: "PageCount" }, { name: "CreationDate" }, { name: "LastModified" }], results: [{ name: "Rivers, Dana", entryId: 5001, type: -2, data: ["Rivers, Dana", 7, "1/27/2022 8:30:10 PM", "6/28/2022 12:05:09 AM"] }, { name: "A folder", entryId: 5002, type: 0, data: ["A folder", 0, "", ""] }, null] } });
  assert.deepEqual(listed, { total: 2, entries: [{ id: "5001", name: "Rivers, Dana", pages: 7, created: "2022-01-27T20:30:10", modified: "2022-06-28T00:05:09" }] });
});

test("a report known only by its year falls in that year's period", () => {
  assert.deepEqual([localCycleOf("", "", "", "2025"), localCycleOf("2024-03-01", "", "", "2026"), localCycleOf("", "", "", "20")], ["2026", "2024", ""]);
});

// ---- the three sites, stood in for, through the app's own county tables ----
const asked = [], pdfs = [];
const web = { // what each stand-in site holds; the test changes it between looks
  wilson: [["1700000001", "rivers-dana", "Rivers, Dana- County Commission District 4- 2026", true, [["2", "Dana Rivers AOPT 03052026"], ["4", "Dana Rivers 1st Qtr 04152026"], ["6", "Dana Rivers Pre-General 07292026"]]], ["1500000002", "fox-pat", "Fox, Pat (County Commission Dist 24-2014)", false, [["8", "Fox, Pat 4th Qtr 01262015"]]], ["1600000003", "stand", "Stand for Somewhere 2022", false, [["2", "Stand for Somewhere PAC Form"]]]],
  // Blount: one file, its pages in order: [page id, text]
  blount: { 5001: { name: "Rivers, Dana", modified: "6/28/2022 6:38:53 PM", pages: [["900", `${COVER} 6/27/2022`], ["901", `${COVER} 4/25/2022`], ["902", `${SUMMARY} FROM 01/16/2022 TO 03/31/2022`], ["903", LIST], ["904", EXEMPT], ["905", TREASURER]] } },
};
const html = (body, headers = []) => new Response(body, { status: 200, headers: [["content-type", "text/html"], ...headers] }), json = (o) => new Response(JSON.stringify(o), { status: 200, headers: [["content-type", "application/json"]] });
async function site(url, init = {}) {
  const u = new URL(url), body = init.body ? JSON.parse(init.body) : null;
  asked.push(`${init.method || "GET"} ${u.host}${u.pathname}`);
  if (u.host === "www.votesumnertn.org") {
    if (u.pathname === "/financial-disclosures-2026-election-cycle/") return html(sumner2026);
    if (u.pathname === "/financial-disclosures-2024-election-cycle/") return html(sumner2024);
    if (u.pathname === "/financial-disclosures-2016-and-2018-election-cycles/") return html("<html><body><h2>County Offices</h2></body></html>");
    if (u.pathname.startsWith("/uploads/files/")) { pdfs.push(url); return new Response(`%PDF-1.4 sumner ${u.pathname}`, { status: 200 }); }
  }
  if (u.host === "www.wilsontnvotes.gov") {
    if (u.pathname === "/financial-disclosures/") return html(`<html><body>${web.wilson.map(([id, slug, title, active]) => account(id, slug, title, active ? "Active Accounts" : "Archived Accounts")).join("")}${Array.from({ length: 60 }, (_, i) => account(String(1400000100 + i), `filler-${i}`, `Filler${i}, Pat (Constable ${i}) 2014`, "Archived Accounts")).join("")}</body></html>`);
    const acct = u.pathname.match(/^\/financials\/(\d+)\//);
    if (acct) return html(filesOf(acct[1], web.wilson.find((a) => a[0] === acct[1])?.[4] || []));
    if (u.pathname === "/uploads/files.php") { pdfs.push(url); return new Response(u.searchParams.get("serial") === "6" ? "<html>not a pdf</html>" : `%PDF-1.4 wilson ${u.search}`, { status: 200 }); }
  }
  if (u.host === "weblink.blounttn.org") {
    if (u.pathname.endsWith("/Browse.aspx")) return u.searchParams.get("cr") ? html("<html>archive</html>", [["set-cookie", "WebLinkSession=made-up; path=/; HttpOnly"]]) : new Response("", { status: 302, headers: [["location", `${url}&cr=1`], ["set-cookie", "AcceptsCookies=1; path=/"]] });
    if (!/WebLinkSession=made-up/.test(init.headers?.cookie || "")) return new Response("no session", { status: 401 });
    if (u.pathname.endsWith("/GetFolderListing2")) return json({ data: { totalEntries: Object.keys(web.blount).length, colTypes: [{ name: "Name" }, { name: "PageCount" }, { name: "CreationDate" }, { name: "LastModified" }], results: body.start === 0 ? Object.entries(web.blount).map(([id, f]) => ({ name: f.name, entryId: Number(id), type: -2, data: [f.name, f.pages.length, "1/27/2022 8:30:10 PM", f.modified] })) : [] } });
    if (u.pathname.endsWith("/GetBasicDocumentInfo")) return json({ data: { name: web.blount[body.entryId].name, pageCount: web.blount[body.entryId].pages.length, pageInfos: [null, ...web.blount[body.entryId].pages.map(([id], i) => ({ pageNum: i + 1, pageId: Number(id) }))] } });
    if (u.pathname.endsWith("/GeneratePDF10.aspx")) return new Response(`key-${u.searchParams.get("key")}-${u.searchParams.get("PageRange").replace(/\s/g, "")}\r\n<html></html>`, { status: 200 });
    if (u.pathname.endsWith("/PDFTransition")) return json({ data: { errMsg: null, success: true, finished: true, completion: 0 } });
    const made = u.pathname.match(/\/PDF10\/key-(\d+)-([\d,-]+)\/(\d+)$/);
    if (made) { pdfs.push(`blount ${made[1]} ${made[2]}`); return new Response(`%PDF-1.4 blount ${made[1]} ${made[2]}`, { status: 200 }); }
  }
  return new Response("not here", { status: 404 });
}
// the PDF tools, stood in for: a made-up Blount PDF says which pages it holds, so its "text" is those pages' text
const numsOf = (range) => range.split(",").flatMap((r) => { const [a, b] = r.split("-").map(Number); return Array.from({ length: (b || a) - a + 1 }, (_, i) => a + i); });
const texts = async (f) => { const m = fs.readFileSync(f, "utf8").match(/blount (\d+) ([\d,-]+)/); return numsOf(m[2]).map((n) => web.blount[m[1]].pages[n - 1][1]); };
const join = async (parts, out) => { fs.writeFileSync(out, `%PDF-1.4 kept ${parts.map((p) => p.page).join(",")} ${"x".repeat(600)}`); return out; };

const { registerLocal } = await import("../server/local.js");
const routes = {}, app = new Proxy({}, { get: (_t, m) => (p, ...h) => { routes[`${m} ${p}`] = h[h.length - 1]; } });
const local = registerLocal(app, { siteFetch: site, siteTools: { texts, join, gapMs: 0, waitMs: 0, budget: { accounts: 100, pages: 60, chunk: 4 } } });
const db = rawDb(), docs = (sub) => db.prepare("SELECT d.doc_id id, d.name, d.kind, d.submitted, d.extract_status st, f.display filer, f.office, f.first, f.last FROM local_doc d LEFT JOIN local_filer f ON f.filer_id = d.filer_id WHERE d.sub = ? ORDER BY d.doc_id").all(sub);
const call = async (r, body = {}) => { let out; const res = { status: () => res, json: (x) => { out = x; return res; } }; await routes[r]({ query: {}, body, params: {} }, res); return out; };

test("the three counties' reports are listed once, under the right candidate, and nothing else is asked of the sites", async () => {
  assert.deepEqual([SITES.map((s) => s.county), NOT_READ.map((s) => s.county)], [["Blount", "Sumner", "Wilson"], ["Maury"]]);
  const first = await local.sites.run({ force: true });
  assert.deepEqual([first.ok, first.errors], [true, {}]);
  // Sumner: seven reports on two pages, one of them linked from both
  const sumner = docs("sumner-site");
  assert.deepEqual(sumner.map((d) => [d.name, d.filer, d.office, d.submitted, d.kind]).sort(), [
    ["Dana Rivers Pre-Gen Aug 2026 Rpt", "Dana Rivers", "County Mayor", "2026", "cfd"], ["Dana Rivers Q1 2026 Report", "Dana Rivers", "County Mayor", "2026", "cfd"], ["Dana Rivers Q3 2026 Report", "Dana Rivers", "City of Madeupville Mayor", "2026", "cfd"],
    ["Kim Ash Year-End 2023 Report", "Kim Ash", "School Board", "2023", "cfd"], ["Lee Orr Q2 2026 Report", "Lee Orr", "County Commissioners District 1", "2026", "cfd"], ["Pat Fox Fourth Quarter 2024 Report", "Pat Fox", "County Commission District 1", "2024", "cfd"],
    ["Pat Fox Q2 2026 Report", "Pat Fox", "County Commission District 1", "2026", "cfd"], ["Sam Reeve Mid-Yr Report", "Sam Reeve, Jr.", "County Commissioners District 2", "2026", "cfd"]].sort());
  assert.equal(sumner.filter((d) => d.name === "Pat Fox Q2 2026 Report").length, 1, "the same file linked from two pages is one report");
  assert.deepEqual([sumner.find((d) => d.filer === "Sam Reeve, Jr.").first, sumner.find((d) => d.filer === "Sam Reeve, Jr.").last], ["Sam", "Reeve"]);
  // Wilson: only reports, dated by the county's own name for the file; a committee's form and a treasurer's appointment are not reports
  assert.deepEqual(docs("wilson-site").map((d) => [d.id, d.name, d.filer, d.office, d.submitted]), [["WILSON-1500000002-8", "Fox, Pat 4th Qtr 01262015", "Fox, Pat", "County Commission Dist 24", "2015-01-26"],
    ["WILSON-1700000001-4", "Dana Rivers 1st Qtr 04152026", "Rivers, Dana", "County Commission District 4", "2026-04-15"], ["WILSON-1700000001-6", "Dana Rivers Pre-General 07292026", "Rivers, Dana", "County Commission District 4", "2026-07-29"]]);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM local_site_part WHERE sub = 'wilson-site' AND checked_at IS NOT NULL").get().n, 63, "every account was opened once");
  // Blount: six pages are three reports (the exemption and the treasurer's form are not), each known by its cover's page number
  assert.deepEqual(docs("blount-site").map((d) => [d.id, d.name, d.filer, d.submitted, d.kind]), [["BLOUNT-5001-900", "Campaign financial disclosure, 2022", "Rivers, Dana", "2022", "cfd"], ["BLOUNT-5001-901", "Campaign financial disclosure, 2022-01-16 to 2022-03-31", "Rivers, Dana", "2022", "cfd"]]);
  assert.deepEqual(JSON.parse(db.prepare("SELECT pages FROM local_site_doc WHERE doc_id = 'BLOUNT-5001-901'").get().pages), ["901", "902", "903"]);
  assert.deepEqual(pdfs, ["blount 5001 1-4", "blount 5001 5-6"], "the archive was asked for each page once, a few at a time; no report was fetched yet");
  assert.ok(asked.every((a) => /^(GET|POST) (www\.votesumnertn\.org|www\.wilsontnvotes\.gov|weblink\.blounttn\.org)\//.test(a)) && !asked.some((a) => /maury|admin/i.test(a)), "only the three sites, and never an address under /Admin");
  const st = await call("get /api/tn/local/sites");
  assert.deepEqual(st.sites.map((s) => [s.county, s.parts, s.partsDone, s.reports, s.waiting]), [["Blount", 1, 1, 2, 2], ["Sumner", 3, 3, 8, 8], ["Wilson", 63, 63, 3, 3]]);
  assert.equal(st.notRead[0].county, "Maury");
  const src = await call("get /api/tn/local/sources"), blount = src.sources.find((s) => s.sub === "blount-site");
  assert.deepEqual([blount.county, blount.site, blount.uploads, blount.url, blount.docs], ["Blount", true, false, SITES[0].url, 2]);
});

test("a second look adds only what is new, and a file the county added to keeps its reports", async () => {
  const before = { sumner: docs("sumner-site").length, wilson: docs("wilson-site").length }, n = asked.length;
  pdfs.length = 0;
  web.wilson[0][4].push(["8", "Dana Rivers 3rd Qtr 10212026"]);
  // the county puts a new report at the front of the file, and one more page on the back of an old one
  web.blount[5001].pages = [["910", `${COVER} 10/13/2026`], ["911", `${SUMMARY} FROM 07/01/2026 TO 09/30/2026`], ...web.blount[5001].pages.slice(0, 4), ["912", LIST], ...web.blount[5001].pages.slice(4)];
  web.blount[5001].modified = "10/13/2026 3:54:56 PM";
  db.prepare("UPDATE local_doc SET extract_status = 'done' WHERE doc_id IN ('BLOUNT-5001-900', 'BLOUNT-5001-901')").run(); // both were read in the meantime
  db.prepare("UPDATE local_site_part SET checked_at = checked_at - 8 * 86400000 WHERE sub = 'wilson-site'").run(); // a week has gone by
  const again = await local.sites.run({ force: true });
  assert.deepEqual(again.errors, {});
  assert.deepEqual([docs("sumner-site").length - before.sumner, docs("wilson-site").length - before.wilson], [0, 1]);
  assert.equal(asked.slice(n).filter((a) => a.startsWith("GET www.wilsontnvotes.gov/financials/")).length, 1, "only the account that is still open was opened again");
  assert.deepEqual(docs("blount-site").map((d) => [d.id, d.name, d.st]), [["BLOUNT-5001-900", "Campaign financial disclosure, 2022", "done"], ["BLOUNT-5001-901", "Campaign financial disclosure, 2022-01-16 to 2022-03-31", "none"], ["BLOUNT-5001-910", "Campaign financial disclosure, 2026-07-01 to 2026-09-30", "none"]],
    "the new report is added; the one that gained a page is read again; the untouched one is left as read");
  assert.deepEqual(pdfs, ["blount 5001 1-2", "blount 5001 7"], "only the three pages not seen before were fetched");
  assert.deepEqual(JSON.parse(db.prepare("SELECT pages FROM local_site_doc WHERE doc_id = 'BLOUNT-5001-901'").get().pages), ["901", "902", "903", "912"]);
});

test("the reader gets each report's PDF from where it sits now", async () => {
  const doc = (id) => db.prepare("SELECT * FROM local_doc WHERE doc_id = ?").get(id);
  pdfs.length = 0;
  // the new Blount report's pages were in hand when it was found, so its PDF was kept and the archive is not asked again
  assert.ok(local.sites.kept("BLOUNT-5001-910") && fs.readFileSync(local.sites.kept("BLOUNT-5001-910"), "utf8").startsWith("%PDF-1.4 kept 1,2"));
  // the older one is asked for by where its pages are today: 4 to 6, and the page added at 7
  assert.equal((await local.sites.pdf(doc("BLOUNT-5001-901"))).toString().trim(), "%PDF-1.4 blount 5001 4-7");
  const sumner = docs("sumner-site").find((d) => d.name === "Lee Orr Q2 2026 Report");
  assert.equal((await local.sites.pdf(doc(sumner.id))).toString(), "%PDF-1.4 sumner /uploads/files/ccc2.pdf");
  assert.match((await local.sites.pdf(doc("WILSON-1700000001-4"))).toString(), /^%PDF-1\.4 wilson .*uniqueno=1700000001&serial=4$/);
  assert.deepEqual(pdfs.length, 3);
  // a county that moved a report's pages away: the report is not read from the wrong pages
  web.blount[5001].pages = web.blount[5001].pages.filter(([id]) => id !== "902");
  await assert.rejects(local.sites.pdf(doc("BLOUNT-5001-901")), /changed this file/);
  assert.equal(db.prepare("SELECT done_mark FROM local_site_part WHERE sub = 'blount-site' AND id = '5001'").get().done_mark, null, "and the file is cut again at the next look");
  // a file that is not a PDF is refused by the reader's own check
  await assert.rejects(local.readOne(doc("WILSON-1700000001-6")), /did not return a PDF/);
  assert.equal(doc("WILSON-1700000001-6").extract_status, "failed");
});

test("one report posted under two links is counted once", () => {
  // Sumner lists the same pre-general report twice for one candidate; a third report of the same period is a different one
  const filer = "SITE-SUMNER-TWINS", put = db.prepare("INSERT INTO local_doc (doc_id, filer_id, sub, name, kind, submitted, efiled, extract_status, period_start, period_end, first_seen) VALUES (?, ?, 'sumner-site', ?, 'cfd', '2022', 0, 'done', ?, ?, 1)");
  const row = db.prepare("INSERT INTO local_item (doc_id, sub, filer_id, kind, name, norm, date, amount, source, review) VALUES (?, 'sumner-site', ?, ?, ?, ?, ?, ?, 'ocr', ?)");
  put.run("TWIN-A", filer, "Pre-Gen 2022 Report", "2022-07-01", "2022-07-25"); put.run("TWIN-B", filer, "Pre-Gen 2022 Report", "2022-07-01", "2022-07-25"); put.run("TWIN-C", filer, "Third Quarter 2022 Report", "2022-07-26", "2022-09-30");
  const gifts = [["contribution", "Made Up LLC", "2022-07-03", 500], ["contribution", "Pat Fox", "2022-07-09", 250], ["contribution", "Kim Ash", null, 100], ["expenditure", "Nowhere Printing", null, 320]];
  for (const [kind, name, date, amount] of gifts) { row.run("TWIN-A", filer, kind, name, name.toUpperCase(), date, amount, "ok"); row.run("TWIN-B", filer, kind, name, name.toUpperCase(), date, amount, kind === "expenditure" ? "pending" : "ok"); }
  row.run("TWIN-A", filer, "contribution", "Lee Orr", "LEE ORR", "2022-07-20", 75, "ok"); // one copy was read a little more fully
  for (const [kind, name, date, amount] of gifts.slice(0, 3)) row.run("TWIN-C", filer, kind, name, name.toUpperCase(), "2022-08-15", amount, "ok"); // the same donors again, a quarter later: not a copy
  const out = local.repairStored();
  assert.ok(out.subs > 0);
  const by = (id) => db.prepare("SELECT name, review, flags FROM local_item WHERE doc_id = ? ORDER BY id").all(id).map((r) => `${r.name}:${r.review}`);
  assert.deepEqual(by("TWIN-A"), ["Made Up LLC:ok", "Pat Fox:ok", "Kim Ash:ok", "Nowhere Printing:ok", "Lee Orr:ok"], "the fuller copy stands");
  assert.deepEqual(by("TWIN-B"), ["Made Up LLC:repeat", "Pat Fox:repeat", "Kim Ash:repeat", "Nowhere Printing:repeat"], "the other copy is kept but not counted");
  assert.deepEqual(by("TWIN-C"), ["Made Up LLC:ok", "Pat Fox:ok", "Kim Ash:ok"]);
  assert.equal(db.prepare("SELECT flags FROM local_item WHERE doc_id = 'TWIN-B' LIMIT 1").get().flags, '["same_report_on_file_twice"]');
});
