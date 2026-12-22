// Penalties and late filers: the Registry's minutes are read in both of the styles they have been written in, its
// lists and deadlines are read as it publishes them, and stand-ins for tn.gov and the FEC feed the whole run.
// Every name here is invented.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fec-penalty-"));
process.env.DATA_DIR = dir;
const { rawDb, settingGet, settingSet } = await import("../server/db.js");
const { parseMinutes, motionsOf, parseDelinquent, parseDeadlines, parseFines, caseOf, isoDate, registerPenalties, FINES_URL } = await import("../server/penalties.js");

const NEW = `                         Tennessee Registry of Election Finance
                           March 31, 2026, Meeting Minutes
The Registry met at approximately 9:30 AM on March 31, 2026, in the Nashville Room.
Member Orr moved to adopt the minutes from the previous meeting, seconded by Member
Fox. The motion passed unanimously.
Sworn Complaints
Dana Rivers/Made Up County Sheriff’s Department by Lee Orr, Case No. C26-01
Member Fox moved to take no action in this matter, seconded by Member Orr. The
motion passed unanimously.
                                    3.31.26 Minutes 1 of 5
Requests for Reconsideration:
Pat Fox, Jr., Case No. 25-92
Member Orr moved to assess a civil penalty in the amount of $750 against the Respondent.
The motion was not seconded. Member Fox moved to reconsider this matter, seconded by
Member Orr. The motion passed unanimously. The Registry then reset this matter to the
Registry’s July 2026 meeting.
Made Up Builders PAC, Case Nos. 25-110, 25-111
Member Orr moved to reduce the civil penalty to $500 in each case but withdrew the motion.
Member Fox moved to reduce the civil penalty in these matters to $250 each, $500 total.
The motion passed unanimously.
Carla Stone, Case No. 25-136
Member Orr moved to reconsider this matter, seconded by Member Fox. The motion
passed unanimously. Member Fox moved to rescind the civil penalty previously entered in
this matter, seconded by Member Orr. The motion passed unanimously.
Show Cause Hearings for Consideration of Civil Penalty Order/Statements Submitted:
Joe Marsh, Case No. 25-95
Member Orr moved to assess a civil penalty in the amount of $250, seconded by Member
Fox. The motion passed unanimously.
Persons Subject to Possible Issuance of Show Cause Notice:
Young Gifted and Made Up PAC, Ann Quill, East Nowhere Democratic Club, Gibson County
Made Up Party, A.Z. Lark, Jr.
Member Fox moved to consolidate and take no action regarding the above-referenced
matters, seconded by Member Orr. The motion passed unanimously.
Zed Hale, Rory Wayne
Vale, MADEUPPAC
Member Fox moved to consolidate and issue show cause notices in the above-referenced
matters, seconded by Member Orr. The motion passed unanimously.
Kim Lee, Case No. 25-119, Ron Ransom, Case No. 25-126, Tam Sawyer, Case No.
25-131
Member Fox moved to consolidate these matters and to rescind the civil penalty orders,
seconded by Member Orr. The motion passed unanimously.
`;
const MID = `Tennessee Registry of Election Finance
January 19, 2023 Meeting Minutes
Show Cause Hearings
Made Up PAC, Case No. 22-56: Lee Orr, PAC Treasurer, personally appeared before
the Registry and offered a statement. After a lengthy discussion,
Member Fox moved to assess a total civil penalty of $1000. Member Stone offered
a friendly amendment to the motion to assess a total civil penalty of $2500, which was
accepted. Member Stone seconded the motion as amended. However, the motion
failed on roll call vote (3-3). Following further discussion, Member Fox moved to
assess a total civil penalty of $5000 for Case Nos. 22-25, 22-37, and 22-56. Member
Marsh seconded the motion. The motion carried 5-1 by roll call vote (Member
Orr opposed). Member Stone then moved to take no action on those matters
before the board for possible issuance of a show cause notice. Member Marsh
seconded the motion, which was approved.
Reconsiderations
Pat Fox, Case No. 22-29: After a short discussion, Member Stone moved to reconsider the
civil penalty assessed in this matter. Member Orr seconded the motion, which was approved.
Member Orr moved to reduce the assessed civil penalty to $0. Member Fox seconded the
motion, which was unanimously approved.
Consideration of Civil Penalty Orders
Dana Rivers, Case Nos. 22-41 and 22-42: Consideration of these matters was consolidated.
After a short discussion of the facts of these matters, Member Marsh moved to assess a
civil penalty of $10,000 in each matter (total, $20,000). Member Orr seconded the motion,
which was unanimously approved.
Ann Quill, Case No. 22-50: Deferred to the Registry’s Next Scheduled Meeting.
Persons Subject to Possible Issuance of Show Cause Notice
Name                                   Issue
Zed Hale                               Issue Show Cause
Made Up Voice for Life (3Q)            Take No Action
`;
const OLDER = `MINUTES OF THE REGISTRY OF ELECTION FINANCE
January 9, 2019
        18-65 Dana Rivers, for failure to file a 2018 Pre-Primary campaign financial
disclosure report. Class two (2), no report filed, maximum ten thousand ($10,000) civil
penalty. Ms. Rivers has had no previous matters before the board.
        On motion by Orr, seconded by Fox, the board voted unanimously to assess
Ms. Rivers a $10,000 civil penalty.
        18-05 Lee Orr, for failure to timely file a 2017 Year-End Supplemental
campaign financial disclosure report. Class two (2), 39 days late, maximum ten thousand
($10,000) civil penalty.
        The board voted at its July 10, 2018 meeting to assess Rep. Orr a $1,200 civil
penalty. Rep. Orr requested a reconsideration of the $1,200 civil penalty assessment.
        A motion was made by Fox to consolidate Cases 18-05, 18-58 and 18-59. The
motion to consolidate Cases 18-05, 18-58 and 18-59 died for a lack of a second. On
motion by Fox, seconded by Stone, the board voted unanimously to reconsider the
$1,200 civil penalty assessment. On motion by Stone, seconded by Marsh, the board voted
                                           2
unanimously to assess Rep. Orr a $300 civil penalty.
        18-50 Pat Fox, for failure to file a 2018 Pre-Primary campaign financial disclosure
report. Class two (2), no report filed, maximum ten thousand ($10,000) civil penalty.
        On motion by Stone, seconded by Marsh, the board voted unanimously to
reconsider the $5,000 civil penalty. On motion by Fox, seconded by Stone, the
board voted unanimously to reduce the civil penalty from $5,000 to $0.
        05-32 MADE UP PAC, for failure to file a 2005 1st quarter campaign financial
disclosure report. Class two (2), no report filed, maximum ten thousand ($10,000) civil
penalty.
        The board voted at its July 13, 2005 meeting to assess the organization a $500
civil penalty.
        On motion by Stone, seconded by Orr, the board voted unanimously not to
reconsider the civil penalty assessment and to consider the $500 assessment against the
organization final.
`;
const brief = (m) => [m.cases.join(","), m.name, m.kind, m.amount, m.basis, m.total, m.sure];

