import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { registerResults, ctmRaces, ctmPlaces, fecSummary, stateTotals, precinctGrid, emsSummary, cumulative, tables, standing, person, sameName, nameMatch, pair, cautions, generalDay, stateFile, STATE_FILES, CTM, FEC_BULK, SOS_PAGE } from "../server/results.js";

// Invented people, invented counts, invented pages in the layouts the real sources use. No real site is asked.
const COUNTIES = { "001": "Pickett", "003": "Van Buren", "005": "Madeup" };
const HEAD = "race_id,state,office,title,status,outcome,reason,candidate,party,votes,share_pct,total_votes,seats,called_utc,count_updated_utc,source,source_url,source_read_utc,page_url";
const line = (id, st, office, status, outcome, reason, cand, party, votes, share, total, seats = 1, source = "Madeup Secretary of State, certified canvass") => [id, st, office, `${id} title`, status, outcome, reason, cand, party, votes, share, total, seats, "", "2026-11-20T10:00:00Z", `"${source}"`, "https://counts.example/x", "2026-12-20T10:00:00Z", `https://www.callthemap.com/results/${id}`].join(",");
const RACES = [HEAD,
  line("KY-02", "KY", "House", "final", "won", "", "Dana Rivers", "R", 60000, 60, 100000), line("KY-02", "KY", "House", "final", "", "", "Pat Fox", "D", 38000, 38, 100000), line("KY-02", "KY", "House", "final", "", "", "Lee Orr", "I", 1500, 1.5, 100000), line("KY-02", "KY", "House", "final", "", "", "Write-in", "O", 500, 0.5, 100000),
  line("SEN-KY", "KY", "Senate", "called", "won", "", "Carla Stone", "D", 510000, 51, 1000000, 1, "civicAPI"), line("SEN-KY", "KY", "Senate", "called", "", "", "Kim Ash", "R", 490000, 49, 1000000, 1, "civicAPI"),
  line("AK-AL", "AK", "House", "final", "won", "", "Pat Fox", "R", 47000, 47, 100000), line("AK-AL", "AK", "House", "final", "", "", "Lee Orr", "O", 42000, 42, 100000), line("AK-AL", "AK", "House", "final", "", "", "Kim Ash", "D", 11000, 11, 100000),
  line("FL-10", "FL", "House", "called", "won", "", "Kim Ash", "D", 0, "", 0),
  line("GA-03", "GA", "House", "counting", "not_final", "runoff on December 1", "Dana Rivers", "R", 49000, 49, 100000), line("GA-03", "GA", "House", "counting", "not_final", "runoff on December 1", "Pat Fox", "D", 48000, 48, 100000),
  line("TN-01", "TN", "House", "called", "won", "", "Dana Rivers", "R", 880, 55, 1600, 1, "civicAPI"), line("TN-01", "TN", "House", "called", "", "", "Pat Fox", "D", 720, 45, 1600, 1, "civicAPI"),
  line("GOV-TN", "TN", "Governor", "called", "won", "", "Carla Stone", "R", 5000, 50, 10000, 1, "civicAPI"), line("GOV-TN", "TN", "Governor", "called", "", "", "Lee Orr", "D", 4000, 40, 10000, 1, "civicAPI"), line("GOV-TN", "TN", "Governor", "called", "", "", "Kim Ash", "I", 1000, 10, 10000, 1, "civicAPI"),
].join("\n");
const PLACES = ["race_id,state,office,place_kind,fips,place,candidate_a,party_a,votes_a,candidate_b,party_b,votes_b,votes_other,total_votes,finished,count_updated_utc,count_note",
  "GOV-TN,TN,Governor,county,47003,Van Buren County,Lee Orr,D,300,Carla Stone,R,500,200,1000,no,,", "GOV-TN,TN,Governor,county,47001,Pickett County,Lee Orr,D,100,Carla Stone,R,150,50,300,yes,,", "GOV-KY,KY,Governor,county,21001,Adair County,A,D,1,B,R,2,0,3,yes,,"].join("\n");
const fec = (id, name, party, receipts, st, dist, through = "11/23/2026", ici = "C") => { const c = Array(30).fill(""); c[0] = id; c[1] = name; c[2] = ici; c[4] = party; c[5] = String(receipts); c[7] = "10"; c[10] = "5"; c[16] = "0"; c[18] = st; c[19] = dist; c[27] = through; return c.join("|"); };
const SUMMARY = [fec("H6KY02001", "RIVERS, DANA Q", "REP", 300000, "KY", "02", "11/23/2026", "I"), fec("H6KY02002", "FOX, PATRICK", "DEM", 100000, "KY", "02"), fec("H6KY02003", "STONE, CARLA", "DEM", 100000, "KY", "02", "09/30/2026"),
  fec("H6KY02004", "STONE, CARLA", "DEM", 100000, "KY", "02", "09/30/2026"), fec("H6KY05001", "ORR, LEE", "IND", 2500, "KY", "05"), fec("S6KY00001", "STONE, CARLA", "DEM", 9000000, "KY", "00"), fec("S6KY00002", "ASH, K", "REP", 1000000, "KY", "00"),
  fec("H6TN01001", "RIVERS, DANA", "REP", 750000, "TN", "01"), fec("H6TN01002", "FOX, PAT", "REP", 250000, "TN", "01"), fec("H6FL10001", "ASH, KIM", "DEM", 40000, "FL", "10")].join("\n");
function zip(name, text) {
  const data = Buffer.from(text, "latin1"), n = Buffer.from(name), lh = Buffer.alloc(30), cd = Buffer.alloc(46), end = Buffer.alloc(22);
  lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(n.length, 26);
  cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt32LE(data.length, 20); cd.writeUInt32LE(data.length, 24); cd.writeUInt16LE(n.length, 28);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(46 + n.length, 12); end.writeUInt32LE(30 + n.length + data.length, 16);
  return Buffer.concat([lh, n, data, cd, n, end]);
}
// the state's page for a county, as the reporting system prints it
const head = (county, section) => `\n                 State of Tennessee - ${county} County\n                       August 6, 2026\n                       ${section}\n`;
const AUG_DOC = `${head("Pickett", "Republican Primary")}                        Governor\n  1   Carla Stone                                  700\n                                  Total Votes      700\n\nAugust 18, 2026
${head("Pickett", "County General")}                        County Mayor\n  1   Dana Rivers - Republican                     900\n  2   Pat Fox - Independent                        600\n  3   Write-In - Lee Orr                             5\n                                  Total Votes    1,505\n\n
                  County Commissioner District 1\n  1   Kim Ash - Republican                         300\n  2   Carla Stone - Democratic                     200\n  3   Lee Orr - Independent                        100\n                                  Total Votes      600\n\nAugust 18, 2026
${head("Pickett", "Municipal - City of Madeupville")}                        Mayor\n  1   Lee Orr                                      210\n  2   Kim Ash                                      190\n                                  Total Votes      400\n
${head("Pickett", "Republican Primary - City of Madeupville")}                        School Board\n  1   Pat Fox                                      120\n  2   Dana Rivers                                  110\n                                  Total Votes      230\n\nAugust 18, 2026\n`;
const EMS_DOC = `11/12/2026 - 2:36:07 PM\nElection Date: 11/3/2026\n          Election Summary Report\nPickett County, Tennessee\n2026 General Election\n
                                                             VOTE FOR 1\n                    VOTES= 1,000                             Governor\n     300     20     280      600     60.00%   (R) Carla Stone\n     150     10     140      300     30.00%   (D) Lee Orr\n      50      0      50      100     10.00%   (I) Kim Ash\n
                                                             VOTE FOR 1\n                    VOTES= 900                               United States Senate\n     450     10     440      900    100.00%   (R) Dana Rivers\n
                                                             VOTE FOR 2\n                    VOTES= 1,000                             County Commissioner District 2\n     200     10     190      400     40.00%   (R) Dana Rivers\n     150     10     140      300     30.00%   (D) Pat Fox\n     120     10     120      250     25.00%   (I) Lee Orr\n      20      0      20       40      4.00%   Write-In\n       5      0       5       10      1.00%   Write-In\n
                                                             VOTE FOR 2\n                    VOTES= 500                               Alderman Town of Madeupville\n     100     10      90      200     40.00%   (I) Kim Ash\n     100     10      90      200     40.00%   (I) Carla Stone\n      50      0      50      100     20.00%   (I) Pat Fox\n\n                    End Of Report\n`;

