// Congress: the files the House and Senate publish are read as they are written, and a stand-in for those sites feeds
// one whole run. People and committees here are invented.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fec-congress-"));
process.env.DATA_DIR = dir;
const { rawDb, settingGet, settingSet } = await import("../server/db.js");
const { parseHouseVote, parseHouseIndex, parseSenateMenu, parseSenateVote, parseFdIndex, fdUrl, fdKind, parseLd203, parseLdaReport, filingKey, standing, LDA_CITE, tennesseeMatcher, dayOf, congressOf, registerCongress, MEMBERS_URL } = await import("../server/congress.js");

const house = (n, votes, extra = "") => `<?xml version="1.0"?><rollcall-vote><vote-metadata><congress>119</congress><session>2nd</session><chamber>U.S. House of Representatives</chamber><rollcall-num>${n}</rollcall-num><legis-num>H R 65${n}</legis-num>
  <vote-question>On Passage</vote-question><vote-type>YEA-AND-NAY</vote-type><vote-result>Passed</vote-result><action-date>21-Dec-2026</action-date><vote-desc>Made Up Roads &amp; Bridges Act</vote-desc>${extra}
  <vote-totals><totals-by-party><party>Republican</party><yea-total>167</yea-total><nay-total>0</nay-total></totals-by-party><totals-by-vote><total-stub>Totals</total-stub><yea-total>230</yea-total><nay-total>190</nay-total><present-total>1</present-total><not-voting-total>12</not-voting-total></totals-by-vote></vote-totals></vote-metadata>
  <vote-data>${votes.map(([id, name, st, v]) => `<recorded-vote><legislator name-id="${id}" sort-field="${name}" party="R" state="${st}" role="legislator">${name}</legislator><vote>${v}</vote></recorded-vote>`).join("")}</vote-data></rollcall-vote>`;
const senate = (n, votes) => `<?xml version="1.0"?><roll_call_vote><congress>119</congress><session>2</session><congress_year>2026</congress_year><vote_number>${n}</vote_number><vote_date>December 20, 2026,  03:01 AM</vote_date>
  <vote_question_text>On the Motion (Motion to Concur in the House Amendment to S. 1353)</vote_question_text><vote_result_text>Motion Agreed to (73-25)</vote_result_text><question>On the Motion</question><vote_title>Motion to Concur</vote_title><majority_requirement>3/5</majority_requirement><vote_result>Motion Agreed to</vote_result>
  <document><document_type>S.</document_type><document_number>1353</document_number><document_name>S. 1353</document_name></document><count><yeas>73</yeas><nays>25</nays><present/><absent>2</absent></count>
  <members>${votes.map(([lis, last, first, st, v]) => `<member><member_full>${last} (R-${st})</member_full><last_name>${last}</last_name><first_name>${first}</first_name><party>R</party><state>${st}</state><vote_cast>${v}</vote_cast><lis_member_id>${lis}</lis_member_id></member>`).join("")}</members></roll_call_vote>`;
const ld = (reg, first, last, items, type = "YY", { house = "", amended = false, signed = "12/11/2026 4:05:50 PM" } = {}) => `<?xml version="1.0"?><CONTRIBUTIONDISCLOSURE><filerType>${first ? "L" : "O"}</filerType><organizationName>${reg}</organizationName><lobbyistFirstName>${first}</lobbyistFirstName><lobbyistLastName>${last}</lobbyistLastName><houseRegID>${house}</houseRegID><reportYear>2026</reportYear><reportType>${type}</reportType><amendment>${amended ? "True" : "False"}</amendment><signedDate>${signed}</signedDate>
  <contributions>${items.map(([payee, honoree, amount, date]) => `<contribution><type>FECA</type><contributorName>Self</contributorName><payeeName>${payee}</payeeName><recipientName>${honoree}</recipientName><amount>${amount}</amount><date>${date}</date></contribution>`).join("")}</contributions></CONTRIBUTIONDISCLOSURE>`;