test("minutes written as they are now: a name and case number, then what was moved and whether it carried", () => {
  const m = parseMinutes(NEW);
  assert.equal(m.date, "2026-03-31");
  const cased = m.matters.filter((x) => x.cases.length);
  assert.deepEqual(cased.map(brief), [
    ["C26-01", "Dana Rivers/Made Up County Sheriff’s Department", "no action", null, "", null, true],
    ["25-92", "Pat Fox, Jr.", "continued", null, "", null, true],            // the motion to assess $750 was not seconded
    ["25-110,25-111", "Made Up Builders PAC", "reduced", 250, "each", 500, true], // the $500 motion was withdrawn
    ["25-136", "Carla Stone", "rescinded", 0, "", 0, true],
    ["25-95", "Joe Marsh", "assessed", 250, "", 250, true],
    ["25-119", "Kim Lee", "rescinded", 0, "each", 0, true], ["25-126", "Ron Ransom", "rescinded", 0, "each", 0, true], ["25-131", "Tam Sawyer", "rescinded", 0, "each", 0, true],
  ]);
  assert.deepEqual([cased[0].by, cased[0].section, cased[4].section], ["Lee Orr", "Sworn Complaints", "Show Cause Hearings for Consideration of Civil Penalty Order/Statements Submitted"]);
  assert.match(cased[2].quote, /^Member Fox moved to reduce the civil penalty in these matters to \$250 each/);
  // rows of names with no case number: a name that runs on to the next line is one name
  assert.deepEqual(m.matters.filter((x) => !x.cases.length).map((x) => [x.name, x.kind]), [["Young Gifted and Made Up PAC", "no action"], ["Ann Quill", "no action"], ["East Nowhere Democratic Club", "no action"], ["Gibson County Made Up Party", "no action"], ["A.Z. Lark, Jr.", "no action"],
    ["Zed Hale", "show cause"], ["Rory Wayne Vale", "show cause"], ["MADEUPPAC", "show cause"]]);
});