function make({ pages = {}, docs = [], rolls = null } = {}) {
  const db = new DatabaseSync(":memory:"), set = new Map(), routes = {}, asked = [];
  db.exec(`CREATE TABLE tn_result (election TEXT, etype TEXT, office TEXT, county TEXT, candidate TEXT, party TEXT, votes INTEGER);
    CREATE TABLE tn_entity (tn_id TEXT, year TEXT, kind TEXT, name TEXT, party TEXT, office TEXT, district TEXT);
    CREATE TABLE local_filer (filer_id TEXT PRIMARY KEY, county TEXT, display TEXT, office TEXT);
    INSERT INTO tn_result VALUES ('20261103', 'State General', 'United States House of Representatives District 1', 'Pickett', 'Dana Rivers', 'Republican', 500), ('20261103', 'State General', 'United States House of Representatives District 1', 'Pickett', 'Pat Fox', 'Democratic', 300),
      ('20261103', 'State General', 'United States House of Representatives District 1', 'Van Buren', 'Dana Rivers', 'Republican', 400), ('20261103', 'State General', 'United States House of Representatives District 1', 'Van Buren', 'Pat Fox', 'Democratic', 500),
      ('20261103', 'State General', 'United States House of Representatives District 1', 'Van Buren', 'Write-In - Lee Orr', '', 1),
      ('20261103', 'State General', 'United States Senate', 'Pickett', 'Dana Rivers', 'Republican', 900), ('20261103', 'State General', 'United States Senate', 'Van Buren', 'Dana Rivers', 'Republican', 1000),
      ('20261103', 'State General', 'Tennessee House of Representatives District 4', 'Pickett', 'Kim Ash', 'Republican', 450), ('20261103', 'State General', 'Tennessee House of Representatives District 4', 'Pickett', 'Carla Stone', 'Democratic', 350),
      ('20261103', 'State General', 'Constitutional Amendment # 1', 'Pickett', 'Yes', '', 600), ('20261103', 'State General', 'Constitutional Amendment # 1', 'Pickett', 'No', '', 200),
      ('20260806', 'Republican Primary', 'Governor', 'Pickett', 'Carla Stone', 'Republican', 700), ('20260806', 'Republican Primary', 'Governor', 'Van Buren', 'Carla Stone', 'Republican', 100), ('20260806', 'Republican Primary', 'Governor', 'Van Buren', 'Pat Fox', 'Republican', 900),
      ('20260806', 'Judicial Retention', 'Supreme Court, At Large', 'Pickett', 'Retain - Dana Rivers', '', 500), ('20260806', 'Judicial Retention', 'Supreme Court, At Large', 'Pickett', 'Replace - Dana Rivers', '', 100),
      ('20260806', 'Judicial Retention', 'Supreme Court, At Large', 'Pickett', 'Retain - Pat Fox', '', 450), ('20260806', 'Judicial Retention', 'Supreme Court, At Large', 'Pickett', 'Replace - Pat Fox', '', 150),
      ('20260806', 'Democratic Primary', 'State Executive Committeeman District 3', 'Pickett', 'Lee Orr', 'Democratic', 80);
    INSERT INTO tn_entity VALUES ('11', '2026', 'candidate', 'ASH, KIM', 'Republican', 'House of Representatives', '04'), ('12', '2026', 'candidate', 'STONE, CARLA', 'Democratic', 'House of Representatives', '09'), ('13', '2026', 'candidate', 'STONE, CARLA', 'Republican', 'Governor', NULL), ('14', '2026', 'candidate', 'ORR, LEE', 'Democratic', 'Governor', NULL);
    INSERT INTO local_filer VALUES ('F1', 'Pickett', 'RIVERS, DANA', 'County Mayor'), ('F2', 'Pickett', 'FOX, PAT', 'Sheriff'), ('F3', 'Madeup', 'ASH, KIM', 'County Commissioner'), ('F4', 'Pickett', 'ASH, KIM', 'County Commissioner'), ('F5', 'Pickett', 'ORR, LEE', NULL);`);
  const all = { [`${CTM}/2026/races.csv`]: RACES, [`${CTM}/2026/counties.csv`]: PLACES, [`${FEC_BULK}/2026/webl26.zip`]: zip("webl26.txt", SUMMARY), ...pages };
  const app = { get: (p, f) => { routes[`get ${p}`] = f; }, post: (p, ...f) => { routes[`post ${p}`] = f[f.length - 1]; }, delete: (p, f) => { routes[`delete ${p}`] = f; } };
  const fetcher = async (url, o = {}) => { asked.push(`${o.method || "GET"} ${url}`); const b = all[url]; if (b == null) return { ok: false, status: 404, headers: new Map() }; const buf = Buffer.isBuffer(b) ? b : Buffer.from(b); return { ok: true, status: 200, headers: new Map([["content-length", String(buf.length)], ["etag", String(buf.reduce((a, v) => (a * 31 + v) % 1000003, 7))]]), text: async () => buf.toString("utf8"), arrayBuffer: async () => buf }; };
  let t = Date.parse("2026-12-23T12:00:00Z");
  const rollup = rolls === null ? null : { many: (src, ids) => new Map(ids.map((id) => [String(id), rolls[`${src}:${id}`] || { reportedIn: null, itemizedIn: 0, last: "" }])) };
  const r = registerResults(app, { db, settingGet: (k) => set.get(k) ?? null, settingSet: (k, v) => { set.set(k, v); return true; }, rollup, counties: COUNTIES, fetcher, toText: async (b) => b.toString("utf8"), gapMs: 0, background: false, now: () => t, docs, least: { races: 3, places: 1, campaigns: 3 } });
  db.exec("CREATE TABLE cache (key TEXT PRIMARY KEY, value TEXT)");
  const call = async (route, { query = {}, body = {} } = {}) => { let code = 200, out; const res = { status: (c) => { code = c; return res; }, json: (x) => { out = x; return res; } }; await routes[route]({ query, body }, res); return { code, ...out }; };
  return { db, r, call, asked, all, set, tick: (ms) => { t += ms; }, at: (iso) => { t = Date.parse(iso); } };
}
const AUG = { id: "2026-08-06", sos: "20260806", name: "August 6, 2026", what: "state primary and county general election", cycle: "2026" }, NOV = { id: "2026-11-03", sos: "20261103", name: "November 3, 2026", what: "general election", cycle: "2026" };
const DOCS = [{ county: "Pickett", election: "2026-08-06", layout: "state", title: "County Wide Totals", url: "https://votes.example/pickett-aug.pdf", page: "https://votes.example/" }, { county: "Pickett", election: "2026-11-03", layout: "ems", title: "Election Summary Report", url: "https://votes.example/pickett-nov.pdf", page: "https://votes.example/" }];
const PAGES = { "https://votes.example/pickett-aug.pdf": AUG_DOC, "https://votes.example/pickett-nov.pdf": EMS_DOC };
const byName = (rows, n) => rows.find((x) => x.name === n);