test("a House roll call, the House index, a Senate vote and the Senate's list are read as published", () => {
  const h = parseHouseVote(house(383, [["R000001", "Rivers", "TN", "Yea"], ["O000002", "Orr", "TX", "Nay"]]));
  assert.deepEqual([h.congress, h.year, h.number, h.date, h.question, h.result, h.bill, h.title, h.yeas, h.nays, h.present, h.absent], ["119", "2026", 383, "2026-12-21", "On Passage", "Passed", "H R 65383", "Made Up Roads & Bridges Act", 230, 190, 1, 12]);
  assert.deepEqual(h.votes, [{ id: "R000001", name: "Rivers", party: "R", state: "TN", vote: "Yea" }, { id: "O000002", name: "Orr", party: "R", state: "TX", vote: "Nay" }]);
  assert.equal(parseHouseVote('<xml>Error sanitizing file "roll384.xml". Please try again.</xml>'), null, "the Clerk answers a missing roll with a page, not an error");
  assert.equal(parseHouseIndex('<TR><TD><A HREF="http://clerk.house.gov/cgi-bin/vote.asp?year=2026&rollnumber=383">383</A></TD></TR><TR><TD><A HREF="x?year=2026&rollnumber=382">382</A>'), 383);
  const s = parseSenateVote(senate(339, [["S396", "Rivers", "Dana", "TN", "Yea"], ["S001", "Fox", "Pat", "CT", "Nay"]]));
  assert.deepEqual([s.year, s.number, s.date, s.question, s.result, s.bill, s.yeas, s.nays, s.absent], ["2026", 339, "2026-12-20", "On the Motion (Motion to Concur in the House Amendment to S. 1353)", "Motion Agreed to", "S. 1353", 73, 25, 2]);
  assert.deepEqual(s.votes[0], { id: "S396", name: "Rivers, Dana", party: "R", state: "TN", vote: "Yea" });
  const m = parseSenateMenu("<vote_summary><congress>119</congress><session>2</session><congress_year>2026</congress_year><votes><vote><vote_number>00340</vote_number><vote_date>20-Dec</vote_date><issue>S. 4784</issue><question>On Cloture\n   </question><result>Rejected</result><vote_tally><yeas>56</yeas><nays>42</nays></vote_tally><title>A title</title></vote><vote><vote_number>00339</vote_number><vote_tally><yeas>1</yeas><nays>2</nays></vote_tally></vote></votes></vote_summary>");
  assert.deepEqual([m.year, m.votes.map((v) => v.number), m.votes[0].question, m.votes[0].yeas], ["2026", [340, 339], "On Cloture", 56]);
  assert.deepEqual([dayOf("21-Dec-2026"), dayOf("December 20, 2026,  03:01 AM"), dayOf("9/7/2026"), dayOf("x"), congressOf(2026), congressOf(2025)], ["2026-12-21", "2026-12-20", "2026-09-07", "", { congress: 119, session: 2 }, { congress: 119, session: 1 }]);
});

test("the House's list of disclosure reports and an LD-203 report are read as published", () => {
  const rows = parseFdIndex("Prefix\tLast\tFirst\tSuffix\tFilingType\tStateDst\tYear\tFilingDate\tDocID\r\nHon.\tRivers\tDana\t\tP\tTN09\t2026\t1/14/2026\t20033754\r\n\tFox\tPat \"Patty\"\tJr.\tC\tTN02\t2026\t5/15/2026\t10081262\r\n\tOrr\tLee\t\tO\tTX01\t2026\t5/1/2026\t10000001\r\n");
  assert.deepEqual(rows.map((r) => [r.prefix, r.last, r.first, r.type, r.seat, r.filed, r.doc]), [["Hon.", "Rivers", "Dana", "P", "TN09", "2026-01-14", "20033754"], ["", "Fox", 'Pat "Patty"', "C", "TN02", "2026-05-15", "10081262"], ["", "Orr", "Lee", "O", "TX01", "2026-05-01", "10000001"]]);
  assert.deepEqual([fdUrl(rows[0]), fdUrl(rows[1]), fdKind("P"), fdKind("Z")], ["https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/2026/20033754.pdf", "https://disclosures-clerk.house.gov/public_disc/financial-pdfs/2026/10081262.pdf", "Stock or other trade (periodic transaction report)", "Report (type Z)"]);
  assert.throws(() => parseFdIndex("a\tb\n1\t2\n"), /not laid out/);
  const r = parseLd203(ld("MADE UP ADVOCACY", "Lee", "Orr", [["Rivers for Congress", "Rep. Dana Rivers", "1500.00", "9/7/2026"], ["", "", "5", "1/1/2026"]]));
  assert.deepEqual([r.filer, r.registrant, r.lobbyist, r.year, r.period, r.signed, r.items], ["lobbyist", "MADE UP ADVOCACY", "Lee Orr", "2026", "year-end", "2026-12-11", [{ kind: "FECA", contributor: "Self", payee: "Rivers for Congress", honoree: "Rep. Dana Rivers", amount: 1500, date: "2026-09-07" }]]);
  assert.equal(parseLd203("<html>not a report</html>"), null);
});