test("minutes of a few years ago: the text runs on after the case number, and a failed motion does not count", () => {
  const m = parseMinutes(MID);
  assert.equal(m.date, "2023-01-19");
  assert.deepEqual(m.matters.map(brief), [
    ["22-56", "Made Up PAC", "assessed", 5000, "total", 5000, true],          // $1,000 and $2,500 failed 3-3; the later "no action" was about something else
    ["22-29", "Pat Fox", "reduced", 0, "", 0, true],
    ["22-41,22-42", "Dana Rivers", "assessed", 10000, "each", 20000, true],
    ["22-50", "Ann Quill", "continued", null, "", null, true],
    ["", "Zed Hale", "show cause", null, "", null, true], ["", "Made Up Voice for Life", "no action", null, "", null, true],
  ]);
  assert.deepEqual([m.matters[1].section, m.matters[2].section], ["Reconsiderations", "Consideration of Civil Penalty Orders"]);
});

test("older minutes: the case number first, what the filer failed to do, and what the board voted", () => {
  const m = parseMinutes(OLDER);
  assert.equal(m.date, "2019-01-09");
  assert.deepEqual(m.matters.map(brief), [["18-65", "Dana Rivers", "assessed", 10000, "", 10000, true], ["18-05", "Lee Orr", "assessed", 300, "", 300, true], ["18-50", "Pat Fox", "reduced", 0, "", 0, true], ["05-32", "MADE UP PAC", "upheld", 500, "", 500, true]]);
  assert.equal(m.matters[0].violation, "failure to file a 2018 Pre-Primary campaign financial disclosure report");
  assert.equal(m.matters[2].was, 5000);
  // what an earlier meeting did is history, not this meeting's vote
  assert.deepEqual(motionsOf("The board voted at its July 10, 2018 meeting to assess Rep. Orr a $1,200 civil penalty.").map((x) => [x.type, x.amount, x.earlier]), [["assessed", 1200, true]]);
  assert.deepEqual(motionsOf("Member Orr moved to assess a civil penalty of $750. The motion was not seconded.").map((x) => [x.type, x.passed]), [["assessed", false]]);
});