test("Call the Map’s files: a race with its candidates, most votes first, and one state’s counties", () => {
  const races = ctmRaces(RACES), ky = races.get("KY-02");
  assert.equal(races.size, 7);
  assert.deepEqual([ky.status, ky.total, ky.seats, ky.source, ky.cands.length], ["final", 100000, 1, "Madeup Secretary of State, certified canvass", 4]);
  assert.deepEqual(ky.cands.map((c) => [c.name, c.votes, c.won]), [["Dana Rivers", 60000, true], ["Pat Fox", 38000, false], ["Lee Orr", 1500, false], ["Write-in", 500, false]]);
  assert.equal(races.get("GA-03").reason, "runoff on December 1");
  assert.equal(races.get("FL-10").cands[0].share, null); // no votes reported is not a share of nought
  const places = ctmPlaces(PLACES, "TN");
  assert.deepEqual(places.map((p) => [p.place, p.votesA, p.votesB, p.other, p.finished]), [["Van Buren", 300, 500, 200, "no"], ["Pickett", 100, 150, 50, "yes"]]);
});
test("the FEC’s file of this cycle’s campaigns: receipts, the seat, and the day the reports run to", () => {
  const rows = fecSummary(`${SUMMARY}\nnot a line\n`);
  assert.equal(rows.length, 10);
  assert.deepEqual(rows[0], { id: "H6KY02001", name: "RIVERS, DANA Q", ici: "I", party: "REP", office: "H", state: "KY", district: "02", receipts: 300000, spent: 10, cash: 5, debts: 0, through: "2026-11-23" });
});
test("a county’s totals page: sections, contests, parties, and the day it was printed", () => {
  const d = stateTotals(AUG_DOC);
  assert.deepEqual([d.county, d.date, d.printed, d.contests.length], ["Pickett", "August 6, 2026", "August 18, 2026", 5]);
  assert.deepEqual(d.contests.map((c) => [c.section, c.title, c.total]), [["Republican Primary", "Governor", 700], ["County General", "County Mayor", 1505], ["County General", "County Commissioner District 1", 600], ["Municipal - City of Madeupville", "Mayor", 400], ["Republican Primary - City of Madeupville", "School Board", 230]]);
  assert.deepEqual(d.contests[1].cands, [{ name: "Dana Rivers", party: "Republican", votes: 900 }, { name: "Pat Fox", party: "Independent", votes: 600 }, { name: "Write-In - Lee Orr", party: "", votes: 5 }]);
});
test("a voting system’s summary: the seats each contest fills come with it", () => {
  const d = emsSummary(EMS_DOC);
  assert.deepEqual([d.county, d.date, d.printed], ["Pickett", "11/3/2026", "11/12/2026"]);
  assert.deepEqual(d.contests.map((c) => [c.title, c.seats, c.total, c.cands.length]), [["Governor", 1, 1000, 3], ["United States Senate", 1, 900, 1], ["County Commissioner District 2", 2, 1000, 5], ["Alderman Town of Madeupville", 2, 500, 3]]);
  assert.deepEqual(d.contests[0].cands[0], { name: "Carla Stone", party: "R", votes: 600 });
});
test("a precinct-by-precinct page: the Totals row is the contest, and a long list of names runs on", () => {
  const block = (title, names, rows, totals) => `                  ${title}\n${names.map((n) => `          ${n}`).join("\n")}\n\nPrecincts:            ${rows[0]}\n1A                    ${rows[1]}\n2A                    ${rows[2]}\nTotals:               ${totals}\n`;
  const text = `${head("Van Buren", "County General")}${block("Sheriff", ["1. Dana Rivers - Republican", "2. Pat Fox - Independent"], ["1     2", "600   100", "400   150"], "1,000    250")}\n${block("County Commission District 2", ["1. Kim Ash - Republican", "2. Lee Orr - Republican"], ["1    2", "10   20", "30   40"], "40   60")}\nAugust 11, 2026
${head("Van Buren", "State General")}${block("Governor", ["1. Carla Stone - Republican", "2. Lee Orr - Democratic"], ["1    2", "5    6", "7    8"], "12    14")}\nAugust 11, 2026\n${head("Van Buren", "State General")}${block("Governor", ["3. Kim Ash - Independent"], ["3", "1", "2"], "3")}`;
  const d = precinctGrid(text);
  assert.deepEqual(d.contests.map((c) => [c.section, c.title, c.total, c.cands.map((x) => `${x.name}/${x.party}/${x.votes}`).join(" ")]), [["County General", "Sheriff", 1250, "Dana Rivers/Republican/1000 Pat Fox/Independent/250"], ["County General", "County Commission District 2", 100, "Kim Ash/Republican/40 Lee Orr/Republican/60"],
    ["State General", "Governor", 29, "Carla Stone/Republican/12 Lee Orr/Democratic/14 Kim Ash/Independent/3"]]);
});
test("a cumulative report: seats in the title, and a contest printed twice is a pair of party primaries", () => {
  const rows = (list) => list.map(([n, p, v]) => `${n.padEnd(40)}${(p || "").padEnd(8)} 1  10.00%   2  10.00%   3  10.00%   ${v}  50.00%`).join("\n");
  const text = `Cumulative Results Report        STATE PRIMARY AND COUNTY GENERAL         Unofficial Results\n          OFFICIAL BALLOT FOR MADEUP COUNTY\nRun Date    08/06/2026     Page 1\n
SCHOOL BOARD City of Madeupville - Vote for Two (2)\nChoice     Party   Absentee Voting   Early Voting   Election Day Voting   Total\n${rows([["Dana Rivers", "", "1,200"], ["Pat Fox (W)", "", "3"]])}\n                Cast Votes:   1 100.00%  2 100.00%  3 100.00%   1,203 100.00%\n
SCHOOL BOARD City of Madeupville - Vote for Two (2) NO CANDIDATE QUALIFIED\nChoice     Party   Absentee Voting   Early Voting   Election Day Voting   Total\n                Cast Votes:   0 0.00%  0 0.00%  0 0.00%   0 0.00%\n
COUNTY MAYOR - Vote for One (1)\nChoice     Party   Absentee Voting   Early Voting   Election Day Voting   Total\n${rows([["Kim Ash", "REP", "749"], ["Lee Orr", "IND", "642"]])}\n                Cast Votes:   1 100.00%  2 100.00%  3 100.00%   1,391 100.00%\n`;
  const d = cumulative(text);
  assert.deepEqual([d.county, d.printed], ["MADEUP", "08/06/2026"]);
  assert.deepEqual(d.contests.map((c) => [c.title, c.seats, c.total, c.section || "", c.cands.length]), [["School Board City of Madeupville", 2, 1203, "Party primary, the report’s first listing", 2], ["School Board City of Madeupville", 2, 0, "Party primary, the report’s second listing", 0], ["County Mayor", 1, 1391, "", 2]]);
  assert.deepEqual(d.contests[2].cands, [{ name: "Kim Ash", party: "REP", votes: 749 }, { name: "Lee Orr", party: "IND", votes: 642 }]);
  assert.deepEqual(standing(text), { says: "Unofficial Results", certified: false });
});
test("a page of tables: the Total Votes column, the party after a name or a contest, capitals put right", () => {
  const t = (title, rows) => `<table><caption><strong>${title}</strong></caption><thead><tr><th><strong>Ballot Choice</strong></th><th>Election Day</th><th>Absentee</th><th>Early</th><th>Total Votes</th></tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table><p>3 of 3 Precincts Reporting</p>`;
  const html = `<html><head><title>August 6, 2026 Election Results for Madeup County (Certified) | Madeup.gov</title></head><body><p>Last updated: August 20, 2026 at 5:28 PM</p>${t("Governor (R)", [["CARLA STONE", 1, 2, 3, 10]])}${t("Sheriff", [["DANA RIVERS (D)", "27,619", 1, 2, "67,639"], ["Write-in", 1, 0, 1, 501]])}</body></html>`;
  const d = tables(html);
  assert.deepEqual([d.county, d.printed], ["Madeup", "August 20, 2026"]);
  assert.deepEqual(d.contests, [{ section: "Republican Primary", title: "Governor", total: 10, cands: [{ name: "Carla Stone", party: "", votes: 10 }] }, { section: "", title: "Sheriff", total: 68140, cands: [{ name: "Dana Rivers", party: "D", votes: 67639 }, { name: "Write-in", party: "", votes: 501 }] }]);
  assert.deepEqual(standing(html.replace(/<[^>]+>/g, " ")), { says: "(Certified)", certified: true });
  assert.deepEqual(standing("OFFICIAL BALLOT FOR MADEUP COUNTY\nCounty Mayor"), { says: "", certified: null }); // "official ballot" says nothing about the count
});

test("a name on a ballot against a name on an account", () => {
  assert.deepEqual(person("ORR, JR., LEE Q"), { first: "LEE", given: ["LEE", "Q"], nick: [], last: ["ORR"], all: new Set(["LEE", "Q", "ORR"]) });
  assert.equal(person("Carla “Cee” Stone").nick[0], "CEE");
  for (const [a, b, want] of [["Dana Rivers", "RIVERS, DANA Q", 3], ["Lee Orr Jr", "ORR, JR., LEE", 3], ["Lee Orr, Jr.", "ORR, LEE JR", 3], ["Pat Van Fox", "VAN FOX, PATRICK", 3], ["Kim Ash-Stone", "ASH-STONE, KIM", 3], ["Carla “Cee” Stone", "STONE, CEE", 3], ["Bill Fox", "FOX, WILLIAM", 3],
    ["J.D. Bo Rivers", "RIVERS, BO", 3], ["Jon Rivers", "RIVERS, T. JONATHAN", 3], ["Dana Rivers", "RIVERS, T. PATRICK", 0], ["Kim Ash", "ASH, K", 2], ["Zac Orr", "ORR, ZACHARIAH", 2], ["Dana Rivers", "RIVERS, PAT", 0], ["Dana Rivers", "STONE, DANA", 0], ["Dana Rivers", "FRIENDS OF RIVERS", 0],
    ["Carlá Stoné", "STONE, CARLA", 3], ["R. Lee Orr", "ORR, ROBERT LEE", 3], ["Marty Fox", "FOX, MARTIN", 2], ["Kim Ash", "KIM, ASH", 2], ["Dana Rivers", "STONE, DANA RIVERS", 2]]) assert.equal(sameName(a, b), want, `${a} ~ ${b}`);
  assert.deepEqual(nameMatch("Kim Ash", "KIM, ASH"), { level: 2, why: "the name on file is written the other way round" });
  assert.deepEqual(nameMatch("Dana Rivers", "STONE, DANA RIVERS"), { level: 2, why: "the name on file is written differently" });
  assert.deepEqual(nameMatch("Ro Fox", "FOX, GEORGE J JR"), { level: 1, why: "the first name on file is different" });
});
test("pairing: the whole name is sure; a clash of parties, part of a name or another seat is only possible; an account is used once", () => {
  const got = pair([{ name: "Dana Rivers", party: "R" }, { name: "Pat Fox", party: "D" }, { name: "Kim Ash", party: "I" }, { name: "Lee Orr", party: "D" }, { name: "Write-In - Lee Orr", party: "" }, { name: "Carla Stone", party: "R" }],
    [{ key: "a", name: "RIVERS, DANA", party: "REP" }, { key: "b", name: "FOX, PAT", party: "REP" }, { key: "c", name: "ASH, K", party: "IND" }, { key: "d", name: "ORR, LEE", party: "DEM", far: "registered in district 05" }, { key: "e", name: "STONE, C", party: "REP", far: "registered in district 07" }]);
  assert.deepEqual([...got].map(([i, h]) => [i, h.key, h.how, h.why]), [[0, "a", "sure", ""], [1, "b", "possible", "the party on file is different"], [2, "c", "possible", "only part of the name is the same"], [3, "d", "possible", "registered in district 05"]]);
  // a different first name under the same family name: possible only within one seat, only when nobody else there has the name, and never across parties
  const seatOf = (b, p, o) => [...pair(b, p, o)].map(([i, h]) => [i, h.key, h.how, h.why]);
  assert.deepEqual(seatOf([{ name: "Ro Fox", party: "D" }], [{ key: "a", name: "FOX, GEORGE J JR", party: "DEM" }], { seat: true }), [[0, "a", "possible", "the first name on file is different"]]);
  assert.deepEqual(seatOf([{ name: "Ro Fox", party: "D" }], [{ key: "a", name: "FOX, GEORGE J JR", party: "DEM" }]), []);
  assert.deepEqual(seatOf([{ name: "Ro Fox", party: "D" }], [{ key: "a", name: "FOX, GEORGE J JR", party: "REP" }], { seat: true }), []);
  assert.deepEqual(seatOf([{ name: "Ro Fox", party: "D" }, { name: "Lee Fox", party: "R" }], [{ key: "a", name: "FOX, GEORGE J JR", party: "DEM" }], { seat: true }), []);
  assert.deepEqual(seatOf([{ name: "Ro Fox", party: "D" }], [{ key: "a", name: "FOX, GEORGE J JR", party: "DEM" }, { key: "b", name: "FOX, KIM", party: "DEM" }], { seat: true }), []);
});