test("a reported gift counts for Tennessee by the committee paid, or by a first and last name together", () => {
  const match = tennesseeMatcher([{ id: "R000001", name: "Dana Rivers", last: "Rivers", firsts: ["Dana", "Dee"] }, { id: "G000002", name: "Orla Green", last: "Green", firsts: ["Orla"] }], new Map([["RIVERSFORCONGRESS", { id: "C00000001", name: "RIVERS FOR CONGRESS" }]]));
  assert.deepEqual(match({ payee: "Rivers for Congress", honoree: "someone" }), { id: "C00000001", name: "RIVERS FOR CONGRESS", how: "the committee paid" });
  assert.deepEqual(match({ payee: "A Leadership PAC", honoree: "Sen. Dee Rivers" }), { id: "R000001", name: "Dana Rivers", how: "the person named" });
  assert.deepEqual(match({ payee: "", honoree: "Rivers, Dana" })?.id, "R000001");
  assert.deepEqual(match({ payee: "", honoree: "Rep. Dana Q. Rivers (R-TN-07)" })?.id, "R000001");
  assert.equal(match({ payee: "", honoree: "Rep. Dana Rivers (R-MO-08)" }), null, "the filer says it is someone from another state");
  assert.equal(match({ payee: "", honoree: "Dana Marsh, Lee Rivers" }), null, "the two names belong to different people");
  assert.equal(match({ payee: "Orla Stone for Green Energy", honoree: "" }), null);
  assert.deepEqual(match({ payee: "Dana Rivers Victory Fund", honoree: "" }), { id: "R000001", name: "Dana Rivers", how: "a name in the committee paid" });
  assert.equal(match({ payee: "Green Mountain PAC", honoree: "Rep. Ike Green" }), null, "a shared last name alone is not enough");
  assert.equal(match({ payee: "", honoree: "Senator Rivers" }), null);
});

// ---- stand-ins for the House, the Senate and the list of members ----
const zipOf = (files) => { // a small archive, stored without compression except the first entry
  const parts = [], central = []; let at = 0;
  files.forEach(([name, text], i) => {
    const raw = Buffer.from(text), data = i === 0 ? zlib.deflateRawSync(raw) : raw, method = i === 0 ? 8 : 0, nm = Buffer.from(name), local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(method, 8); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(nm.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(method, 10); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(nm.length, 28); c.writeUInt32LE(at, 42);
    parts.push(local, nm, data); central.push(c, nm); at += 30 + nm.length + data.length;
  });
  const cd = Buffer.concat(central), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, cd, end]);
};
const people = [{ id: { bioguide: "R000001", fec: ["H0TN07001"] }, name: { first: "Dana", last: "Rivers", official_full: "Dana Rivers" }, terms: [{ type: "rep", state: "TN", district: 7, party: "Republican" }] },
  { id: { bioguide: "F000002", lis: "S396", fec: ["S0TN00002"] }, name: { first: "Pat", last: "Fox", nickname: "Patty", official_full: "Pat Fox" }, terms: [{ type: "sen", state: "TN", party: "Republican" }] }, { id: { bioguide: "X000003" }, name: { first: "Lee", last: "Orr" }, terms: [{ type: "rep", state: "TX", district: 1 }] }];