test("the Registry's list of those who have not filed, its deadlines, and the FEC's fines and cases", () => {
  const d = parseDelinquent("2026 Delinquent Candidate Filers\nBelow is a list of candidates who have failed to file campaign financial disclosure reports in 2026 and the reports\nthat they have failed to file.\n\n1st Quarter\n\nDana Rivers\nLee Orr\n\nPre-Primary\nPat Fox, Jr.\n");
  assert.deepEqual(d, { year: "2026", kind: "candidate", rows: [{ report: "1st Quarter", name: "Dana Rivers" }, { report: "1st Quarter", name: "Lee Orr" }, { report: "Pre-Primary", name: "Pat Fox, Jr." }] });
  assert.equal(parseDelinquent("2025 Delinquent PAC Filers\nMid-Year Supplemental\nMADE UP PAC\n").kind, "pac");
  const dl = parseDeadlines(`<div><button class="accordion-button"> 2026- PAC filing deadline </button><div class="tn-rte"><p><strong>1st Quarter - Due 4/10/2026</strong></p><p>1st Quarter campaign financial disclosures cover the period January 16, 2026 through March 31, 2026</p>
    <p><strong>4th Quarter - Due 1/25/2027</strong><br /></p><p>4th Quarter campaign financial disclosures cover the period October 25, 2026 through January 15, 2027</p></div>
    <button class="accordion-button">2026 Elections August Primary and November General</button><p><strong>Pre-Primary - Due 7/30/2026</strong></p><p>The report will cover the following period:</p><p>July 1, 2026 through July 27, 2026</p></div>`);
  assert.deepEqual(dl, [{ year: "2026", schedule: "PAC", report: "1st Quarter", due: "2026-04-10", from: "2026-01-16", to: "2026-03-31" }, { year: "2026", schedule: "PAC", report: "4th Quarter", due: "2027-01-25", from: "2026-10-25", to: "2027-01-15" },
    { year: "2026", schedule: "Elections August Primary and November General", report: "Pre-Primary", due: "2026-07-30", from: "2026-07-01", to: "2026-07-27" }]);
  assert.deepEqual([isoDate("March 31, 2026"), isoDate("4/10/2026"), isoDate("nothing")], ["2026-03-31", "2026-04-10", ""]);
  const f = parseFines('case_number,cmte_id,cmte_name,report_type,report_year,fine_amount,office,state,district,cand_name,late_filed_not_filed,paid_yes_no\n4855,C00000001,"RIVERS, DANA FOR CONGRESS",48H,2024,7185,H,TN,07,"RIVERS, DANA",L,Y\n12,C00000002,MADE UP PAC,Q2,2001,250,,,,,N,N\n');
  assert.deepEqual(f.map((x) => [x.no, x.cmteId, x.name, x.amount, x.state, x.late, x.paid]), [["4855", "C00000001", "RIVERS, DANA FOR CONGRESS", 7185, "TN", "L", "Y"], ["12", "C00000002", "MADE UP PAC", 250, "", "N", "N"]]);
  assert.throws(() => parseFines("a,b\n1,2\n"), /not laid out/);
  const c = caseOf({ type: "murs", no: "8282", name: "Made Up Party", open_date: "2023-08-10T00:00:00", close_date: "2024-12-02T00:00:00", election_cycles: [2024], respondents: ["Made Up Party (Registered Cmte)", "Orr, Lee"],
    dispositions: [{ respondent: "Orr, Lee", disposition: "Conciliation: Pre Probable Cause", penalty: 43500 }, { respondent: "Made Up Party", disposition: "Conciliation: Pre Probable Cause", penalty: 43500 }], subjects: [{ subject: "Reporting" }], documents: [{ url: "/files/legal/murs/8282/8282_12.pdf" }], url: "/legal/matter-under-review/8282/" });
  assert.deepEqual([c.type, c.no, c.opened, c.closed, c.penalty, c.outcomes, c.subjects, c.url, c.doc], ["mur", "8282", "2023-08-10", "2024-12-02", 43500, ["Conciliation: Pre Probable Cause"], ["Reporting"], "https://www.fec.gov/legal/matter-under-review/8282/", "https://www.fec.gov/files/legal/murs/8282/8282_12.pdf"], "a settlement listed under each respondent is one penalty");
});