test("a federal race: votes beside money, the winner marked, and nobody dropped", async () => {
  const m = make(); await m.r.refresh();
  const d = m.r.fedRace({ office: "H", st: "KY", district: "02", cycle: "2026" });
  assert.deepEqual([d.race, d.status, d.certified, d.label, d.totalVotes, d.source.name, d.source.credit.map((c) => c.name).join()], ["KY-02", "final", true, "Certified", 100000, "Madeup Secretary of State, certified canvass", "Call the Map"]);
  // two registrations of one campaign with the same figure count once: 300,000 + 100,000 + 100,000 from three campaigns
  assert.deepEqual([d.money.total, d.money.candidates, d.money.period, d.money.span, d.money.through, d.money.senate], [500000, 3, "2025–2026", "two-year", "2026-11-23", false]);
  const rivers = byName(d.rows, "Dana Rivers"), fox = byName(d.rows, "Pat Fox"), orr = byName(d.rows, "Lee Orr"), stone = d.rows.find((r) => !r.onBallot);
  assert.deepEqual([rivers.won, rivers.votes, rivers.voteShare, rivers.raised, rivers.moneyShare, rivers.fec.match, rivers.fec.incumbent], [true, 60000, 60, 300000, 60, "sure", true]);
  assert.deepEqual([fox.won, fox.voteShare, fox.raised, fox.moneyShare, fox.fec.id, fox.fec.match], [false, 38, 100000, 20, "H6KY02002", "sure"]);
  // on the ballot with an account registered for another district: shown as possible, and not counted in this seat's money
  assert.deepEqual([orr.votes, orr.raised, orr.moneyShare, orr.fec.match, orr.fec.why], [1500, 2500, null, "possible", "registered with the FEC in district 05"]);
  // raised money for the seat but was not on the ballot: kept, and labelled
  assert.deepEqual([stone.name, stone.votes, stone.voteShare, stone.raised, stone.moneyShare, stone.won], ["STONE, CARLA", null, null, 100000, 20, false]);
  assert.deepEqual([byName(d.rows, "Write-in").writeIn, byName(d.rows, "Write-in").raised], [true, null]);
  assert.equal(d.rows.length, 5);
});
test("the Senate is labelled two-year, a count from civicAPI credits it, and an uncertified call says so", async () => {
  const m = make(); await m.r.refresh();
  const d = m.r.fedRace({ office: "S", st: "KY", district: "", cycle: "2026" });
  assert.deepEqual([d.certified, d.label, d.money.senate, d.money.span, d.source.credit.map((c) => c.name).join(" + ")], [false, "Unofficial", true, "two-year", "Call the Map + civicAPI"]);
  assert.deepEqual(d.rows.map((r) => [r.name, r.won, r.voteShare, r.moneyShare, r.fec?.match]), [["Carla Stone", true, 51, 90, "sure"], ["Kim Ash", false, 49, 10, "possible"]]);
});
test("nothing misleads: ranked choice, a runoff, an unopposed race with no votes, several seats, redrawn lines", async () => {
  const m = make(); await m.r.refresh();
  const ak = m.r.fedRace({ office: "H", st: "AK", district: "00", cycle: "2026" });
  assert.equal(ak.race, "AK-AL"); assert.match(ak.notes[0], /ranked choice.*first choices.*later round/);
  const ga = m.r.fedRace({ office: "H", st: "GA", district: "03", cycle: "2026" });
  assert.equal(ga.notes[0], "Not decided yet: runoff on December 1."); assert.equal(ga.rows.some((r) => r.won), false); assert.equal(ga.label, "Unofficial");
  const fl = m.r.fedRace({ office: "H", st: "FL", district: "10", cycle: "2026" });
  assert.deepEqual([fl.totalVotes, fl.rows[0].votes, fl.rows[0].voteShare, fl.rows[0].won, fl.notes[0]], [0, 0, null, true, "No votes are reported for this race: the one candidate was unopposed."]);
  assert.match(cautions({ state: "KY", seats: 3, total: 9, reason: "", cands: [{ name: "A B" }, { name: "C D" }] })[0], /fills 3 seats.*share of votes, not of voters/);
  assert.match(cautions({ state: "KY", seats: 1, total: 9, reason: "", cands: [{ name: "A B" }, { name: "C D" }] }, { redrawn: true })[0], /redrawn for 2026/);
  assert.equal(cautions({ state: "KY", seats: 1, total: 9, reason: "", cands: [{ name: "A B" }, { name: "Write-in" }] })[0], "Only one candidate was on the ballot, so the vote share says nothing about support.");
});
test("where the state’s own count is on file it is the one shown, and the copy that differs is named", async () => {
  const m = make(); await m.r.refresh();
  const d = m.r.fedRace({ office: "H", st: "TN", district: "01", cycle: "2026" });
  assert.deepEqual([d.certified, d.label, d.detail, d.source.name, d.source.url, d.totalVotes, d.source.credit.length], [true, "Certified", "official results from the Tennessee Secretary of State", "Tennessee Secretary of State", SOS_PAGE, 1701, 0]);
  assert.deepEqual(d.rows.filter((r) => r.onBallot).map((r) => [r.name, r.votes, r.won]), [["Dana Rivers", 900, true], ["Pat Fox", 800, false], ["Write-In - Lee Orr", 1, false]]);
  assert.deepEqual(d.differs, { name: "Pat Fox", by: 80, theirs: 720, source: "civicAPI", status: "called" });
  // the ballot says Democrat, the account says Republican: possible, never sure
  assert.deepEqual([byName(d.rows, "Pat Fox").fec.match, byName(d.rows, "Pat Fox").fec.why], ["possible", "the party on file is different"]);
});
test("no results is said, never shown as nought", async () => {
  const m = make();
  assert.match(m.r.fedRace({ office: "H", st: "KY", district: "02", cycle: "2026" }).none, /^No results yet: the results files have not been read/);
  await m.r.refresh();
  assert.match(m.r.fedRace({ office: "H", st: "KY", district: "09", cycle: "2026" }).none, /^No results yet for this race/);
  assert.equal(m.r.fedRace({ office: "H", st: "KY", district: "02", cycle: "2024" }).none, "No election results are kept for 2024. Results on file: the general election of 2026.");
  assert.equal((await m.call("get /api/results/race", { query: { office: "P", state: "KY", cycle: "2026" } })).code, 400);
  assert.equal((await m.call("get /api/results/race", { query: { office: "H", state: "KY", district: "02", cycle: "2026" } })).rows.length, 5);
});
test("who won each seat, for a map: the Senate by state, a state’s districts, the state’s own count first", async () => {
  const m = make(); await m.r.refresh();
  const s = await m.call("get /api/results/winners", { query: { office: "S", cycle: "2026" } });
  // Kentucky from Call the Map's file; Tennessee from the state's own count, which that file does not have here
  assert.deepEqual(s.seats, { KY: { name: "Carla Stone", party: "D", share: 51, certified: false, label: "Unofficial", detail: "called by Call the Map; the state had not certified this count when it was read", open: false },
    TN: { name: "Dana Rivers", party: "R", share: 100, certified: true, label: "Certified", detail: "official results from the Tennessee Secretary of State", open: false } });
  const h = await m.call("get /api/results/winners", { query: { office: "H", state: "TN", cycle: "2026" } });
  assert.deepEqual([h.seats["01"].name, h.seats["01"].party, h.seats["01"].certified, h.lines, h.redrawn], ["Dana Rivers", "R", true, 119, false]);
  assert.equal((await m.call("get /api/results/winners", { query: { office: "H", state: "GA", cycle: "2026" } })).seats["03"].open, true);
  assert.equal((await m.call("get /api/results/winners", { query: { office: "S", cycle: "2024" } })).none, true);
});