const asked = [], lda = { pages: {}, asked: [], answer: null }; // what the stand-in for LDA.gov holds: "year|by|name" → reports
let clock = Date.parse("2026-12-21T12:00:00Z");
const site = async (url) => {
  const u = new URL(url); asked.push(u.pathname);
  const ok = (body) => ({ ok: true, status: 200, text: async () => String(body), json: async () => JSON.parse(String(body)), arrayBuffer: async () => (Buffer.isBuffer(body) ? body : Buffer.from(body)) }), gone = { ok: false, status: 404, text: async () => "", arrayBuffer: async () => Buffer.alloc(0) };
  if (u.host === "lda.gov") {
    const by = u.searchParams.has("contribution_honoree") ? "honoree" : "payee", key = `${u.searchParams.get("filing_year")}|${by}|${u.searchParams.get(`contribution_${by}`)}`, page = Number(u.searchParams.get("page") || 1), all = lda.pages[key] || [];
    lda.asked.push(`${key}${page > 1 ? `|page ${page}` : ""}`);
    if (lda.answer) return lda.answer;
    return ok(JSON.stringify({ count: all.length, next: all.length > page ? `https://lda.gov/api/v1/contributions/?${new URLSearchParams({ filing_year: u.searchParams.get("filing_year"), [`contribution_${by}`]: u.searchParams.get(`contribution_${by}`), page: String(page + 1), page_size: "25" })}` : null, results: all.slice(page - 1, page) })); // one report to a page
  }
  if (url === MEMBERS_URL) return ok(JSON.stringify(people));
  if (u.pathname === "/evslegacy/2026/index.asp") return ok('<A HREF="vote.asp?year=2026&rollnumber=3">3</A>');
  if (u.pathname === "/evslegacy/2025/index.asp") return ok("");
  const roll = u.pathname.match(/\/evs\/2026\/roll(\d+)\.xml/);
  if (roll) return ok(Number(roll[1]) === 2 ? '<xml>Error sanitizing file "roll002.xml".</xml>' : house(Number(roll[1]), [["R000001", "Rivers", "TN", Number(roll[1]) === 3 ? "Yea" : "Nay"], ["X000003", "Orr", "TX", "Yea"]]));
  if (u.pathname.endsWith("/vote_menu_119_2.xml")) return ok("<vote_summary><congress>119</congress><session>2</session><congress_year>2026</congress_year><votes><vote><vote_number>00002</vote_number></vote><vote><vote_number>00001</vote_number></vote></votes></vote_summary>");
  if (u.pathname.endsWith("/vote_menu_119_1.xml")) return { ok: false, status: 302, text: async () => "" };
  const sv = u.pathname.match(/vote_119_2_(\d+)\.xml/);
  if (sv) return ok(senate(Number(sv[1]), [["S396", "Fox", "Pat", "TN", Number(sv[1]) === 2 ? "Nay" : "Yea"], ["S001", "Orr", "Lee", "TX", "Yea"]]));
  if (u.pathname === "/public_disc/financial-pdfs/2026FD.zip") return ok(zipOf([["2026FD.txt", "Prefix\tLast\tFirst\tSuffix\tFilingType\tStateDst\tYear\tFilingDate\tDocID\r\nHon.\tRivers\tDana\t\tP\tTN07\t2026\t1/14/2026\t20033754\r\n\tStone\tCarla\t\tC\tTN02\t2026\t5/15/2026\t10081262\r\n\tOrr\tLee\t\tO\tTX01\t2026\t5/1/2026\t10000001\r\n"], ["2026FD.xml", "<x/>"]]));
  if (u.pathname === "/data/LC/2026_YearEnd_XML.zip") return ok(zipOf([["701.xml", ld("MADE UP ADVOCACY", "Lee", "Orr", [["Rivers for Congress", "Rep. Dana Rivers", "1500.00", "9/7/2026"], ["Elsewhere PAC", "Rep. Ike Green", "999", "9/8/2026"]], "YY", { house: "40001" })], ["702.xml", ld("MADE UP FIRM PAC", "", "", [["Patty Fox Victory Fund", "", "5000", "10/1/2026"]], "YY", { house: "40002" })], ["note.txt", "x"]]));
  return gone;
};
const db = rawDb(), routes = {}, app = new Proxy({}, { get: (_t, m) => (p, ...h) => { routes[`${m} ${p}`] = h[h.length - 1]; } });
const call = async (r, { query = {}, body = {} } = {}) => { let code = 200, out; const res = { status: (c) => { code = c; return res; }, json: (x) => { out = x; return res; } }; await routes[r]({ query, body, params: {} }, res); return { code, ...out }; };
db.prepare("INSERT INTO fec_committee (cmte_id, name, state, first_seen, fetched_at) VALUES ('C00000001', 'RIVERS FOR CONGRESS', 'TN', 1, 1)").run();
const congress = registerCongress(app, { db, settingGet, settingSet, fetcher: site, gapMs: 0, ldaGapMs: 0, background: false, now: () => clock });