// ---- stand-ins for tn.gov and the FEC ----
const TN = "https://www.tn.gov", pdfs = new Map([["/content/dam/tn/tref/documents/events/2026/March2026Minutes.pdf", NEW], ["/content/dam/tn/tref/documents/deliquent/2026%20Delinquent%20Candidate%20Filers.pdf", "2026 Delinquent Candidate Filers\n1st Quarter\nDana Rivers\nLee Orr\n"], ["/content/dam/tn/tref/documents/deliquent/2026%20Delinquent%20PAC%20Filers.pdf", "2026 Delinquent PAC Filers\n3rd Quarter\nMADE UP PAC\n"]]);
const htmls = new Map([
  ["/tref/calendar.2026-03.html", `<a href="https://www.tn.gov/tref/calendar/2026/3/24/march-registry-meeting.html">Registry</a><a href="/tref/calendar/2026/3/10/ethics-commission-meeting.html">Ethics</a>`],
  ["/tref/calendar/2026/3/24/march-registry-meeting.html", `<h1>March Registry Meeting</h1><a href="/content/dam/tn/tref/documents/events/2026/March%20Agenda.pdf">Agenda</a><a href="/content/dam/tn/tref/documents/events/2026/March2026Minutes.pdf">Minutes</a>`],
  ["/tref/calendar/2026/3/10/ethics-commission-meeting.html", `<h1>Ethics Commission Meeting</h1><a href="/content/dam/tn/tec/minutes.pdf">Minutes</a>`],
  ["/tref/calendar/2026/4/21/april-registry-meeting.html", `<h1>April Registry Meeting</h1><a href="/content/dam/tn/tref/documents/events/2026/April%20Agenda.pdf">Agenda</a>`],
  ["/tref/calendar.2026-04.html", `<a href="/tref/calendar/2026/4/21/april-registry-meeting.html">Registry</a>`],
  ["/tref/tref-candidates/tref-candidate-delinquent-filers.html", `<a href="/content/dam/tn/tref/documents/deliquent/2026%20Delinquent%20Candidate%20Filers.pdf">2026 Delinquent Candidate Filers</a>`],
  ["/tref/tref-pacs/tref-pac-delinquent-filers.html", `<a href="/content/dam/tn/tref/documents/deliquent/2026%20Delinquent%20PAC%20Filers.pdf">2026 Delinquent PAC Filers</a>`],
  ["/tref/tref-candidates/tref-candidate-filing-deadlines.html", `<button>2026 Elections August Primary and November General</button><p><strong>1st Quarter - Due 4/10/2026</strong></p><p>January 16, 2026 through March 31, 2026</p><p><strong>4th Quarter - Due 1/25/2027</strong></p><p>October 25, 2026 through January 15, 2027</p>`],
  ["/tref/tref-pacs/tref-pac-filing-deadlines.html", `<button>2026- PAC filing deadline</button><p><strong>3rd Quarter - Due 10/13/2026</strong></p><p>3rd Quarter campaign financial disclosures cover the period July 28, 2026 through September 30, 2026</p>`],
]);
const asked = [];
const site = async (url) => {
  const u = new URL(url); asked.push(u.pathname);
  const ok = (body) => ({ ok: true, status: 200, text: async () => body, arrayBuffer: async () => Buffer.from(body) });
  if (url === FINES_URL) return ok('case_number,cmte_id,cmte_name,report_type,report_year,fine_amount,office,state,district,cand_name,late_filed_not_filed,paid_yes_no\n4855,C00000001,"RIVERS, DANA FOR CONGRESS",48H,2024,7185,H,TN,07,"RIVERS, DANA",L,Y\n12,C00000002,ELSEWHERE PAC,Q2,2001,250,,,,,N,N\n');
  if (pdfs.has(u.pathname)) return ok(pdfs.get(u.pathname));
  if (htmls.has(u.pathname)) return ok(htmls.get(u.pathname));
  return { ok: u.pathname.startsWith("/tref/calendar."), status: u.pathname.startsWith("/tref/calendar.") ? 200 : 404, text: async () => "", arrayBuffer: async () => Buffer.alloc(0) };
};
const fec = async (p, q) => {
  if (p === "legal/search/") { const all = { murs: [{ type: "murs", no: "8000", name: "Rivers for Congress", open_date: "2025-01-02T00:00:00", close_date: "2025-06-01T00:00:00", respondents: ["Rivers, Dana for Congress (C00000001)"], dispositions: [{ disposition: "Conciliation", penalty: 9000 }], url: "/legal/matter-under-review/8000/" },
      { type: "murs", no: "7999", name: "Elsewhere PAC", open_date: "2024-01-02T00:00:00", respondents: ["Elsewhere PAC"], dispositions: [], url: "/legal/matter-under-review/7999/" }], adrs: [] };
    const list = all[q.type].slice(Number(q.from_hit), Number(q.from_hit) + 200); return { [q.type]: list, [`total_${q.type}`]: all[q.type].length }; }
  if (p === "reporting-dates/") return { results: [{ report_type: "Q1", report_type_full: "APRIL QUARTERLY", due_date: `${q.report_year}-04-15` }, { report_type: "12P", due_date: `${q.report_year}-07-25` }] };
  throw new Error(`unexpected ${p}`);
};
const db = rawDb(), routes = {}, app = new Proxy({}, { get: (_t, m) => (p, ...h) => { routes[`${m} ${p}`] = h[h.length - 1]; } });
const call = async (r, { query = {}, body = {} } = {}) => { let code = 200, out; const res = { status: (c) => { code = c; return res; }, json: (x) => { out = x; return res; } }; await routes[r]({ query, body, params: {} }, res); return { code, ...out }; };
db.prepare("INSERT INTO fec_committee (cmte_id, name, state, first_seen, fetched_at) VALUES ('C00000001', 'RIVERS, DANA FOR CONGRESS', 'TN', 1, 1)").run();
let clock = Date.parse("2026-04-25T12:00:00Z");
const pen = registerPenalties(app, { db, settingGet, settingSet, fecFetch: fec, fetcher: site, toText: async (buf) => buf.toString("utf8"), gapMs: 0, background: false, now: () => clock, firstYear: 2026 });