test("a county in November: its own votes beside the whole race, and money that is the whole campaign’s", async () => {
  const m = make({ pages: PAGES, docs: DOCS, rolls: { "tn:11": { reportedIn: 42000, itemizedIn: 30000, last: "2026-10-20" }, "tn:13": { reportedIn: 900000, itemizedIn: 1, last: "2026-10-25" }, "local:F4": { reportedIn: null, itemizedIn: 1500, last: "2026-07-01" } } });
  await m.r.refresh();
  const d = m.r.countyVotes("Pickett", NOV), race = (t) => d.races.find((r) => r.title === t);
  assert.deepEqual(d.races.map((r) => [r.group, r.title, r.label]), [["federal", "United States House of Representatives District 1", "Certified"], ["federal", "United States Senate", "Certified"], ["state", "Tennessee House of Representatives District 4", "Certified"], ["state", "Governor", "Unofficial"],
    ["measure", "Constitutional Amendment # 1", "Certified"], ["county", "County Commissioner District 2", "Unofficial"], ["city", "Alderman Town of Madeupville", "Unofficial"]]);
  const house = race("United States House of Representatives District 1");
  assert.deepEqual([house.countyTotal, house.raceTotal, house.raceCounties, house.wholeCounty], [800, 1701, 2, false]);
  // Rivers led in this county and won the race; Fox lost here and overall. County share and race share are different figures.
  assert.deepEqual(house.rows.map((r) => [r.name, r.votes, r.share, r.raceVotes, r.raceShare, r.won]), [["Dana Rivers", 500, 62.5, 900, 52.91, true], ["Pat Fox", 300, 37.5, 800, 47.03, false]]);
  assert.deepEqual([house.rows[0].money.src, house.rows[0].money.raised, house.rows[0].money.label, house.rows[0].money.match], ["fec", 750000, "reported to the FEC for 2025–2026", "sure"]);
  // a state race: the Registry's account for that office and district is sure; one on file for another district is only possible
  const st = race("Tennessee House of Representatives District 4");
  assert.deepEqual(st.rows.map((r) => [r.name, r.money?.id, r.money?.match, r.money?.raised, r.money?.why || ""]), [["Kim Ash", "11", "sure", 42000, ""], ["Carla Stone", "12", "possible", null, "the state account on file is for House of Representatives district 09"]]);
  assert.deepEqual([st.wholeCounty, st.raceCounties, st.rows[0].won], [true, 1, true]);
  // an uncontested race says so; an amendment marks no result
  assert.deepEqual(race("United States Senate").notes, ["Only one candidate was on the ballot, so the vote share says nothing about support."]);
  assert.equal(race("Constitutional Amendment # 1").rows.some((r) => r.won), false); assert.match(race("Constitutional Amendment # 1").notes[0], /more than half of all the votes cast for governor/);
  // Governor: the county's own count by candidate, the whole race from Call the Map, unofficial, and both credited
  const gov = race("Governor");
  assert.deepEqual(gov.rows.map((r) => [r.name, r.votes, r.share, r.raceVotes, r.raceShare, r.won, r.money?.id]), [["Carla Stone", 600, 60, 5000, 50, true, "13"], ["Lee Orr", 300, 30, 4000, 40, false, "14"], ["Kim Ash", 100, 10, 1000, 10, false, "11"]]);
  // a namesake's account for another office is shown as possible, with the reason, never as sure
  assert.deepEqual([gov.rows[2].money.match, gov.rows[2].money.why, gov.rows[0].money.match], ["possible", "the state account on file is for House of Representatives district 04", "sure"]);
  assert.deepEqual([gov.certified, gov.source.name, gov.source.credit.map((c) => c.name).join(" + "), gov.seats], [false, "Pickett County Election Commission: Election Summary Report", "Call the Map + civicAPI", 1]);
  assert.match(gov.notes.join(" "), /January 2027/);
  // two seats in a county office: the report says so, the top two are marked, write-ins are one line
  const com = race("County Commissioner District 2");
  assert.deepEqual(com.rows.map((r) => [r.name, r.votes, r.won]), [["Dana Rivers", 400, true], ["Pat Fox", 300, true], ["Lee Orr", 250, false], ["Write-In", 50, false]]);
  assert.deepEqual([com.seats, com.raceTotal, com.wholeCounty, com.notes[0]], [2, null, true, "Voters could mark up to 2 names here, so a share is a share of votes, not of voters."]);
  // a town race: this county's votes only, so no winner; and a tie at the cut would mark none anyway
  const town = race("Alderman Town of Madeupville");
  assert.equal(town.rows.some((r) => r.won), false); assert.match(town.notes.join(" "), /this county’s votes only/);
  // the Senate line in the county's report is left to the state's count: it appears once
  assert.equal(d.races.filter((r) => /Senate/.test(r.title)).length, 1);
  assert.deepEqual(d.gaps, []);
});
test("a county in August: primaries and retention questions told apart, county offices from the county’s own page", async () => {
  const m = make({ pages: PAGES, docs: DOCS, rolls: { "local:F1": { reportedIn: 12000, itemizedIn: 9000, last: "2026-07-25" }, "local:F2": { reportedIn: 40, itemizedIn: 3000, last: "2026-07-25" }, "local:F4": { reportedIn: null, itemizedIn: 1500, last: "2026-07-01" } } });
  await m.r.refresh();
  const d = m.r.countyVotes("Pickett", AUG), race = (t) => d.races.find((r) => r.title === t);
  assert.deepEqual(d.races.map((r) => [r.group, r.title, r.kind]), [["state", "State Executive Committeeman District 3", "Democratic Primary"], ["state", "Governor", "Republican Primary"], ["courts", "Supreme Court, At Large: Dana Rivers", "Retention question"], ["courts", "Supreme Court, At Large: Pat Fox", "Retention question"],
    ["county", "County Mayor", ""], ["county", "County Commissioner District 1", ""], ["city", "Mayor (City of Madeupville)", ""], ["city", "School Board (Republican Primary - City of Madeupville)", "Republican Primary - City of Madeupville"]]);
  // the Governor's primary: Stone carried this county but lost the nomination across the state
  const gov = race("Governor");
  assert.deepEqual(gov.rows.map((r) => [r.name, r.votes, r.share, r.raceVotes, r.raceShare, r.won]), [["Carla Stone", 700, 100, 800, 47.06, false]]);
  assert.match(gov.notes.join(" "), /A party primary: only voters in the Republican primary/);
  assert.deepEqual(race("State Executive Committeeman District 3").rows[0].money, undefined); // a party office has no campaign account
  // two judges under one office title are two questions
  assert.deepEqual(race("Supreme Court, At Large: Pat Fox").rows.map((r) => [r.name, r.votes, r.share]), [["Retain", 450, 75], ["Replace", 150, 25]]);
  // the county mayor: one seat by the nature of the office, so the winner is marked; the account for another office is only possible
  const mayor = race("County Mayor");
  assert.deepEqual(mayor.rows.map((r) => [r.name, r.votes, r.won, r.money?.id, r.money?.match, r.money?.raised]), [["Dana Rivers", 900, true, "F1", "sure", 12000], ["Pat Fox", 600, false, "F2", "possible", null], ["Write-In - Lee Orr", 5, false, undefined, undefined, undefined]]);
  assert.equal(mayor.rows[1].money.listed, 3000); // a county total smaller than the gifts listed under it is not shown as what was raised
  assert.equal(mayor.rows[1].money.why, "the account on file is for Sheriff");
  assert.deepEqual([mayor.seats, mayor.label, mayor.detail, mayor.source.printed, mayor.source.url], [1, "Unofficial", "the county’s own count; its report does not say it is certified", "August 18, 2026", "https://votes.example/pickett-aug.pdf"]);
  // a commission district: the page does not give the seats, so nobody is marked and the page says why; an account with no totals shows what is listed
  const com = race("County Commissioner District 1");
  assert.deepEqual([com.seats, com.rows.some((r) => r.won)], [null, false]); assert.match(com.notes[0], /does not say how many seats/);
  assert.deepEqual([com.rows[0].name, com.rows[0].money.id, com.rows[0].money.raised, com.rows[0].money.listed], ["Kim Ash", "F4", null, 1500]); // the account in this county, not the namesake's in another
  // an account the county lists without an office is matched by name alone, so it is only possible
  assert.deepEqual([com.rows[2].name, com.rows[2].money.id, com.rows[2].money.match, com.rows[2].money.why], ["Lee Orr", "F5", "possible", "matched by name only: the county’s list does not say which office the account is for"]);
  // a city race and a city primary mark nobody
  assert.equal(race("Mayor (City of Madeupville)").rows.some((r) => r.won), false);
  assert.equal(race("School Board (Republican Primary - City of Madeupville)").rows.some((r) => r.won), false);
  // the Governor's primary in the county's page is left to the state's count
  assert.equal(d.races.filter((r) => r.title === "Governor").length, 1);
});
test("a county with gaps says no results yet: no county page read, and Governor from Call the Map’s two leaders", async () => {
  const m = make({ pages: PAGES, docs: DOCS }); await m.r.refresh();
  const d = m.r.countyVotes("Van Buren", NOV), gov = d.races.find((r) => r.title === "Governor");
  assert.deepEqual(d.gaps, ["No results yet for county and city races. No report from this county’s election commission has been added to the app."]);
  assert.deepEqual(gov.rows.map((r) => [r.name, r.votes, r.share, r.raceVotes, r.won, !!r.lump]), [["Carla Stone", 500, 50, 5000, true, false], ["Lee Orr", 300, 30, 4000, false, false], ["All 1 other candidates and write-ins", 200, 20, 1000, false, true]]);
  assert.deepEqual([gov.label, gov.source.credit.map((c) => c.name).join(" + "), gov.notes[1]], ["Unofficial", "Call the Map + civicAPI", "Its source marked this county as still counting when it was read."]);
  const none = m.r.countyVotes("Madeup", AUG);
  assert.deepEqual([none.races.length, none.gaps[0]], [0, "No results yet from the Secretary of State for this county in this election."]);
  const map = await m.call("get /api/tn/countyvotes/map", { query: { election: "2026-11-03" } });
  assert.deepEqual(map.counties["001"], { name: "Pickett", state: true, local: true, leader: "Dana Rivers", party: "R", share: 100 });
  assert.deepEqual(map.counties["005"], { name: "Madeup", state: false, local: false });
  assert.equal((await m.call("get /api/tn/countyvotes", { query: { county: "Nowhere" } })).code, 400);
});