test("one run keeps Tennessee's votes, its disclosure reports and the lobbyists' gifts that reached it", async () => {
  const r = await congress.runAll({ votes: 40, files: 8 });
  assert.deepEqual(r.errors, []);
  const t = await call("get /api/congress/tn");
  assert.deepEqual(t.members.map((m) => [m.name, m.chamber, m.key, m.fec]), [["Pat Fox", "S", "S396", ["S0TN00002"]], ["Dana Rivers", "H", "R000001", ["H0TN07001"]]]);
  const v = await call("get /api/congress/votes", { query: { cycle: "2026" } });
  assert.deepEqual(v.rows.map((x) => [x.chamber, x.number, x.date, x.bill, x.cast.map((c) => `${c.name}:${c.vote}`)]), [["H", 3, "2026-12-21", "H R 653", ["Rivers:Yea"]], ["H", 1, "2026-12-21", "H R 651", ["Rivers:Nay"]], ["S", 2, "2026-12-20", "S. 1353", ["Fox, Pat:Nay"]], ["S", 1, "2026-12-20", "S. 1353", ["Fox, Pat:Yea"]]], "roll 2 does not exist and is passed over; only Tennessee's votes are kept");
  assert.equal((await call("get /api/congress/votes", { query: { member: "S396", q: "concur" } })).total, 2);
  assert.equal((await call("get /api/congress/votes", { query: { cycle: "2024" } })).total, 0);
  const d = await call("get /api/congress/disclosures", { query: {} });
  assert.deepEqual(d.rows.map((x) => [x.name, x.seat, x.kind, x.member, x.filed, x.url]), [["Carla Stone", "TN02", "C", false, "2026-05-15", "https://disclosures-clerk.house.gov/public_disc/financial-pdfs/2026/10081262.pdf"], ["Hon. Dana Rivers", "TN07", "P", true, "2026-01-14", "https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/2026/20033754.pdf"]]);
  assert.equal(d.senate.gathered, false);
  const l = await call("get /api/congress/ld203", { query: {} });
  assert.deepEqual(l.rows.map((x) => [x.registrant, x.lobbyist, x.payee, x.amount, x.date, x.to, x.how]), [["MADE UP FIRM PAC", "", "Patty Fox Victory Fund", 5000, "2026-10-01", "F000002", "a name in the committee paid"], ["MADE UP ADVOCACY", "Lee Orr", "Rivers for Congress", 1500, "2026-09-07", "C00000001", "the committee paid"]]);
  assert.deepEqual([l.total, l.amount, l.givers, l.byRecipient.map((x) => [x.id, x.total])], [2, 6500, 2, [["F000002", 5000], ["C00000001", 1500]]]);
  assert.equal((await call("get /api/congress/ld203", { query: { to: "C00000001" } })).total, 1);
  // a second run asks for nothing it already has
  asked.length = 0;
  await congress.runAll({ votes: 40, files: 8 });
  assert.ok(!asked.some((p) => /roll00[13]\.xml|vote_119_2_0000[12]\.xml|YearEnd_XML/.test(p)), "votes and files on hand are not fetched again");
});

// ---- LDA.gov: the same reports from the Senate's side ----
const report = (uuid, { type = "YY", posted = "2026-12-11T16:05:50-05:00", reg = "MADE UP ADVOCACY", house = 40001, first = "Lee", last = "Orr", items = [] }) => ({ url: `https://lda.gov/api/v1/contributions/${uuid}/`, filing_uuid: uuid, filing_type: type, filing_year: 2026, filing_period: /^M/.test(type) ? "mid_year" : "year_end",
  filing_document_url: `https://lda.gov/filings/public/contribution/${uuid}/print/`, filer_type: first ? "lobbyist" : "organization", dt_posted: posted, registrant: { id: 7, house_registrant_id: house, name: reg }, lobbyist: first ? { id: 9, first_name: first, middle_name: null, last_name: last, suffix: null } : null, no_contributions: !items.length, pacs: [],
  contribution_items: items.map(([payee, honoree, amount, date]) => ({ contribution_type: "feca", contribution_type_display: "FECA", contributor_name: "SELF", payee_name: payee, honoree_name: honoree, amount, date })) });