test("one run gathers the minutes, the lists, the deadlines, the fines and the cases, and the pages show them", async () => {
  const r = await pen.runAll({ force: true });
  assert.deepEqual(r.errors, []);
  const p = await call("get /api/tn/penalties", { query: {} });
  assert.deepEqual([p.status.minutes.read, p.status.minutes.to, p.total, p.totals.assessedN, p.totals.assessed, p.totals.reducedN, p.totals.rescindedN], [1, "2026-03-31", 16, 1, 250, 1, 4]);
  assert.ok(!asked.includes("/content/dam/tn/tec/minutes.pdf"), "the Ethics Commission's meetings on the same calendar are left alone");
  const money = await call("get /api/tn/penalties", { query: { kind: "money" } });
  assert.deepEqual(money.rows.map((x) => [x.cases, x.name, x.kind, x.amount, x.total, x.minutes]), [["25-110, 25-111", "Made Up Builders PAC", "reduced", 250, 500, `${TN}/content/dam/tn/tref/documents/events/2026/March2026Minutes.pdf`], ["25-95", "Joe Marsh", "assessed", 250, 250, `${TN}/content/dam/tn/tref/documents/events/2026/March2026Minutes.pdf`]]);
  assert.equal((await call("get /api/tn/penalties", { query: { q: "pat fox" } })).rows[0].cases, "25-92");
  assert.equal((await call("get /api/tn/penalties/history", { query: { case: "25-111" } })).rows.length, 1);
  assert.equal((await call("get /api/tn/penalties", { query: { cycle: "2024" } })).total, 0);
  const nf = await call("get /api/tn/penalties/notfiled", { query: {} });
  assert.deepEqual(nf.rows.map((x) => [x.kind, x.report, x.name, x.still]), [["candidate", "1st Quarter", "Dana Rivers", true], ["candidate", "1st Quarter", "Lee Orr", true], ["pac", "3rd Quarter", "MADE UP PAC", true]]);
  // federal: only what touches Tennessee unless asked for all
  const e = await call("get /api/enforcement/federal", { query: {} });
  assert.deepEqual([e.fines.map((x) => [x.no, x.amount, x.late, x.paid]), e.cases.map((x) => [x.type, x.no, x.penalty, x.why])], [[["4855", 7185, "filed late", "paid"]], [["mur", "8000", 9000, "RIVERS, DANA FOR CONGRESS (C00000001)"]]]);
  const all = await call("get /api/enforcement/federal", { query: { tn: "0" } });
  assert.deepEqual([all.fines.length, all.cases.length], [2, 2]);
  const cal = await call("get /api/tn/calendar");
  assert.deepEqual(cal.deadlines.map((x) => [x.level, x.report, x.due, x.past]), [["state", "1st Quarter", "2026-04-10", true], ["federal", "APRIL QUARTERLY", "2026-04-15", true], ["state", "3rd Quarter", "2026-10-13", false]]);
  assert.equal(cal.notFiled.rows.length, 3);
});

test("the minutes not posted yet are asked for again later, and a name that leaves the Registry's list is marked", async () => {
  assert.equal(pen.status().minutes.read, 1);
  htmls.set("/tref/calendar/2026/4/21/april-registry-meeting.html", `<h1>April Registry Meeting</h1><a href="/content/dam/tn/tref/documents/events/2026/April2026Minutes.pdf">Minutes</a>`);
  pdfs.set("/content/dam/tn/tref/documents/events/2026/April2026Minutes.pdf", "Tennessee Registry of Election Finance\nApril 21, 2026, Meeting Minutes\nRequests for Reconsideration:\nJoe Marsh, Case No. 25-95\nMember Fox moved to reduce the civil penalty entered in this matter to $100, seconded by Member Orr. The motion passed unanimously.\n");
  pdfs.set("/content/dam/tn/tref/documents/deliquent/2026%20Delinquent%20Candidate%20Filers.pdf", "2026 Delinquent Candidate Filers\n1st Quarter\nLee Orr\n");
  clock += 8 * 86_400_000;
  const r = await pen.runAll();
  assert.deepEqual(r.errors, []);
  assert.deepEqual((await call("get /api/tn/penalties/history", { query: { case: "25-95" } })).rows.map((x) => [x.meeting, x.kind, x.amount]), [["2026-03-31", "assessed", 250], ["2026-04-21", "reduced", 100]]);
  assert.deepEqual((await call("get /api/tn/penalties/notfiled", { query: { kind: "candidate" } })).rows.map((x) => [x.name, x.still]), [["Dana Rivers", false], ["Lee Orr", true]]);
});