test("keeping it current: every day until all is certified, a short file changes nothing, the state’s site is never asked", async () => {
  const m = make({ pages: PAGES, docs: DOCS });
  const first = await m.r.refresh();
  assert.deepEqual([first.races, first.certified, first.allCertified, first.errors, first.money.n, first.countyDocs.length], [7, 2, false, [], 10, 2]);
  assert.equal(first.next - first.lastRunAt, 20 * 3600_000);
  assert.equal(m.asked.some((u) => /sos\.tn\.gov|tnsosgovfiles/.test(u)), false);
  assert.deepEqual(m.asked, [`GET ${CTM}/2026/races.csv`, `GET ${CTM}/2026/counties.csv`, `GET ${FEC_BULK}/2026/webl26.zip`, "GET https://votes.example/pickett-aug.pdf", "GET https://votes.example/pickett-nov.pdf"]);
  // a file that comes back cut off is refused, and what was stored stays
  m.all[`${CTM}/2026/races.csv`] = `${HEAD}\n${line("KY-02", "KY", "House", "final", "won", "", "Lee Orr", "I", 1, 100, 1)}`;
  m.tick(21 * 3600_000);
  const second = await m.r.refresh();
  assert.match(second.errors[0], /^Call the Map: every 2026 race: the file came back short/);
  assert.equal(m.r.fedRace({ office: "H", st: "KY", district: "02", cycle: "2026" }).rows[0].name, "Dana Rivers");
  // within the week a county's page that was read is not asked for again
  assert.equal(m.asked.filter((u) => /votes\.example/.test(u)).length, 2);
  // after a week it is looked at (not fetched) and, unchanged, left alone; replaced, it is read again
  m.all[`${CTM}/2026/races.csv`] = RACES; m.tick(8 * 86_400_000); await m.r.refresh();
  assert.deepEqual(m.asked.filter((u) => /votes\.example/.test(u)).slice(2), ["HEAD https://votes.example/pickett-aug.pdf", "HEAD https://votes.example/pickett-nov.pdf"]);
  m.all["https://votes.example/pickett-aug.pdf"] = AUG_DOC.replace("900\n  2   Pat Fox", "950\n  2   Pat Fox").replace("1,505", "1,555");
  m.tick(8 * 86_400_000); await m.r.refresh();
  assert.equal(m.asked.filter((u) => u === "GET https://votes.example/pickett-aug.pdf").length, 2);
  assert.equal(m.r.countyVotes("Pickett", AUG).races.find((r) => r.title === "County Mayor").rows[0].votes, 950);
  // a page that stops reading keeps what was read before, and says so
  m.all["https://votes.example/pickett-aug.pdf"] = "nothing a reader knows";
  m.tick(8 * 86_400_000); const bad = await m.r.refresh();
  assert.match(bad.errors.join(" "), /Pickett County: County Wide Totals: no contest could be read/);
  assert.equal(m.r.countyVotes("Pickett", AUG).races.find((r) => r.title === "County Mayor").rows[0].votes, 950);
});
test("once every race is certified the files are read weekly", async () => {
  const m = make();
  m.all[`${CTM}/2026/races.csv`] = RACES.replace(/,called,/g, ",final,").replace(/,counting,not_final,runoff on December 1,/g, ",final,,,");
  const st = await m.r.refresh();
  assert.deepEqual([st.allCertified, st.next - st.lastRunAt], [true, 7 * 86_400_000]);
});
test("a county page for the wrong county is refused", async () => {
  const m = make({ pages: { "https://votes.example/pickett-aug.pdf": AUG_DOC.replace(/Pickett County/g, "Van Buren County") }, docs: [DOCS[0]] });
  const st = await m.r.refresh();
  assert.match(st.errors[0], /the report is for Van Buren County/);
  assert.match(m.r.countyVotes("Pickett", AUG).gaps[0], /^No results yet for county and city races: the county’s report could not be read/);
});