test("a report from LDA.gov is read like the House's, and the version that stands is chosen plainly", () => {
  const r = parseLdaReport(report("aaaa-1", { items: [["Rivers for Congress", "Rep. Dana Rivers", "1500.00", "2026-09-07"], ["", "", "5.00", "2026-01-01"]] }));
  assert.deepEqual([r.uuid, r.filer, r.registrant, r.house, r.lobbyist, r.year, r.period, r.amended, r.signed, r.link], ["aaaa-1", "lobbyist", "MADE UP ADVOCACY", "40001", "Lee Orr", "2026", "year-end", false, "2026-12-11", "https://lda.gov/filings/public/contribution/aaaa-1/print/"]);
  assert.deepEqual(r.items, [{ kind: "FECA", contributor: "SELF", payee: "Rivers for Congress", honoree: "Rep. Dana Rivers", amount: 1500, date: "2026-09-07" }]);
  assert.deepEqual([parseLdaReport(report("b", { type: "MA" })).amended, parseLdaReport(report("b", { type: "MA" })).period, parseLdaReport(report("b", { type: "MM" })).amended, parseLdaReport({ filing_uuid: "c", filing_document_url: "https://elsewhere.example/x" }).link], [true, "mid-year", false, ""]);
  // the House's file and LDA.gov name the same report the same way; an amendment shares the key; another half-year does not
  const mine = parseLd203(ld("Made Up Advocacy", "Lee", "Orr", [], "YY", { house: "40001" }));
  assert.equal(filingKey(mine), filingKey(r));
  assert.equal(filingKey(mine), "H40001|ORR L|2026|year-end");
  assert.notEqual(filingKey(parseLdaReport(report("d", { type: "MM" }))), filingKey(r));
  assert.equal(filingKey(parseLdaReport(report("e", { first: "", last: "", reg: "MADE UP FIRM PAC", house: 40002 }))), "H40002|FIRM|2026|year-end");
  assert.deepEqual([standing([{ src: "house", doc: "701", posted: "2026-12-11", amended: 0 }, { src: "lda", doc: "u1", posted: "2026-12-11", amended: 0 }]).doc, standing([{ src: "lda", doc: "u1", posted: "2026-12-11", amended: 0 }, { src: "house", doc: "709", posted: "2026-12-15", amended: 1 }]).doc,
    standing([{ src: "house", doc: "701", posted: "2026-12-11", amended: 0 }, { src: "house", doc: "708", posted: "2026-12-11", amended: 1 }]).doc, standing([])], ["u1", "709", "708", null], "LDA.gov's copy of the same report; else the newest; an amendment before what it amends");
});