test("the next elections: the day is worked out, a year with no file yet is a note, and its file is read once it is there", async () => {
  assert.deepEqual([2024, 2026, 2028, 2030].map(generalDay), ["2024-11-05", "2026-11-03", "2028-11-07", "2030-11-05"]);
  const m = make(); await m.r.refresh();
  m.at("2028-11-20T12:00:00Z");
  const early = await m.r.refresh();
  assert.deepEqual([early.errors, early.notes], [[], ["Call the Map has published no results file for 2028 yet.", "The FEC has no summary file for 2027–2028 yet."]]);
  assert.equal(m.r.fedRace({ office: "H", st: "KY", district: "02", cycle: "2028" }).none, "No election results are kept for 2028. Results on file: the general election of 2026.");
  // the 2028 files appear: the same button reads them, and 2026 stays as it was
  m.all[`${CTM}/2028/races.csv`] = [HEAD, line("KY-02", "KY", "House", "final", "won", "", "Pat Fox", "D", 70, 70, 100), line("KY-02", "KY", "House", "final", "", "", "Dana Rivers", "R", 30, 30, 100), line("KY-03", "KY", "House", "final", "won", "", "Lee Orr", "R", 9, 90, 10), line("SEN-KY", "KY", "Senate", "final", "won", "", "Kim Ash", "R", 9, 90, 10)].join("\n");
  m.all[`${CTM}/2028/counties.csv`] = PLACES;
  m.all[`${FEC_BULK}/2028/webl28.zip`] = zip("webl28.txt", [fec("H8KY02001", "FOX, PAT", "DEM", 900, "KY", "02", "11/27/2028"), fec("H8KY02002", "RIVERS, DANA", "REP", 100, "KY", "02", "11/27/2028"), fec("H8KY03001", "ORR, LEE", "REP", 5, "KY", "03", "11/27/2028")].join("\n"));
  m.tick(86_400_000);
  const later = await m.r.refresh();
  assert.deepEqual([later.errors, later.notes, later.elections.map((e) => [e.id, e.races, e.certified])], [[], [], [["2028-11-07", 3, 3], ["2026-11-03", 7, 2]]]);
  const d = m.r.fedRace({ office: "H", st: "KY", district: "02", cycle: "2028" });
  assert.deepEqual([d.election, d.electionName, d.money.period, d.rows.map((r) => [r.name, r.won, r.voteShare, r.raised, r.moneyShare])], ["2028-11-07", "November 7, 2028 general election", "2027–2028", [["Pat Fox", true, 70, 900, 90], ["Dana Rivers", false, 30, 100, 10]]]);
  assert.equal(m.r.fedRace({ office: "H", st: "KY", district: "02", cycle: "2026" }).rows[0].name, "Dana Rivers");
  assert.equal((await m.call("get /api/results/winners", { query: { office: "S", cycle: "2028" } })).seats.KY.name, "Kim Ash");
});
test("an election the state’s count holds shows up on the county page without a change here", async () => {
  const m = make();
  m.db.exec(`INSERT INTO tn_result VALUES ('20281107', 'General', 'United States Senate', 'Pickett', 'Kim Ash', 'Republican', 70), ('20281107', 'General', 'United States Senate', 'Pickett', 'Carla Stone', 'Democratic', 30)`);
  const map = await m.call("get /api/tn/countyvotes/map", { query: {} });
  assert.deepEqual(map.elections.map((e) => [e.id, e.name, e.what]), [["2028-11-07", "November 7, 2028", "general election"], ["2026-11-03", "November 3, 2026", "general election"], ["2026-08-06", "August 6, 2026", "state primary and county general election"]]);
  const d = await m.call("get /api/tn/countyvotes", { query: { county: "Pickett", election: "2028-11-07" } });
  assert.deepEqual([d.electionName, d.period, d.races.map((r) => [r.title, r.label, r.rows.map((x) => `${x.name} ${x.votes}${x.won ? " won" : ""}`).join(", ")])], ["November 7, 2028 general election", "2027–2028", [["United States Senate", "Certified", "Kim Ash 70 won, Carla Stone 30"]]]);
});
test("a county report added in Admin: its layout is worked out, a ruled-out site is refused, and only an added one can be removed", async () => {
  const m = make({ pages: { "https://votes.example/madeup-aug.pdf": AUG_DOC.replace(/Pickett County/g, "Madeup County"), "https://votes.example/page.html": "<html><title>Results for Madeup County (Certified)</title><table><caption>Sheriff</caption><tr><th>Ballot Choice</th><th>Total Votes</th></tr><tr><td>DANA RIVERS (R)</td><td>40</td></tr><tr><td>PAT FOX (D)</td><td>60</td></tr></table></html>" }, docs: [DOCS[0]] });
  const bad = async (body) => (await m.call("post /api/results/docs", { body })).code;
  assert.deepEqual([await bad({ county: "Nowhere", election: "2026-08-06", url: "https://votes.example/x.pdf" }), await bad({ county: "Madeup", election: "August", url: "https://votes.example/x.pdf" }), await bad({ county: "Madeup", election: "2026-08-06", url: "http://localhost/x.pdf" }),
    await bad({ county: "Madeup", election: "2026-08-06", url: "http://10.0.0.5/x.pdf" }), await bad({ county: "Madeup", election: "2026-08-06", url: "not an address" }), await bad({ county: "Madeup", election: "2026-08-06", url: "https://votes.example/pickett-aug.pdf" })], [400, 400, 400, 400, 400, 409]);
  const maury = await m.call("post /api/results/docs", { body: { county: "Madeup", election: "2026-08-06", url: "https://www.maurycounty-tn.gov/Admin/x.pdf" } });
  assert.deepEqual([maury.code, maury.error.message], [400, "The app does not read that site: its lists of files sit behind an address its robots file closes to automated visitors."]);
  assert.equal(m.asked.length, 0);
  assert.equal((await m.call("post /api/results/docs", { body: { county: "Madeup", election: "2026-08-06", url: "https://votes.example/madeup-aug.pdf", title: "County totals" } })).code, 200);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal((await m.call("post /api/results/docs", { body: { county: "Madeup", election: "2026-11-03", url: "https://votes.example/page.html" } })).code, 200);
  await new Promise((r) => setTimeout(r, 20));
  const st = m.r.status(), mine = st.countyDocs.filter((d) => d.mine);
  assert.deepEqual(mine.map((d) => [d.county, d.election, d.layout, d.ok, d.error, d.says]), [["Madeup", "2026-11-03", "tables", 1, null, "(Certified)"], ["Madeup", "2026-08-06", "state", 1, null, ""]]);
  assert.deepEqual(m.r.countyVotes("Madeup", AUG).races.map((r) => r.title), ["County Mayor", "County Commissioner District 1", "Mayor (City of Madeupville)", "School Board (Republican Primary - City of Madeupville)"]); // the Governor's primary on the county's page is always left to the state's count
  assert.deepEqual(m.r.countyVotes("Madeup", NOV).races.map((r) => [r.title, r.label, r.rows.map((x) => x.name).join(", ")]), [["Sheriff", "Certified", "Pat Fox, Dana Rivers"]]);
  // removing: only what was added here, and its stored contests go with it
  assert.equal((await m.call("delete /api/results/docs", { query: { url: "https://votes.example/pickett-aug.pdf" } })).code, 404);
  assert.equal((await m.call("delete /api/results/docs", { query: { url: "https://votes.example/page.html" } })).code, 200);
  assert.deepEqual([m.r.status().countyDocs.filter((d) => d.mine).length, m.r.countyVotes("Madeup", NOV).races.length], [1, 0]);
});

// ---- the state's own spreadsheet, uploaded by the reader ----
const col = (i) => { let out = ""; for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) out = String.fromCharCode(65 + ((n - 1) % 26)) + out; return out; };
const sheet = (rows) => zip("xl/worksheets/sheet1.xml", `<worksheet><sheetData>${rows.map((r, y) => `<row r="${y + 1}">${r.map((v, x) => (v === "" || v == null ? "" : typeof v === "number" ? `<c r="${col(x)}${y + 1}"><v>${v}</v></c>` : `<c r="${col(x)}${y + 1}" t="inlineStr"><is><t>${String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;")}</t></is></c>`)).join("")}</row>`).join("")}</sheetData></worksheet>`);
const COLS = ["COUNTY", "PRCTSEQ", "PRECINCT", "OFFICENAME", "ELECTDATE", "ELECTTYPE", "COL1HDG", "RNAME1", "PARTY1", "PVTALLY1", "COL2HDG", "RNAME2", "PARTY2", "PVTALLY2"];
const prow = (county, precinct, office, day, a, b, type = "State General") => [county, "0001", precinct, office, day, type, 1, a[0], a[1], a[2], b ? 2 : "", b ? b[0] : "", b ? b[1] : "", b ? b[2] : ""];
// the Governor's count, published later than the rest: two precincts in each of two counties
const GOV = (day = "2026-11-03") => sheet([COLS, prow("Pickett", "North", "Governor", day, ["Carla Stone", "Republican", 400], ["Lee Orr", "Democratic", 200]), prow("Pickett", "South", "Governor", day, ["Carla Stone", "Republican", 200], ["Lee Orr", "Democratic", 100]),
  prow("Van Buren", "East", "Governor", day, ["Carla Stone", "Republican", 500], ["Lee Orr", "Democratic", 300]), prow("Van Buren", "East", "Governor", day, ["Kim Ash", "Independent", 200], null)]);
const stored = (m) => JSON.stringify(m.db.prepare("SELECT election, etype, office, county, candidate, votes FROM tn_result ORDER BY 1, 2, 3, 4, 5").all());

test("the state’s spreadsheet: precinct lines added up by county, the election day read from the file", () => {
  const got = stateFile([COLS, prow("Pickett", "North", "Governor", "2026-11-03", ["Carla Stone", "Republican", 400], ["Lee Orr", "Democratic", 200]), prow("Pickett", "South", "Governor", "11/03/2026", ["Carla Stone", "Republican", "1,200"], null), ["", "", "", "", "", ""]]);
  assert.deepEqual(got, { dates: ["2026-11-03"], precinctRows: 2, rows: [{ etype: "State General", office: "Governor", county: "Pickett", candidate: "Carla Stone", party: "Republican", votes: 1600 }, { etype: "State General", office: "Governor", county: "Pickett", candidate: "Lee Orr", party: "Democratic", votes: 200 }] });
  assert.throws(() => stateFile([["Vendor", "Fiscal Year", "Amount"], ["Madeup Supply", 2026, 5]]), /not the state’s results-by-precinct spreadsheet/);
});
test("an upload is looked at first and saves nothing; saving adds the race and leaves every other race alone", async () => {
  const m = make({ pages: PAGES, docs: DOCS }); await m.r.refresh();
  const before = stored(m), look = m.r.checkStateFile(GOV(), { name: "20261103GovbyPrecinct.xlsx" });
  assert.deepEqual([look.ok, look.election.id, look.election.name, look.races, look.counties, look.votes, look.precinctRows, look.stored, look.adds, look.changed, look.unchanged, look.kept], [true, "2026-11-03", "November 3, 2026", 1, 2, 1900, 4, { races: 4 }, ["Governor"], [], 0, 4]);
  assert.deepEqual(look.headline, [{ race: "Governor", type: "State General", counties: 2, votes: 1900, lines: [{ name: "Carla Stone", votes: 1100, share: 57.89 }, { name: "Lee Orr", votes: 600, share: 31.58 }, { name: "Kim Ash", votes: 200, share: 10.53 }] }]);
  assert.equal(stored(m), before); // looking changed nothing
  // until it is saved the county shows its own report's Governor line, unofficial
  assert.deepEqual(m.r.countyVotes("Pickett", NOV).races.filter((r) => r.title === "Governor").map((r) => [r.label, r.source.name]), [["Unofficial", "Pickett County Election Commission: Election Summary Report"]]);
  m.tick(60_000); m.r.saveStateFile(look);
  const gov = m.r.countyVotes("Pickett", NOV).races.filter((r) => r.title === "Governor");
  assert.deepEqual(gov.map((r) => [r.label, r.detail, r.source.name, r.source.uploaded > 0, r.countyTotal, r.raceTotal, r.raceCounties]), [["Certified", "official results from the Tennessee Secretary of State", "Tennessee Secretary of State, results by precinct, added up by county", true, 900, 1900, 2]]);
  assert.deepEqual(gov[0].rows.map((r) => [r.name, r.votes, r.raceVotes, r.won]), [["Carla Stone", 600, 1100, true], ["Lee Orr", 300, 600, false]]);
  // the races that were stored are exactly as they were
  assert.equal(JSON.stringify(JSON.parse(stored(m)).filter((r) => r.office !== "Governor" || r.election !== "20261103")), before);
  const files = m.r.stateFiles(), nov = files.elections.find((e) => e.id === "2026-11-03");
  assert.deepEqual([nov.onFile.races, nov.uploaded.name, nov.uploaded.races, nov.link.direct, nov.link.url], [5, "20261103GovbyPrecinct.xlsx", 1, true, STATE_FILES["2026-11-03"]]);
  assert.equal(m.asked.some((u) => /sos\.tn\.gov|tnsos/.test(u)), false); // the app itself asked the state for nothing
});
test("a file that is wrong in any way is refused and changes nothing", async () => {
  const m = make(); const before = stored(m), no = (buf, o) => { const c = m.r.checkStateFile(buf, o); assert.equal(c.ok, false); assert.equal(stored(m), before); return c.problems; };
  assert.deepEqual(no(GOV(), { election: "2026-08-06" }), ["This file is for the election of November 3, 2026, not August 6, 2026."]);
  assert.match(no(Buffer.from("%PDF-1.7 the state's PDF"), {})[0], /^This is a PDF/);
  assert.deepEqual(no(Buffer.from("just some words"), {}), ["This is not a spreadsheet file (.xlsx)."]);
  assert.match(no(GOV().subarray(0, 300), {})[0], /not a complete spreadsheet/);
  assert.match(no(sheet([["Vendor", "Amount"], ["Madeup Supply", 5]]), {})[0], /not the state’s results-by-precinct spreadsheet/);
  assert.deepEqual(no(null, {}), ["No file arrived."]);
  // a county the state does not have
  assert.deepEqual(no(sheet([COLS, prow("Nowhere", "P1", "Governor", "2026-11-03", ["Dana Rivers", "Republican", 5], ["Pat Fox", "Democratic", 4])]), {}), ["1 county name is not a Tennessee county: Nowhere."]);
  // two election days in one file
  assert.match(no(sheet([COLS, prow("Pickett", "N", "Governor", "2026-11-03", ["Carla Stone", "Republican", 5], null), prow("Pickett", "N", "Governor", "2026-08-06", ["Carla Stone", "Republican", 5], null)]), {})[0], /more than one election day/);
  // a race stored for two counties, in a file that has only one of them: cut short
  const half = sheet([COLS, prow("Pickett", "P1", "United States House of Representatives District 1", "2026-11-03", ["Dana Rivers", "Republican", 500], ["Pat Fox", "Democratic", 300])]);
  assert.deepEqual(no(half, {}), ["United States House of Representatives District 1: the file covers 1 counties, but 2 are stored. It may be cut short."]);
  // names but no votes
  assert.match(no(sheet([COLS, prow("Pickett", "N", "Governor", "2026-11-03", ["Carla Stone", "Republican", 0], null)]), {})[0], /holds no votes/);
});
test("a later file with new counts replaces the race it holds, and the request itself only looks unless told to save", async () => {
  const m = make();
  const file = sheet([COLS, ...["Pickett", "Van Buren"].flatMap((c) => Array.from({ length: 6 }, (_, i) => prow(c, `P${i}`, "United States Senate", "2026-11-03", ["Dana Rivers", "Republican", 200], ["Pat Fox", "Democratic", 100])))]);
  const look = await m.call("post /api/results/state-file", { query: { name: "final.xlsx" }, body: file });
  assert.deepEqual([look.code, look.ok, look.saved, look.unchanged, look.adds, look.kept, look.data], [200, true, false, 0, [], 3, undefined]);
  assert.deepEqual(look.changed, [{ race: "United States Senate", candidate: "Dana Rivers", was: 1900, now: 2400 }, { race: "United States Senate", candidate: "Pat Fox", was: null, now: 1200 }]);
  assert.equal(m.r.fedRace({ office: "S", st: "TN", district: "", cycle: "2026" }).totalVotes, 1900); // not saved yet
  const bad = await m.call("post /api/results/state-file", { query: { election: "2026-08-06", save: "1" }, body: file });
  assert.deepEqual([bad.code, bad.ok, bad.error.message], [400, false, "This file is for the election of November 3, 2026, not August 6, 2026."]);
  const saved = await m.call("post /api/results/state-file", { query: { name: "final.xlsx", save: "1" }, body: file });
  assert.deepEqual([saved.code, saved.saved, saved.files.elections.find((e) => e.id === "2026-11-03").uploaded.name], [200, true, "final.xlsx"]);
  const race = m.r.fedRace({ office: "S", st: "TN", district: "", cycle: "2026" });
  assert.deepEqual([race.totalVotes, race.rows.map((r) => [r.name, r.votes, r.won])], [3600, [["Dana Rivers", 2400, true], ["Pat Fox", 1200, false]]]);
  assert.equal((await m.call("post /api/results/state-file", { query: {}, body: {} })).code, 400); // no file in the request
});
test("where the state’s file is: straight to the spreadsheet when its address is known, else the results page and what to choose", async () => {
  const m = make();
  m.db.exec(`INSERT INTO tn_result VALUES ('20281107', 'General', 'United States Senate', 'Pickett', 'Kim Ash', 'Republican', 70)`);
  m.db.prepare("INSERT INTO cache VALUES ('tn:sos:resultfiles:v2', ?)").run(JSON.stringify({ files: [{ id: "20270126", date: "2027-01-26", url: "https://files.example/20270126AllbyPrecinct.xlsx" }] }));
  const list = (await m.call("get /api/results/state-files")).elections, by = (id) => list.find((e) => e.id === id);
  assert.deepEqual(list.slice(0, 4).map((e) => e.id), ["2028-11-07", "2027-01-26", "2026-11-03", "2026-08-06"]);
  assert.deepEqual([by("2026-08-06").link.direct, by("2026-08-06").link.url, by("2024-11-05").link.direct, by("2024-11-05").onFile], [true, STATE_FILES["2026-08-06"], true, null]);
  assert.deepEqual([by("2027-01-26").link.direct, by("2027-01-26").link.url], [true, "https://files.example/20270126AllbyPrecinct.xlsx"]); // an address the app had already noted
  assert.deepEqual(by("2028-11-07").link, { url: SOS_PAGE, direct: false, how: "Opens the state’s results page. Under November 7, 2028, choose “Results by Precinct Spreadsheet”, save the file, then upload it here." });
  assert.equal(Object.keys(STATE_FILES).length, 12);
  assert.equal(m.asked.length, 0);
});

test("no part of the app asks the Secretary of State’s results site for anything by itself", () => {
  const dir = new URL("../server/", import.meta.url);
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith(".js"))) {
    const text = fs.readFileSync(new URL(f, dir), "utf8");
    assert.equal(/\b(get|fetch|page|fetcher|grab)\(\s*[`"']https?:\/\/(sos\.tn\.gov|sos-prod\.tnsosgovfiles\.com|sos-tn-gov-files\.tnsosfiles\.com)/.test(text), false, `${f} asks the state’s site`);
  }
  // the page that used to read it by itself now only reads what is stored
  assert.equal(/loadElection|electionFiles/.test(fs.readFileSync(new URL("tnstate.js", dir), "utf8")), false);
});