test("a gift reported in both places, or in a report later amended, is counted once", async () => {
  // the first run asked LDA.gov by each member's name for four years, and it had nothing then
  assert.deepEqual([...new Set(lda.asked)].filter((k) => k.startsWith("2026")).sort(), ["2026|honoree|Fox", "2026|honoree|Rivers", "2026|payee|Fox", "2026|payee|Rivers"]);
  assert.equal(new Set(lda.asked).size, 16);
  lda.asked.length = 0;
  lda.pages["2026|honoree|Rivers"] = [
    report("uuid-1", { items: [["Rivers for Congress", "Rep. Dana Rivers", "1500.00", "2026-09-07"], ["Elsewhere PAC", "Rep. Ike Green", "999.00", "2026-09-08"]] }), // the House's 701 again
    report("uuid-3", { type: "MM", posted: "2026-07-20T10:00:00-04:00", reg: "ANOTHER MADE UP SHOP", house: 40003, first: "Kim", last: "Ash", items: [["Some Dinner Committee", "Rep. Dana Rivers", "250.00", "2026-03-02"]] })]; // only on LDA.gov
  lda.pages["2026|payee|Fox"] = [report("uuid-2", { type: "YA", posted: "2026-12-15T09:00:00-05:00", reg: "MADE UP FIRM PAC", house: 40002, first: "", last: "", items: [["Patty Fox Victory Fund", "", "4000.00", "2026-10-01"]] })]; // the firm corrected its $5,000 to $4,000
  clock += 8 * 86_400_000; // a week on: this year's searches are due again
  const r = await congress.runAll({ votes: 0, files: 8 });
  assert.deepEqual(r.errors, []);
  assert.deepEqual(lda.asked.sort(), ["2026|honoree|Fox", "2026|honoree|Rivers", "2026|honoree|Rivers|page 2", "2026|payee|Fox", "2026|payee|Rivers"], "earlier years are not asked for twice; a second page is followed");
  const l = await call("get /api/congress/ld203", { query: {} });
  assert.deepEqual(l.rows.map((x) => [x.registrant, x.payee, x.amount, x.source, x.link, x.amended]), [["MADE UP FIRM PAC", "Patty Fox Victory Fund", 4000, "LDA.gov", "https://lda.gov/filings/public/contribution/uuid-2/print/", true],
    ["MADE UP ADVOCACY", "Rivers for Congress", 1500, "LDA.gov", "https://lda.gov/filings/public/contribution/uuid-1/print/", false], ["ANOTHER MADE UP SHOP", "Some Dinner Committee", 250, "LDA.gov", "https://lda.gov/filings/public/contribution/uuid-3/print/", false]]);
  assert.deepEqual([l.total, l.amount], [3, 5750], "not 6,500 + 5,750: each gift once, the corrected figure in place of the first");
  assert.deepEqual(db.prepare("SELECT src, doc, amount, counted FROM us_ld203 ORDER BY src, doc").all().map((x) => [x.src, x.doc, x.amount, x.counted]), [["house", "701", 1500, 0], ["house", "702", 5000, 0], ["lda", "uuid-1", 1500, 1], ["lda", "uuid-2", 4000, 1], ["lda", "uuid-3", 250, 1]], "the other copies are kept, marked as not counted");
  // the citation LDA.gov asks for is given wherever the gifts are, with the day they were retrieved
  assert.ok(l.cite.startsWith("Data from LDA.gov were retrieved through its API on December 29, 2026. Senate Office of Public Records cannot vouch for the data or analyses derived from these data after the data have been retrieved from LDA.gov."));
  assert.equal(l.citeLda, LDA_CITE);
  assert.deepEqual([l.status.lda.gifts, l.status.lda.counted, l.status.lda.retrieved, l.status.lda.key, l.status.ld203.notCounted], [3, 3, "2026-12-29", false, 2]);
  // the House's file read again changes nothing: its copies stay uncounted
  clock += 8 * 86_400_000; lda.pages = {};
  await congress.runAll({ votes: 0, files: 8 });
  assert.deepEqual([(await call("get /api/congress/ld203", { query: {} })).amount, db.prepare("SELECT COUNT(*) n FROM us_ld203 WHERE counted = 0").get().n], [5750, 2]);
});

test("LDA.gov's limit is kept to, and a demand for a key stops the asking", async () => {
  clock += 8 * 86_400_000; lda.asked.length = 0;
  lda.answer = { ok: false, status: 429, json: async () => ({ detail: "Request was throttled. Expected available in 120 seconds." }) };
  const slowed = await congress.syncLda({ requests: 30 });
  assert.deepEqual([slowed.asked, slowed.waiting, lda.asked.length], [1, 120, 1], "told to wait, it stops at once");
  assert.deepEqual([(await congress.syncLda({ requests: 30 })).waiting, lda.asked.length], [120, 1], "and asks nothing more until the wait is over");
  clock += 121_000;
  lda.answer = { ok: false, status: 403, json: async () => ({ detail: "Authentication credentials were not provided." }) };
  await assert.rejects(congress.syncLda({ requests: 30 }), /asks for a key or an account/);
  lda.answer = null;
  assert.equal((await call("get /api/congress/ld203", { query: {} })).amount, 5750, "what was on file is untouched");
});
