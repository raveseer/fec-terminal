// Election results, kept here so that a click on a map asks nothing of the web.
//
//   Every state      Call the Map's open files (callthemap.com/results/data, CC BY 4.0): each 2026 race for the
//                    U.S. House, the Senate and governor by candidate, and Tennessee's by county. The licence
//                    asks for credit to Call the Map with a link, and to civicAPI on the rows it supplied.
//   Tennessee        the Secretary of State's count by county (tn_result). It is the official count, so where
//                    it is on file it is the one shown and Call the Map's copy is only compared with it. The
//                    state's servers turn programs away, so this file never asks them for anything: the reader
//                    is sent straight to the state's spreadsheet, downloads it, and uploads it here, where it is
//                    checked and shown before anything is saved.
//   Counties         a county election commission's own totals for county and city races, read from the
//                    report it posts (COUNTY_DOCS below).
//   Money            the FEC's "current campaigns" file: what each House and Senate candidate reported for the
//                    two years of the cycle. Tennessee's state and county candidates use the stored totals.
//
// A result is "certified" only when its source says so. Everything else is shown as unofficial, and the
// files are read again each day until every race is certified, then once a week.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { csvRows, entries, read, xlsxRows, excelDate } from "./xlsx.js";

const run = promisify(execFile);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DAY = 86_400_000;
const UA = "fec-terminal/4.2 (personal campaign-finance research)";
export const CTM = "https://www.callthemap.com/results/data";
export const CREDIT = { ctm: { name: "Call the Map", url: "https://www.callthemap.com/results" }, civic: { name: "civicAPI", url: "https://civicapi.org" } };
export const FEC_BULK = "https://www.fec.gov/files/bulk-downloads";
export const TIGER = "https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/Legislative/MapServer";
export const SOS_PAGE = "https://sos.tn.gov/elections/results";
// the elections kept: the day, the name the state's files carry, and what was on the ballot
export const ELECTIONS = [
  { id: "2026-11-03", sos: "20261103", name: "November 3, 2026", what: "general election", cycle: "2026" },
  { id: "2026-08-06", sos: "20260806", name: "August 6, 2026", what: "state primary and county general election", cycle: "2026" },
];
// The Secretary of State's results-by-precinct spreadsheet for each election, as its results page listed them
// when this was written (December 2026). An election not here is reached through the results page itself.
export const STATE_FILES = {
  "2026-11-03": "https://sos-prod.tnsosgovfiles.com/s3fs-public/document/20261103ResultsbyPrecinct.xlsx",
  "2026-08-06": "https://sos-prod.tnsosgovfiles.com/s3fs-public/document/20260806AllbyPrecinct.xlsx",
  "2025-12-02": "https://sos-prod.tnsosgovfiles.com/s3fs-public/document/20251202AllbyPrecinct.xlsx",
  "2025-10-07": "https://sos-prod.tnsosgovfiles.com/s3fs-public/document/20251007AllbyPrecinct.xlsx",
  "2024-11-05": "https://sos-prod.tnsosgovfiles.com/s3fs-public/document/20241105AllbyPrecinct.xlsx",
  "2024-08-01": "https://sos-prod.tnsosgovfiles.com/s3fs-public/document/20240801AllbyPrecinct.xlsx",
  "2024-03-05": "https://sos-prod.tnsosgovfiles.com/s3fs-public/document/20240305AllbyPrecinct.xlsx",
  "2022-11-08": "https://sos-prod.tnsosgovfiles.com/s3fs-public/document/20221108AllbyPrecinct.xlsx",
  "2022-08-04": "https://sos-prod.tnsosgovfiles.com/s3fs-public/document/20220804ResultsbyPrecinct.xlsx",
  "2020-11-03": "https://sos-tn-gov-files.tnsosfiles.com/Nov2020PrecinctDetail.xlsx",
  "2020-08-06": "https://sos-tn-gov-files.tnsosfiles.com/Aug2020PrecinctDetail.xlsx",
  "2020-03-03": "https://sos-tn-gov-files.tnsosfiles.com/March2020Results.xlsx",
};
// a general election is held on the Tuesday after the first Monday of November
export const generalDay = (year) => { const first = new Date(Date.UTC(Number(year), 10, 1)).getUTCDay(), monday = 1 + ((8 - first) % 7); return `${year}-11-${String(monday + 1).padStart(2, "0")}`; };
const FIRST_YEAR = 2026; // the first year Call the Map's open files cover
export const STATE_FIPS = { AL: "01", AK: "02", AZ: "04", AR: "05", CA: "06", CO: "08", CT: "09", DE: "10", DC: "11", FL: "12", GA: "13", HI: "15", ID: "16", IL: "17", IN: "18", IA: "19", KS: "20", KY: "21", LA: "22", ME: "23", MD: "24", MA: "25", MI: "26", MN: "27", MS: "28", MO: "29", MT: "30", NE: "31", NV: "32", NH: "33", NJ: "34", NM: "35", NY: "36", NC: "37", ND: "38", OH: "39",
  OK: "40", OR: "41", PA: "42", RI: "44", SC: "45", SD: "46", TN: "47", TX: "48", UT: "49", VT: "50", VA: "51", WA: "53", WV: "54", WI: "55", WY: "56" };
// states that count a federal general election by ranked choice: the first count is not always the last word
const RANKED = { AK: "Alaska", ME: "Maine" };

// A county's own report of a county and city election, as its election commission posts it. Only reports
// whose text can be read are here; a county that posts a scan, or nothing, shows "no results yet".
//   layout   "state"       the page the state's reporting system prints for a county ("State of Tennessee -
//                          X County", numbered names, "Total Votes")
//            "grid"        the same system's precinct-by-precinct page, with a "Totals:" row for each contest
//            "ems"         the voting system's "Election Summary Report" ("VOTE FOR 1", a row for each name)
//            "cumulative"  a "Cumulative Results Report" ("COUNTY MAYOR - Vote for One (1)", "Cast Votes:")
//            "tables"      a web page with one table for each contest
//   delay    seconds the site's robots file asks a visitor to wait between requests
export const COUNTY_DOCS = [
  { county: "Anderson", election: "2026-08-06", layout: "cumulative", delay: 3, title: "State Primary and County General: Cumulative Report, election night", url: "https://www.acelection.com/wp-content/uploads/2026/08/after-write-ins-Cumulative-Results-8-6-2026-10-38-23-PM.pdf", page: "https://www.acelection.com/past-election-results/" },
  { county: "Anderson", election: "2026-11-03", layout: "cumulative", delay: 3, title: "State General and Municipal Elections: Cumulative Report, election night", url: "https://www.acelection.com/wp-content/uploads/2026/11/Final-after-write-ins-Cumulative-Results-11-3-2026-11-08-19-PM.pdf", page: "https://www.acelection.com/past-election-results/" },
  { county: "Blount", election: "2026-08-06", layout: "state", delay: 10, title: "August 6, 2026 County Totals", url: "https://www.blounttn.gov/DocumentCenter/View/30229/August-6-2026-County-Totals-PDF", page: "https://www.blounttn.gov/481/Blount-County" },
  { county: "Blount", election: "2026-11-03", layout: "state", delay: 10, title: "November 3, 2026 County Totals", url: "https://www.blounttn.gov/DocumentCenter/View/30533/November-3-2026-County-Totals-PDF", page: "https://www.blounttn.gov/481/Blount-County" },
  { county: "Davidson", election: "2026-08-06", layout: "tables", delay: 3, title: "August 6, 2026 Election Results for Davidson County (Certified)", url: "https://www.nashville.gov/departments/elections/260806", page: "https://www.nashville.gov/departments/elections/election-results-and-statistics/election-results" },
  { county: "Davidson", election: "2026-11-03", layout: "tables", delay: 3, title: "November 3, 2026 Election Results for Davidson County (Certified)", url: "https://www.nashville.gov/departments/elections/261103", page: "https://www.nashville.gov/departments/elections/election-results-and-statistics/election-results" },
  { county: "Sullivan", election: "2026-08-06", layout: "grid", delay: 90, title: "August 6, 2026 State Primary, County General and City Elections, by precinct", url: "https://www.scelect.org/aug2026precinctresults.pdf", page: "http://www.scelect.org/pastelectionresults.html" },
  { county: "Sullivan", election: "2026-11-03", layout: "grid", delay: 90, title: "November 3, 2026 State and City General Elections, by precinct", url: "https://www.scelect.org/nov2026precinctresults.pdf", page: "http://www.scelect.org/pastelectionresults.html" },
  { county: "Washington", election: "2026-08-06", layout: "state", delay: 10, title: "State Primary and County General: County Wide Totals", url: "https://www.wcecoffice.com/wp-content/uploads/2026/08/WashingtonCountyWideTotals082026.pdf", page: "https://www.wcecoffice.com/past-elections/" },
  { county: "Washington", election: "2026-11-03", layout: "ems", delay: 10, title: "General Election: Election Summary Report (final, after provisional ballots)", url: "https://www.wcecoffice.com/wp-content/uploads/2026/11/Election-Summary-Final_After-Provisional.pdf", page: "https://www.wcecoffice.com/past-elections/" },
];
// What the app knows about the other counties it holds campaign money for, said on their pages in place of results.
export const COUNTY_GAPS = {
  Greene: "The county posts its results only as scanned pages, which cannot be read reliably.",
  Sumner: "The county posts its results only as scanned pages, which cannot be read reliably.",
  Williamson: "The county posts only scanned pages of its election-night count, which cannot be read reliably.",
  Wilson: "The county posts its certified results only as scanned pages, which cannot be read reliably.",
  Hamblen: "The county’s election commission has posted no results on its site.",
  Maury: "The county’s lists of files sit behind an address its robots file closes to automated visitors, so its site is not read.",
  Hamilton: "The county publishes readable results, but its site sets conditions on automated readers, so it is not read.",
  Knox: "The county publishes readable results, but its site’s robots file turns AI crawlers away by name, so it is not read.",
  Rutherford: "The county publishes readable results, but its site’s robots file turns AI crawlers away by name, so it is not read.",
  Shelby: "The county’s certified results are scanned pages; the readable copy is an accountants’ report that says it is not for other readers’ use, so it is not read.",
};

// =====================================================================================
//  Reading the files
// =====================================================================================
const int = (v) => { const n = Number(String(v ?? "").replace(/[,\s]/g, "")); return Number.isFinite(n) ? Math.round(n) : 0; };
const tidy = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
// a CSV with a header line → one object per line
export function table(text) {
  const rows = csvRows(String(text || "").replace(/^\uFEFF/, "")), head = (rows[0] || []).map((h) => tidy(h));
  return rows.slice(1).filter((r) => r.length > 1).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""])));
}
const isWriteIn = (name) => /^write[- ]?ins?\b/i.test(tidy(name)) || /\(write[- ]?in\)|\(W\)$/i.test(tidy(name));

// Call the Map's "every race, by candidate" → Map(race id → the race and its candidates, most votes first)
export function ctmRaces(text) {
  const out = new Map();
  for (const r of table(text)) {
    const id = tidy(r.race_id); if (!id || !tidy(r.candidate)) continue;
    let race = out.get(id);
    if (!race) out.set(id, race = { race: id, state: tidy(r.state), office: tidy(r.office), title: tidy(r.title), status: tidy(r.status) || "counting", reason: tidy(r.reason), seats: Math.max(1, int(r.seats)), total: int(r.total_votes),
      source: tidy(r.source), sourceUrl: tidy(r.source_url), sourceRead: tidy(r.source_read_utc), countUpdated: tidy(r.count_updated_utc), calledAt: tidy(r.called_utc), pageUrl: tidy(r.page_url), cands: [] });
    if (tidy(r.reason) && !race.reason) race.reason = tidy(r.reason);
    race.cands.push({ name: tidy(r.candidate), party: tidy(r.party), votes: int(r.votes), share: r.share_pct === "" ? null : Number(r.share_pct), won: tidy(r.outcome) === "won", open: tidy(r.outcome) === "not_final" });
  }
  for (const race of out.values()) race.cands.sort((a, b) => b.votes - a.votes);
  return out;
}
// Call the Map's "every race, by county", for one state: the two leading candidates and everyone else together
export function ctmPlaces(text, state) {
  return table(text).filter((r) => tidy(r.state) === state && tidy(r.race_id)).map((r) => ({ race: tidy(r.race_id), fips: tidy(r.fips), place: tidy(r.place).replace(/ County$/i, ""), kind: tidy(r.place_kind),
    a: tidy(r.candidate_a), partyA: tidy(r.party_a), votesA: int(r.votes_a), b: tidy(r.candidate_b), partyB: tidy(r.party_b), votesB: int(r.votes_b), other: int(r.votes_other), total: int(r.total_votes), finished: tidy(r.finished), note: tidy(r.count_note) }));
}
// The FEC's "current campaigns" file (webl): one line per candidate in this cycle's elections, two-year totals.
// Columns as the FEC documents them: 0 id, 1 name, 2 incumbent/challenger, 4 party, 5 receipts, 7 spent, 10 cash at
// the close, 16 debts, 18 state, 19 district, 27 the last day the reports cover (MM/DD/YYYY).
export function fecSummary(text) {
  const out = [];
  for (const line of String(text || "").split(/\r?\n/)) {
    const c = line.split("|"); if (c.length < 28 || !/^[HSP]\d[A-Z0-9]{7}$/.test(c[0])) continue;
    const m = c[27].match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    out.push({ id: c[0], name: tidy(c[1]), ici: c[2], party: tidy(c[4]), office: c[0][0], state: c[18], district: /^\d\d$/.test(c[19]) ? c[19] : "", receipts: Number(c[5]) || 0, spent: Number(c[7]) || 0, cash: Number(c[10]) || 0, debts: Number(c[16]) || 0, through: m ? `${m[3]}-${m[1]}-${m[2]}` : "" });
  }
  return out;
}

// ---- the Secretary of State's results-by-precinct spreadsheet ----
// One row for each precinct and contest, with up to ten names across it; a longer list of names runs on to
// another row. → { dates: the election days it names, precinctRows, rows: [{ etype, office, county, candidate, party, votes }] } added up by county
const dayOf = (v) => { const t = tidy(v); let m; return /^\d{4}-\d\d-\d\d/.test(t) ? t.slice(0, 10) : (m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/)) ? `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}` : /^\d{5}(\.\d+)?$/.test(t) ? excelDate(t) || "" : ""; };
export function stateFile(rows) {
  const head = (rows[0] || []).map((h) => tidy(h).toUpperCase()), c = (n) => head.indexOf(n);
  const ix = { county: c("COUNTY"), office: c("OFFICENAME"), etype: c("ELECTTYPE"), date: c("ELECTDATE") };
  if (ix.county < 0 || ix.office < 0 || c("RNAME1") < 0 || c("PVTALLY1") < 0) throw new Error("This is not the state’s results-by-precinct spreadsheet: it does not have that file’s columns (COUNTY, OFFICENAME, RNAME1, PVTALLY1).");
  const slots = []; for (let k = 1; k <= 60; k++) { const n = c(`RNAME${k}`); if (n < 0) break; slots.push([n, c(`PARTY${k}`), c(`PVTALLY${k}`)]); }
  const dates = new Set(), sum = new Map(); let precinctRows = 0;
  for (const r of rows.slice(1)) {
    const county = tidy(r[ix.county]), office = tidy(r[ix.office]); if (!county || !office) continue;
    precinctRows++;
    const d = ix.date >= 0 ? dayOf(r[ix.date]) : ""; if (d) dates.add(d);
    const etype = ix.etype >= 0 ? tidy(r[ix.etype]) : "";
    for (const [n, pt, v] of slots) {
      const cand = tidy(r[n]); if (!cand) continue;
      const key = [etype, office, county, cand].join("\u0001"), cur = sum.get(key) || { party: pt >= 0 ? tidy(r[pt]) : "", votes: 0 };
      cur.votes += int(r[v]); sum.set(key, cur);
    }
  }
  return { dates: [...dates].sort(), precinctRows, rows: [...sum].map(([k, v]) => { const [etype, office, county, candidate] = k.split("\u0001"); return { etype, office, county, candidate, party: v.party, votes: v.votes }; }) };
}

// ---- the state's reporting system page for one county ----
const PARTY_WORD = /^(Republican|Democratic|Democrat|Independent|Libertarian|Green|Constitution|Nonpartisan|Non-Partisan)$/i;
const MONTH_DAY = /^(January|February|March|April|May|June|July|August|September|October|November|December) \d{1,2}, \d{4}$/;
// → { county, date, printed, contests: [{ section, title, total, cands: [{ name, party, votes }] }] }
export function stateTotals(text) {
  const out = { county: "", date: "", printed: "", contests: [] };
  let section = "", title = [], cur = null, head = 0; // head: lines of a page heading still to come
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = tidy(raw); if (!line) continue;
    const top = line.match(/^State of Tennessee - (.+?) County$/i);
    if (top) { out.county ||= top[1]; head = 2; title = []; continue; }
    if (head === 2) { if (MONTH_DAY.test(line)) out.date ||= line; head = 1; continue; }
    if (head === 1) { section = line; head = 0; continue; }
    if (MONTH_DAY.test(line)) { out.printed = line; continue; } // the day the page was printed, at the foot of each page
    const total = line.match(/^Total Votes\s+([\d,]+)$/i);
    if (total) { if (cur) { cur.total = int(total[1]); out.contests.push(cur); } cur = null; title = []; continue; }
    const cand = line.match(/^(\d{1,3})\s+(.+?)\s+([\d,]+)$/);
    if (cand && (cur || title.length)) {
      if (!cur) cur = { section, title: title.join(" "), total: 0, cands: [] };
      const cut = cand[2].lastIndexOf(" - "), tail = cut > 0 ? cand[2].slice(cut + 3).trim() : "", hasParty = PARTY_WORD.test(tail);
      cur.cands.push({ name: hasParty ? cand[2].slice(0, cut).trim() : cand[2], party: hasParty ? tail : "", votes: int(cand[3]) });
      continue;
    }
    if (!cur) title.push(line);
  }
  return out;
}
// ---- the voting system's "Election Summary Report" ----
// → { county, date, printed, contests: [{ title, seats, total, cands: [{ name, party, votes }] }] }
export function emsSummary(text) {
  const out = { county: "", date: "", printed: "", contests: [] };
  let seats = null, cur = null;
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = tidy(raw); if (!line) continue;
    const where = line.match(/^(.+?) County, Tennessee$/i); if (where) { out.county ||= where[1]; continue; }
    const day = line.match(/Election Date: (\d{1,2}\/\d{1,2}\/\d{4})/); if (day) out.date ||= day[1];
    const stamp = line.match(/^(\d{1,2}\/\d{1,2}\/\d{4}) - \d/); if (stamp) out.printed ||= stamp[1];
    const vf = line.match(/^VOTE FOR (\d+)$/i); if (vf) { seats = Number(vf[1]); cur = null; continue; }
    const head = line.match(/^VOTES= ?([\d,]+)\s+(.+)$/i);
    if (head) { cur = { title: head[2], seats, total: int(head[1]), cands: [] }; out.contests.push(cur); seats = null; continue; }
    const row = line.match(/^((?:[\d,]+\s+)+)([\d,]+)\s+[\d.]+%\s+(.+)$/);
    if (row && cur) { const p = row[3].match(/^\(([A-Z]{1,3})\)\s+(.+)$/); cur.cands.push({ name: p ? p[2] : row[3], party: p ? p[1] : "", votes: int(row[2]) }); continue; }
    if (/^(Election Summary Report|End Of Report)/i.test(line)) cur = null;
  }
  return out;
}
// ---- the same system's page for each precinct: names numbered at the top, a "Totals:" row at the foot ----
export function precinctGrid(text) {
  const out = { county: "", date: "", printed: "", contests: [] };
  let section = "", title = [], names = [], head = 0, grid = false;
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = tidy(raw); if (!line) continue;
    const top = line.match(/^State of Tennessee - (.+?) County$/i);
    if (top) { out.county ||= top[1]; head = 2; title = []; names = []; grid = false; continue; }
    if (head === 2) { if (MONTH_DAY.test(line)) out.date ||= line; head = 1; continue; }
    if (head === 1) { section = line; head = 0; continue; }
    if (MONTH_DAY.test(line)) { out.printed = line; continue; }
    const totals = line.match(/^Totals:\s+([\d,\s]+)$/i);
    if (totals) {
      const votes = totals[1].trim().split(/\s+/).map(int), name = title[0] || "";
      if (names.length && votes.length === names.length && name) {
        const cands = names.map((n, i) => { const cut = n.text.lastIndexOf(" - "), tail = cut > 0 ? n.text.slice(cut + 3).trim() : "", hasParty = PARTY_WORD.test(tail); return { name: hasParty ? n.text.slice(0, cut).trim() : n.text, party: hasParty ? tail : "", votes: votes[i] }; });
        const last = out.contests[out.contests.length - 1];
        if (last && last.section === section && last.title === name && names[0].n === last.cands.length + 1) { last.cands.push(...cands); last.total += votes.reduce((a, v) => a + v, 0); } // a long list of names runs on to a second block
        else out.contests.push({ section, title: name, total: votes.reduce((a, v) => a + v, 0), cands });
      }
      title = []; names = []; grid = false; continue;
    }
    if (/^Precincts:/i.test(line)) { grid = true; continue; }
    if (grid) continue; // a precinct's row
    const cand = line.match(/^(\d{1,2})\. (.+)$/);
    if (cand) { names.push({ n: Number(cand[1]), text: cand[2] }); continue; }
    if (!names.length) title.push(line);
  }
  return out;
}
// ---- a "Cumulative Results Report": the contest and its seats on one line, then a row for each name ----
const SEATS_WORD = /^(.+?) - Vote for \w+(?:-\w+)? \((\d+)\)(\s+NO CANDIDATE QUALIFIED)?$/i;
export function cumulative(text) {
  const out = { county: "", date: "", printed: "", contests: [] };
  let cur = null;
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = tidy(raw); if (!line) continue;
    const where = line.match(/\bFOR ([A-Z .]+?) COUNTY\b/) || line.match(/^(.+?) County, Tennessee/i); if (where && !out.county) out.county = where[1].trim();
    const ran = line.match(/^Run Date\s+(\d{1,2}\/\d{1,2}\/\d{4})/i); if (ran) { out.printed ||= ran[1]; continue; }
    const head = line.match(SEATS_WORD);
    if (head) { cur = { title: head[1].replace(/ - General$/i, "").replace(/\b[A-Z]{2,}\b/g, (w) => (/^(I{2,3}|IV|VI{0,3})$/.test(w) ? w : w[0] + w.slice(1).toLowerCase())), seats: Number(head[2]), total: 0, cands: [], none: !!head[3] }; out.contests.push(cur); continue; }
    if (!cur) continue;
    const cast = line.match(/^Cast Votes:\s+(?:[\d,]+ [\d.]+% ){3}([\d,]+) [\d.]+%$/i);
    if (cast) { cur.total = int(cast[1]); cur = null; continue; }
    const row = line.match(/^(.+?)(?: (REP|DEM|IND|LIB|GRN|NON))? (?:[\d,]+ [\d.]+% ){3}([\d,]+) [\d.]+%$/);
    if (row && !/^Choice\b/i.test(row[1])) cur.cands.push({ name: row[1], party: row[2] || "", votes: int(row[3]) });
  }
  // the same contest printed twice is a pair of party primaries; this report does not say which is which
  const seen = new Map(); for (const c of out.contests) seen.set(c.title, (seen.get(c.title) || 0) + 1);
  const nth = new Map(); for (const c of out.contests) if (seen.get(c.title) > 1) { nth.set(c.title, (nth.get(c.title) || 0) + 1); c.section = `Party primary, the report’s ${nth.get(c.title) === 1 ? "first" : "second"} listing`; }
  return out;
}
// ---- a web page with a table for each contest: its name in the caption, a "Total Votes" column ----
const untag = (h) => tidy(String(h || "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#0?39;|&rsquo;|&apos;/g, "’").replace(/&quot;/g, '"'));
const properName = (s) => (s === s.toUpperCase() ? s.toLowerCase().replace(/(^|[\s\-.'’"(])([a-z])/g, (m, a, b) => a + b.toUpperCase()).replace(/\b(Ii|Iii|Iv)\b/g, (m) => m.toUpperCase()) : s);
export function tables(html) {
  const out = { county: "", date: "", printed: "", contests: [] }, page = String(html || "");
  const where = untag((page.match(/<title>([\s\S]*?)<\/title>/i) || [])[1]).match(/for (.+?) County/i); if (where) out.county = where[1];
  const stamp = untag(page).match(/Last updated:?\s*([A-Z][a-z]+ \d{1,2}, \d{4})/); if (stamp) out.printed = stamp[1];
  for (const t of page.matchAll(/<table\b[\s\S]*?<\/table>/gi)) {
    const title = untag((t[0].match(/<caption\b[^>]*>([\s\S]*?)<\/caption>/i) || [])[1]); if (!title) continue;
    const heads = [...t[0].matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/gi)].map((m) => untag(m[1]).toLowerCase()), at = heads.findIndex((h) => /^total/.test(h)); if (at < 1) continue;
    const party = title.match(/\s*\(([RD])\)$/), c = { section: party ? (party[1] === "R" ? "Republican Primary" : "Democratic Primary") : "", title: party ? title.slice(0, party.index) : title, total: 0, cands: [] };
    for (const r of t[0].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
      const cells = [...r[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => untag(m[1])); if (cells.length <= at || !cells[0]) continue;
      const who = cells[0].match(/^(.*?)\s*\(([A-Z])\)$/);
      c.cands.push({ name: properName(who ? who[1] : cells[0]), party: who ? who[2] : "", votes: int(cells[at]) });
    }
    c.total = c.cands.reduce((a, x) => a + x.votes, 0);
    if (c.cands.length) out.contests.push(c);
  }
  return out;
}
export const READERS = { state: stateTotals, grid: precinctGrid, ems: emsSummary, cumulative, tables };
// What a report says of its own standing: its words, and whether they mean the count is final.
export function standing(text, title = "") {
  const t = `${title}\n${String(text || "").slice(0, 20000)}`;
  const un = t.match(/\bunofficial\b(?: (?:final )?(?:results?|returns|count))?/i); if (un) return { says: tidy(un[0]), certified: false };
  const ok = t.match(/\bcertification of election results\b|\(certified\)|\bcertified (?:results?|returns|count)\b|\bofficial (?:final )?results?\b/i);
  return ok ? { says: tidy(ok[0]), certified: true } : { says: "", certified: null };
}
// offices that fill one seat wherever they are elected, for a report that does not print "vote for one"
export const ONE_SEAT = /^(Governor$|County (Mayor|Executive|Trustee|Clerk|Attorney)|Mayor\b|Sheriff|Trustee|Circuit Court Clerk|Criminal Court Clerk|Juvenile Court (Judge|Clerk)|General Sessions (Court )?(Judge|Clerk)|Register of Deeds|Assessor of Property|Property Assessor|Road Superintendent|Highway Superintendent|Superintendent of (Roads|Highways)|Clerk and Master|City Judge|Municipal Judge|District Attorney|Public Defender)/i;
// contests the state's own count already covers: these are left to it
const STATE_SECTION = /^(Republican Primary|Democratic Primary|State General|Judicial Retention|General)$/i;
const STATE_OFFICE = /^((United States|U\.? ?S\.?) (Senate|House)|Tennessee (Senate|House)|Constitutional Amendment|State Exec(utive)? Committee|Supreme Court|Court of (Criminal )?Appeals|Judicial Retention|(Circuit|Criminal) Court Judge|Circuit and Chancery|Chancellor|Chancery Court Judge|District Attorney|Public Defender)/i;

// =====================================================================================
//  Who is who: a name on a ballot against a name on a campaign account
// =====================================================================================
const SUFFIX = new Set(["JR", "SR", "II", "III", "IV", "V"]), TITLE = new Set(["DR", "MR", "MRS", "MS", "REV", "HON", "JUDGE", "SEN", "REP"]);
const NICKS = ["WILLIAM BILL BILLY WILL", "ROBERT BOB BOBBY ROB", "JAMES JIM JIMMY", "CHARLES CHUCK CHARLIE", "RICHARD RICK DICK RICH", "MICHAEL MIKE", "TIMOTHY TIM", "THOMAS TOM TOMMY", "JOSEPH JOE JOEY", "DANIEL DAN DANNY", "MATTHEW MATT", "STEPHEN STEVEN STEVE",
  "ANDREW ANDY DREW", "EDWARD ED EDDIE", "CHRISTOPHER CHRIS", "BENJAMIN BEN", "SAMUEL SAM", "GREGORY GREG", "JEFFREY JEFF", "RONALD RON", "DONALD DON", "KENNETH KEN KENNY", "LAWRENCE LARRY", "GERALD JERRY", "ELIZABETH LIZ BETH BETSY", "KATHERINE KATHRYN CATHERINE KATHY CATHY KATE KATIE",
  "DEBORAH DEBRA DEBBIE DEB", "SUSAN SUE SUZANNE", "REBECCA BECKY", "CYNTHIA CINDY", "VICTORIA VICKY VICKI", "NICHOLAS NICK", "ANTHONY TONY", "ALEXANDER ALEX", "ZACHARY ZACH ZACK ZAC", "JOSHUA JOSH", "JACOB JAKE", "GABRIEL GABE", "PETER PETE", "JOHN JOHNNY JACK", "JONATHAN JON",
  "PATRICK PAT", "PATRICIA PAT PATTY TRICIA", "DAVID DAVE", "DOUGLAS DOUG", "PHILIP PHILLIP PHIL", "RAYMOND RAY", "RANDALL RANDY", "FREDERICK FRED", "HENRY HANK", "FRANCIS FRANK", "WALTER WALT", "NATHAN NATHANIEL NATE", "MARGARET PEGGY MAGGIE MEG", "JENNIFER JEN JENNY", "PAMELA PAM",
  "BARBARA BARB", "CHRISTINE CHRISTINA TINA", "SANDRA SANDY", "TERESA THERESA TERRI", "JUDITH JUDY", "KIMBERLY KIM", "ABIGAIL ABBY", "VINCENT VINCE", "CURTIS CURT", "CLIFFORD CLIFF", "STANLEY STAN", "RUSSELL RUSS RUSTY", "BRADLEY BRAD", "ALBERT AL", "ALAN ALLEN ALLAN AL", "EUGENE GENE",
  "WESLEY WES", "LUCAS LUKE", "MITCHELL MITCH", "THEODORE TED THEO", "EMMANUEL MANNY", "ROBERTO BETO", "LEONARD LEN LENNY", "ARTHUR ART", "HAROLD HAL", "ALEXANDRA ALEX ALEXA", "SAMANTHA SAM", "JOSEPHINE JOSIE JO", "CHRISTIAN CHRIS", "CHRISTINE CHRIS", "MICHAEL MICKEY", "JAMES JAMIE", "DOMINIC DOM", "RAFAEL RAFA", "MAXWELL MAX", "JEFFERSON JEFF", "CLAYTON CLAY", "WILLIAM LIAM", "MARGARET MARGE PEG", "ELEANOR ELLIE", "VALERIE VAL", "GWENDOLYN GWEN", "MELISSA MISSY", "AUGUST GUS AUGUSTUS", "THADDEUS THAD", "CORNELIUS NEIL", "ULYSSES LES"].map((l) => new Set(l.split(" ")));
const sameGiven = (a, b) => a === b || NICKS.some((s) => s.has(a) && s.has(b));
// a name as written anywhere → its words: "ORR, JR., LEE", "Lee Q Orr Jr" and "Carla “Cee” Stone" all read
export function person(raw) {
  let s = String(raw ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/[‘’`]/g, "'"); // "Sánchez" and "SANCHEZ" are one name
  const nick = [];
  s = s.replace(/["“”(]([^"“”()]{1,24})["“”)]/g, (_, n) => { nick.push(...n.replace(/[^A-Z ]/g, "").split(" ").filter(Boolean)); return " "; });
  const words = (t) => t.replace(/[.']/g, "").replace(/[^A-Z,]+/g, " ").trim().split(/[ ,]+/).filter((w) => w && !TITLE.has(w));
  const parts = s.split(",").map((p) => words(p)).filter((p) => p.length);
  const named = (p) => p.filter((w) => !SUFFIX.has(w));
  let given = [], last = [];
  if (parts.length > 1 && named(parts.slice(1).flat()).length) { last = named(parts[0]); given = named(parts.slice(1).flat()); } // "LAST, FIRST MIDDLE"
  else { const all = named(parts.flat()); last = all.slice(-1); given = all.slice(0, -1); }                                      // "First Middle Last", a suffix after a comma or not
  return { first: given[0] || "", given, nick, last, all: new Set([...given, ...last]) };
}
// How alike two names are, and why not more:
//   3  the same person by name
//   2  the family name, and a first name that could well be the same (an initial, a short form, the two halves written the other way round)
//   1  the family name only: enough only where the seat is the same and nobody else there carries the name
export function nameMatch(a, b) {
  const x = typeof a === "string" ? person(a) : a, y = typeof b === "string" ? person(b) : b, no = { level: 0, why: "" };
  if (!x.last.length || !y.last.length) return no;
  const tail = (p) => p.last[p.last.length - 1], within = (p, q) => p.last.every((w) => q.all.has(w)) && p.last.includes(tail(q));
  if (!(tail(x) === tail(y) || within(x, y) || within(y, x))) {
    if (x.given.includes(tail(y)) && y.given.includes(tail(x))) return { level: 2, why: "the name on file is written the other way round" };
    const inside = (p, q) => p.all.size >= 2 && [...p.all].every((w) => q.all.has(w)) && sameGiven(p.given[0] || "", q.given[0] || "");
    return inside(x, y) || inside(y, x) ? { level: 2, why: "the name on file is written differently" } : no;
  }
  // a family name of two words in one spelling may sit among the given names of the other ("Pat Van Fox", "VAN FOX, PAT")
  const gx = x.given.filter((w) => !y.last.includes(w)), gy = y.given.filter((w) => !x.last.includes(w)), fx = gx[0] || "", fy = gy[0] || "", part = { level: 2, why: "only part of the name is the same" };
  if (!fx || !fy) return part;
  if (sameGiven(fx, fy) || x.nick.some((n) => sameGiven(n, fy)) || y.nick.some((n) => sameGiven(n, fx))) return { level: 3, why: "" };
  // one goes by a middle name: "Jon Rivers" on the ballot, "RIVERS, T. JONATHAN" on the account
  const full = (w) => w.length > 1;
  if ((full(fx) && gy.slice(1).some((w) => full(w) && sameGiven(fx, w))) || (full(fy) && gx.slice(1).some((w) => full(w) && sameGiven(fy, w)))) return { level: 3, why: "" };
  if (fx.length === 1 || fy.length === 1) { // an initial: sure only when a second given name agrees too ("R. Tyler Fox", "FOX, ROBERT TYLER")
    if (fx[0] !== fy[0]) return { level: 1, why: "the first name on file is different" };
    return gx.slice(1).some((w) => full(w) && gy.slice(1).includes(w)) ? { level: 3, why: "" } : part;
  }
  let same = 0; while (same < fx.length && same < fy.length && fx[same] === fy[same]) same++;
  return same >= 3 ? part : { level: 1, why: "the first name on file is different" }; // "Marty" and "Martin", "Suzie" and "Suzanne"
}
// 3 the same person by name, 2 the family name and a first name that could be the same, 0 not
export const sameName = (a, b) => { const m = nameMatch(a, b); return m.level >= 2 ? m.level : 0; };
const major = (p) => (/^R(EP|$)/i.test(tidy(p)) || /^republican/i.test(p || "") ? "R" : /^D(EM|FL|$)/i.test(tidy(p)) || /^democrat/i.test(p || "") ? "D" : "");
export const partyLetter = (p) => major(p) || (/^I(ND|$)/i.test(tidy(p)) || /^independent/i.test(p || "") ? "I" : /^L(IB|$)/i.test(tidy(p)) || /^libertarian/i.test(p || "") ? "L" : /^G(RE|$)/i.test(tidy(p)) || /^green/i.test(p || "") ? "G" : tidy(p) ? "O" : "");
// Each name on the ballot against the accounts that could be theirs, each account used once.
//   ballot [{ name, party }]   pool [{ name, party, key, weight, far }]  → Map(ballot index → { key, how: "sure" | "possible", why })
// "sure" needs the whole name and no clash of the two big parties; anything less is "possible", and says why.
// seat: the pool is one seat exactly (a federal race), so a family name nobody else there carries is enough for "possible".
export function pair(ballot, pool, { seat = false } = {}) {
  const found = [], people = ballot.map((b) => (isWriteIn(b.name) ? null : person(b.name))), accounts = pool.map((p) => person(p.name));
  const tail = (p) => p.last[p.last.length - 1] || "", count = (list, t) => list.filter((p) => p && tail(p) === t).length, near = accounts.filter((_, i) => !pool[i].far);
  ballot.forEach((b, i) => {
    const pb = people[i]; if (!pb) return;
    pool.forEach((p, j) => {
      const m = nameMatch(pb, accounts[j]); if (!m.level) return;
      const clash = major(b.party) && major(p.party) && major(b.party) !== major(p.party);
      if (p.far && m.level < 3) return; // part of a name, on an account for another seat: not worth showing
      if (m.level === 1 && (!seat || clash || count(people, tail(pb)) !== 1 || count(near, tail(pb)) !== 1)) return;
      found.push({ i, p, score: (m.level === 3 && !clash ? 3 : m.level === 1 ? 1 : 2) + (p.far ? -1.5 : 0), why: p.far ? p.far : clash ? "the party on file is different" : m.why });
    });
  });
  found.sort((x, y) => y.score - x.score || (y.p.weight || 0) - (x.p.weight || 0));
  const out = new Map(), used = new Set();
  for (const f of found) { if (out.has(f.i) || used.has(f.p.key)) continue; out.set(f.i, { key: f.p.key, how: f.score >= 3 ? "sure" : "possible", why: f.why }); used.add(f.p.key); }
  return out;
}

// =====================================================================================
//  One race, ready to show
// =====================================================================================
const pct = (n, of) => (of > 0 ? Math.round((n / of) * 10000) / 100 : null);
const sosRaceId = (office) => { const o = tidy(office); let m; return /^United States Senate$/i.test(o) ? "SEN-TN" : (m = o.match(/^United States House of Representatives District (\d+)$/i)) ? `TN-${m[1].padStart(2, "0")}` : /^Governor$/i.test(o) ? "GOV-TN" : ""; };
const sosOffice = (race) => (race === "SEN-TN" ? "United States Senate" : race === "GOV-TN" ? "Governor" : /^TN-\d\d$/.test(race) ? `United States House of Representatives District ${Number(race.slice(3))}` : "");
// what to say beside a race so that no figure misleads
export function cautions(race, { redrawn = false } = {}) {
  const out = [], real = race.cands.filter((c) => !isWriteIn(c.name)), top = race.cands.find((c) => c.won), st = RANKED[race.state];
  if (race.reason) out.push(`Not decided yet: ${race.reason}.`);
  if (race.seats > 1) out.push(`This contest fills ${race.seats} seats, so each voter could mark ${race.seats} names: a share here is a share of votes, not of voters.`);
  if (real.length === 1 && !race.total) out.push("No votes are reported for this race: the one candidate was unopposed.");
  else if (real.length === 1) out.push("Only one candidate was on the ballot, so the vote share says nothing about support.");
  if (st && real.length > 2) out.push(top && top.share != null && top.share < 50 ? `${st} counts this race by ranked choice. These are first choices; the winner was decided in a later round, which this file does not carry.` : `${st} counts this race by ranked choice. These are first choices.`);
  if (redrawn) out.push("This state’s district lines were redrawn for 2026. The map shows the 2026 lines, and a district’s number may now cover different places than before.");
  return out;
}

export function registerResults(app, { db, settingGet, settingSet, rollup = null, counties = {}, dataDir = "", express = null, fetcher = fetch, toText = null, gapMs = Number(process.env.RESULTS_GAP_MS || 1500), background = true, now = Date.now, docs = COUNTY_DOCS,
  least = { races: 400, places: 95, campaigns: 1000 } }) { // a file shorter than this came back cut off: what is on file is kept
  db.exec(`
    CREATE TABLE IF NOT EXISTS el_race (election TEXT NOT NULL, race TEXT NOT NULL, state TEXT, office TEXT, title TEXT, status TEXT, reason TEXT, seats INTEGER, total INTEGER,
      source TEXT, source_url TEXT, source_read TEXT, count_updated TEXT, page_url TEXT, fetched_at INTEGER NOT NULL, PRIMARY KEY (election, race));
    CREATE TABLE IF NOT EXISTS el_cand (election TEXT NOT NULL, race TEXT NOT NULL, pos INTEGER NOT NULL, name TEXT NOT NULL, party TEXT, votes INTEGER, share REAL, won INTEGER, PRIMARY KEY (election, race, pos));
    CREATE TABLE IF NOT EXISTS el_place (election TEXT NOT NULL, race TEXT NOT NULL, fips TEXT NOT NULL, place TEXT, kind TEXT, a TEXT, party_a TEXT, votes_a INTEGER, b TEXT, party_b TEXT, votes_b INTEGER, other INTEGER, total INTEGER, finished TEXT, note TEXT, PRIMARY KEY (election, race, fips));
    CREATE TABLE IF NOT EXISTS el_county_doc (election TEXT NOT NULL, county TEXT NOT NULL, url TEXT NOT NULL, title TEXT, page TEXT, layout TEXT, printed TEXT, says TEXT, mark TEXT, contests TEXT, read_at INTEGER, error TEXT, mark_ok INTEGER, PRIMARY KEY (election, county, url));
    CREATE TABLE IF NOT EXISTS fec_summary (cycle TEXT NOT NULL, cand_id TEXT NOT NULL, name TEXT, party TEXT, ici TEXT, office TEXT, state TEXT, district TEXT, receipts REAL, spent REAL, cash REAL, debts REAL, through TEXT, fetched_at INTEGER NOT NULL, PRIMARY KEY (cycle, cand_id));
    CREATE INDEX IF NOT EXISTS idx_fec_summary_seat ON fec_summary(cycle, office, state, district);`);
  const fail = (res, code, message) => res.status(code).json({ error: { message } }), qstr = (v) => (typeof v === "string" ? v.trim() : "");
  const has = (t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
  const get = (k, d) => { try { const v = JSON.parse(settingGet(k) || "null"); return v ?? d; } catch { return d; } }, put = (k, v) => settingSet(k, JSON.stringify(v));
  const tx = (fn) => { db.exec("BEGIN"); try { const r = fn(); db.exec("COMMIT"); return r; } catch (e) { try { db.exec("ROLLBACK"); } catch { /* closed */ } throw e; } };
  const state = { running: false, what: "", errors: [], notes: [] };
  const gap = () => (gapMs > 0 ? sleep(gapMs) : null);
  const NAMES = Object.values(counties), fipsOf = new Map(Object.entries(counties).map(([f, n]) => [n.toLowerCase(), f]));
  const countyName = (v) => NAMES.find((n) => n.toLowerCase() === tidy(v).replace(/ county$/i, "").toLowerCase()) || "";
  const linesDir = dataDir ? path.join(dataDir, "districts120") : "";

  async function page(url, { binary = false, method = "GET" } = {}) {
    const r = await fetcher(url, { method, headers: { "user-agent": UA, accept: "*/*" }, signal: AbortSignal.timeout(120_000) });
    if (!r.ok) throw new Error(`${new URL(url).host} → HTTP ${r.status}`);
    return method === "HEAD" ? r : binary ? Buffer.from(await r.arrayBuffer()) : r.text();
  }
  const pdfText = toText || (async (buf) => {
    const file = path.join(os.tmpdir(), `fec-results-${process.pid}-${Math.round(now())}.pdf`);
    fs.writeFileSync(file, buf);
    try { return (await run("pdftotext", ["-layout", file, "-"], { timeout: 120_000, maxBuffer: 64 * 1024 * 1024 })).stdout; } finally { try { fs.unlinkSync(file); } catch { /* gone */ } }
  });

  // ---- which elections there are ----
  // A federal general election is known by its year. Tennessee's are whichever the Election results page has
  // read into tn_result, so one read there later shows up here without a change to this file.
  const KNOWN = new Map(ELECTIONS.map((e) => [e.id, e]));
  const dayName = (id) => new Date(`${id}T12:00:00Z`).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
  const elOf = (id) => { const y = Number(id.slice(0, 4)); return KNOWN.get(id) || { id, sos: id.replace(/-/g, ""), name: dayName(id), what: id === generalDay(y) ? "general election" : "election", cycle: String(y + (y % 2)) }; };
  const isGeneral = (el) => el.id === generalDay(Number(el.id.slice(0, 4)));
  const tnElections = () => { const ids = new Set(has("tn_result") ? db.prepare("SELECT DISTINCT election e FROM tn_result").all().map((r) => `${r.e.slice(0, 4)}-${r.e.slice(4, 6)}-${r.e.slice(6, 8)}`).filter((id) => /^\d{4}-\d\d-\d\d$/.test(id)) : []); for (const e of ELECTIONS) ids.add(e.id); return [...ids].sort().reverse().map(elOf); };
  const yearNow = () => { const y = new Date(now()).getUTCFullYear(); return y + (y % 2); };
  const raceYears = () => db.prepare("SELECT DISTINCT substr(election, 1, 4) y FROM el_race ORDER BY y DESC").all().map((r) => r.y);

  // ---- what is kept ----
  function storeRaces(GENERAL, races) {
    const putRace = db.prepare("INSERT OR REPLACE INTO el_race VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"), putCand = db.prepare("INSERT INTO el_cand VALUES (?, ?, ?, ?, ?, ?, ?, ?)"), drop = db.prepare("DELETE FROM el_cand WHERE election = ? AND race = ?"), t = Math.round(now());
    tx(() => { for (const r of races.values()) {
      putRace.run(GENERAL, r.race, r.state, r.office, r.title, r.status, r.reason, r.seats, r.total, r.source, r.sourceUrl, r.sourceRead, r.countUpdated, r.pageUrl, t);
      drop.run(GENERAL, r.race);
      r.cands.forEach((c, i) => putCand.run(GENERAL, r.race, i, c.name, c.party, c.votes, c.share, c.won ? 1 : 0));
    } });
  }
  function storePlaces(GENERAL, rows) {
    const ins = db.prepare("INSERT OR REPLACE INTO el_place VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
    tx(() => { db.prepare("DELETE FROM el_place WHERE election = ?").run(GENERAL); for (const p of rows) ins.run(GENERAL, p.race, p.fips, p.place, p.kind, p.a, p.partyA, p.votesA, p.b, p.partyB, p.votesB, p.other, p.total, p.finished, p.note); });
  }
  function storeSummary(cycle, rows) {
    const ins = db.prepare("INSERT OR REPLACE INTO fec_summary VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"), t = Math.round(now());
    tx(() => { db.prepare("DELETE FROM fec_summary WHERE cycle = ?").run(String(cycle)); for (const r of rows) ins.run(String(cycle), r.id, r.name, r.party, r.ici, r.office, r.state, r.district, r.receipts, r.spent, r.cash, r.debts, r.through, t); });
  }
  const raceOf = (election, id) => {
    const r = db.prepare("SELECT * FROM el_race WHERE election = ? AND race = ?").get(election, id); if (!r) return null;
    return { race: r.race, state: r.state, office: r.office, title: r.title, status: r.status, reason: r.reason || "", seats: r.seats || 1, total: r.total || 0, source: r.source, sourceUrl: r.source_url, sourceRead: r.source_read, countUpdated: r.count_updated, pageUrl: r.page_url, readAt: r.fetched_at,
      cands: db.prepare("SELECT name, party, votes, share, won FROM el_cand WHERE election = ? AND race = ? ORDER BY pos").all(election, id).map((c) => ({ ...c, won: !!c.won })) };
  };
  // Tennessee's own count of a race, added up over its counties (tn_result is kept by the Election results page)
  // the state's files the reader has uploaded: { "20261103": { at, name, races, rows, counties, votes } }
  const uploads = () => { const v = get("tnResultFiles", {}); return v && typeof v === "object" ? v : {}; };
  const sosRows = (election, office) => (has("tn_result") ? db.prepare("SELECT candidate name, MAX(party) party, SUM(votes) votes, COUNT(DISTINCT county) counties FROM tn_result WHERE election = ? AND etype NOT LIKE '%Primary%' AND etype != 'Judicial Retention' AND office = ? GROUP BY candidate ORDER BY votes DESC").all(election, office) : []);
  function sosRace(el, id) {
    const office = sosOffice(id), rows = office ? sosRows(el.sos, office) : [];
    if (!rows.length) return null;
    const total = rows.reduce((a, r) => a + r.votes, 0);
    return { race: id, state: "TN", office: id.startsWith("SEN") ? "Senate" : id.startsWith("GOV") ? "Governor" : "House", title: office, status: "final", reason: "", seats: 1, total, source: "Tennessee Secretary of State", sourceUrl: SOS_PAGE, official: true, readAt: uploads()[el.sos]?.at || null, counties: Math.max(...rows.map((r) => r.counties)),
      cands: rows.map((r, i) => ({ name: r.name, party: partyLetter(r.party), votes: r.votes, share: pct(r.votes, total), won: i === 0 && r.votes > 0 && r.votes > (rows[1]?.votes ?? -1) })) };
  }
  // the race as shown: the state's own count where it is on file, else Call the Map's; with what the other says when they differ
  function bestRace(el, id) {
    const ctm = raceOf(el.id, id), own = /(^|-)TN(-|$)/.test(id) ? sosRace(el, id) : null;
    if (!own) return ctm ? { ...ctm, official: false, credit: ctm.source === "civicAPI" ? ["ctm", "civic"] : ["ctm"] } : null;
    let differs = null;
    if (ctm) {
      const worst = own.cands.map((c) => { const o = ctm.cands.find((x) => sameName(x.name, c.name) === 3); return o ? { name: c.name, by: Math.abs(o.votes - c.votes), theirs: o.votes } : null; }).filter(Boolean).sort((a, b) => b.by - a.by)[0];
      if (worst?.by > 0) differs = { ...worst, source: ctm.source, status: ctm.status };
    }
    return { ...own, credit: [], differs };
  }
  const statusOf = (r) => (r.official ? { certified: true, label: "Certified", detail: "official results from the Tennessee Secretary of State" }
    : r.status === "final" ? { certified: true, label: "Certified", detail: "the state has certified this count" }
      : r.status === "called" ? { certified: false, label: "Unofficial", detail: "called by Call the Map; the state had not certified this count when it was read" }
        : { certified: false, label: "Unofficial", detail: "still being counted" });
  const redrawn = () => get("resultsRedrawn", {});

  // ---- money: what each candidate reported for the cycle ----
  const seatPool = (cycle, office, st, district) => db.prepare(`SELECT cand_id id, name, party, ici, district, receipts, spent, cash, through FROM fec_summary WHERE cycle = ? AND office = ? AND state = ?${office === "H" ? " AND district = ?" : ""}`).all(...[String(cycle), office, st, ...(office === "H" ? [district] : [])]);
  // the same person registered twice with the same figures is one campaign, counted once
  const oncePer = (rows) => { const seen = new Map(); for (const r of [...rows].sort((a, b) => b.receipts - a.receipts)) { const k = r.receipts > 0 ? `${person(r.name).last.join(" ")}|${r.receipts}` : r.id; if (!seen.has(k)) seen.set(k, r); } return [...seen.values()]; };
  function fedMoney(cycle, office, st, district, ballot) {
    const pool = oncePer(seatPool(cycle, office, st, district)), elsewhere = office === "H" ? oncePer(db.prepare("SELECT cand_id id, name, party, ici, district, receipts, spent, cash, through FROM fec_summary WHERE cycle = ? AND office = 'H' AND state = ? AND district != ?").all(String(cycle), st, district)) : [];
    const all = [...pool.map((p) => ({ ...p, key: p.id, weight: p.receipts })), ...elsewhere.map((p) => ({ ...p, key: p.id, weight: p.receipts, far: `registered with the FEC in district ${p.district || "?"}` }))];
    const hit = pair(ballot, all, { seat: true }), by = new Map(all.map((p) => [p.key, p]));
    return { pool, hit, by };
  }

  // ---- one federal race, for the Federal races page ----
  function fedRace({ office, st, district, cycle }) {
    const el = elOf(generalDay(Number(cycle))), years = raceYears();
    const id = office === "S" ? `SEN-${st}` : `${st}-${district === "00" ? "AL" : district}`;
    const base = { office, state: st, district: office === "H" ? district : "", cycle: String(cycle), race: id };
    const r = Number(cycle) % 2 === 0 ? bestRace(el, id) : null;
    if (!r && !years.length) return { ...base, none: "No results yet: the results files have not been read. They are read in the background; try again in a few minutes." };
    if (!r && !years.includes(String(cycle))) return { ...base, none: `No election results are kept for ${cycle}. Results on file: the general election${years.length === 1 ? "" : "s"} of ${years.join(", ")}.` };
    if (!r) return { ...base, election: el.id, none: `No results yet for this race in the ${el.name} election.` };
    const m = fedMoney(cycle, office, st, office === "H" ? district : "", r.cands), raised = m.pool.reduce((a, p) => a + Math.max(0, p.receipts), 0), through = m.pool.map((p) => p.through).filter(Boolean).sort().pop() || "";
    const used = new Set(), rows = r.cands.map((c, i) => {
      const h = m.hit.get(i), f = h ? m.by.get(h.key) : null; if (f) used.add(f.id);
      const inSeat = f && !f.far;
      return { name: c.name, party: c.party, votes: c.votes, voteShare: r.total > 0 ? c.share ?? pct(c.votes, r.total) : null, won: !!c.won && !r.reason, onBallot: true, writeIn: isWriteIn(c.name),
        fec: f ? { id: f.id, name: f.name, party: f.party, match: h.how, why: h.why, incumbent: f.ici === "I" } : null,
        raised: f ? f.receipts : null, moneyShare: inSeat && raised > 0 ? pct(Math.max(0, f.receipts), raised) : null, through: f?.through || "" };
    });
    for (const p of m.pool) if (!used.has(p.id) && p.receipts > 0) rows.push({ name: p.name, party: partyLetter(p.party), votes: null, voteShare: null, won: false, onBallot: false, writeIn: false, fec: { id: p.id, name: p.name, party: p.party, match: "sure", why: "", incumbent: p.ici === "I" }, raised: p.receipts, moneyShare: pct(p.receipts, raised), through: p.through });
    const y = Number(cycle), s = statusOf(r);
    return { ...base, election: el.id, electionName: `${el.name} ${el.what}`, title: r.title, status: r.status, ...s, seats: r.seats, totalVotes: r.total, reason: r.reason,
      source: { name: r.source, url: r.sourceUrl || "", page: r.pageUrl || "", read: r.sourceRead || "", updated: r.countUpdated || "", readAt: r.readAt || null, credit: (r.credit || []).map((k) => CREDIT[k]) },
      differs: r.differs || null, notes: cautions(r, { redrawn: office === "H" && Number(cycle) >= 2026 && !!redrawn()[st] }), rows,
      money: { cycle: String(cycle), period: `${y - 1}–${y}`, span: "two-year", through, total: Math.round(raised * 100) / 100, candidates: m.pool.filter((p) => p.receipts > 0).length, onFile: m.pool.length > 0 || !!db.prepare("SELECT 1 FROM fec_summary WHERE cycle = ? LIMIT 1").get(String(cycle)),
        source: "FEC, summary of current campaigns", url: "https://www.fec.gov/data/browse-data/?tab=bulk-data", senate: office === "S" } };
  }
  app.get("/api/results/race", (req, res) => {
    const office = qstr(req.query.office).toUpperCase(), st = qstr(req.query.state).toUpperCase(), district = qstr(req.query.district), cycle = qstr(req.query.cycle);
    if (!["H", "S"].includes(office)) return fail(res, 400, "office must be H or S.");
    if (!STATE_FIPS[st]) return fail(res, 400, "state must be a two-letter state code.");
    if (office === "H" && !/^\d\d$/.test(district)) return fail(res, 400, "district must be two digits.");
    if (!/^(19|20)\d\d$/.test(cycle)) return fail(res, 400, "cycle must be a year.");
    res.json(fedRace({ office, st, district, cycle }));
  });
  // who won each seat, for colouring a map: the Senate by state, or one state's House districts
  app.get("/api/results/winners", (req, res) => {
    const office = qstr(req.query.office).toUpperCase(), st = qstr(req.query.state).toUpperCase(), cycle = qstr(req.query.cycle);
    if (!/^(19|20)\d\d$/.test(cycle) || Number(cycle) % 2) return res.json({ cycle, seats: {}, none: true });
    const el = elOf(generalDay(Number(cycle)));
    const ids = new Set(office === "S" ? db.prepare("SELECT race FROM el_race WHERE election = ? AND office = 'Senate'").all(el.id).map((r) => r.race) : STATE_FIPS[st] ? db.prepare("SELECT race FROM el_race WHERE election = ? AND office = 'House' AND state = ?").all(el.id, st).map((r) => r.race) : []);
    // Tennessee's own count may hold an election that Call the Map's files do not
    if (has("tn_result") && (office === "S" || st === "TN")) for (const o of db.prepare("SELECT DISTINCT office FROM tn_result WHERE election = ? AND etype NOT LIKE '%Primary%' AND office LIKE 'United States%'").all(el.sos)) { const id = sosRaceId(o.office); if (id && id.startsWith("SEN") === (office === "S")) ids.add(id); }
    if (!ids.size) return res.json({ cycle, seats: {}, none: true });
    const seats = {}, newLines = Number(cycle) >= 2026;
    for (const id of ids) {
      const r = bestRace(el, id), w = r && !r.reason ? r.cands.find((c) => c.won) : null, key = office === "S" ? id.slice(4) : id.slice(3) === "AL" ? "00" : id.slice(3);
      seats[key] = r ? { name: w?.name || "", party: w?.party || "", share: w && r.total ? w.share ?? pct(w.votes, r.total) : null, ...statusOf(r), open: !w } : null;
    }
    res.json({ cycle, office, state: office === "S" ? "" : st, election: el.id, seats, redrawn: office === "H" && newLines ? !!redrawn()[st] : false, lines: office === "H" && newLines && linesDir && fs.existsSync(path.join(linesDir, `${STATE_FIPS[st]}.json`)) ? 120 : 119 });
  });

  // =====================================================================================
  //  Tennessee, county by county
  // =====================================================================================
  const groupOf = (title, section = "") => (/^United States/i.test(title) ? "federal" : /^Constitutional Amendment|referendum|charter|ordinance|\bquestion\b/i.test(title) ? "measure" : /city|town|municipal/i.test(`${section} ${title}`) ? "city"
    : /^(Governor|Tennessee (Senate|House)|State Executive)/i.test(title) ? "state" : /(Supreme Court|Court of (Criminal )?Appeals|Chancellor|Circuit|Criminal Court|District Attorney|Public Defender)/i.test(title) && !/clerk/i.test(title) ? "courts" : section ? "county" : "state");
  const ORDER = ["federal", "state", "measure", "courts", "county", "city"];
  // money for state candidates: the Registry's accounts for the year, by office and district
  function stateMoney(cycle, title, ballot) {
    if (!has("tn_entity")) return new Map();
    const t = tidy(title), m = t.match(/^Tennessee (Senate|House of Representatives) District (\d+)/i), court = [[/Circuit/i, "circuit court"], [/Criminal Court/i, "criminal court"], [/Chancellor|Chancery/i, "chancery court"], [/District Attorney/i, "district attorney"], [/Public Defender/i, "public defender"]].find(([re]) => re.test(t));
    const want = m ? { office: m[1].toLowerCase().startsWith("senate") ? "senate" : "house of representatives", district: m[2].padStart(2, "0") } : /^Governor$/i.test(t) ? { office: "governor", district: "" } : court && !/clerk/i.test(t) ? { office: court[1], district: "" } : null;
    if (!want) return new Map(); // a party office or a question: no campaign account goes with it
    const pool = db.prepare("SELECT tn_id id, name, party, office, district FROM tn_entity WHERE kind = 'candidate' AND year = ?").all(String(cycle)).map((e) => {
      const near = tidy(e.office).toLowerCase() === want.office && (!want.district || String(e.district || "").padStart(2, "0") === want.district);
      return { key: e.id, name: e.name, party: e.party, office: e.office, district: e.district, far: near ? "" : `the state account on file is for ${e.office}${e.district ? ` district ${e.district}` : ""}`, weight: near ? 1 : 0 }; });
    const hit = pair(ballot, pool), by = new Map(pool.map((p) => [p.key, p])), rolls = rollup?.many("tn", [...hit.values()].map((h) => h.key), String(cycle)) || null, out = new Map();
    for (const [i, h] of hit) { const p = by.get(h.key), r = rolls?.get(String(h.key));
      out.set(i, { src: "tn", id: h.key, name: p.name, match: h.how, why: h.why, raised: r ? r.reportedIn : null, listed: r ? r.itemizedIn : null, last: r?.last || "", building: !rolls }); }
    return out;
  }
  function localMoney(cycle, county, title, ballot) {
    if (!has("local_filer")) return new Map();
    const words = (s) => new Set(tidy(s).toLowerCase().replace(/[^a-z ]/g, " ").split(/\s+/).filter((w) => w.length > 3 && !["county", "city", "town", "district", "part", "division", "unexpired", "term"].includes(w)));
    const tw = words(title), pool = db.prepare("SELECT filer_id id, display name, office FROM local_filer WHERE county = ? AND COALESCE(display, '') != ''").all(county).map((f) => {
      const near = [...words(f.office || "")].some((w) => tw.has(w) || [...tw].some((t) => t.startsWith(w.slice(0, 5)) || w.startsWith(t.slice(0, 5))));
      return { key: f.id, name: f.name, party: "", office: f.office, far: near ? "" : f.office ? `the account on file is for ${f.office}` : "matched by name only: the county’s list does not say which office the account is for", weight: near ? 1 : 0 }; });
    const hit = pair(ballot, pool), by = new Map(pool.map((p) => [p.key, p])), rolls = rollup?.many("local", [...hit.values()].map((h) => h.key), String(cycle)) || null, out = new Map();
    for (const [i, h] of hit) { const p = by.get(h.key), r = rolls?.get(String(h.key));
      // a county report's own total is often not on file (or read as nought) while its gifts are: the total is shown only where it covers what is listed
      const total = r && r.reportedIn > 0 && r.reportedIn >= (r.itemizedIn || 0) ? r.reportedIn : null;
      out.set(i, { src: "local", id: h.key, name: p.name, match: h.how, why: h.why, raised: total, listed: r ? r.itemizedIn : null, last: r?.last || "", building: !rolls }); }
    return out;
  }
  const docsOf = (election, county) => db.prepare("SELECT * FROM el_county_doc WHERE election = ? AND county = ? AND contests IS NOT NULL").all(election, county).map((d) => ({ ...d, contests: JSON.parse(d.contests) }));
  const moneyLabel = (y) => ({ fec: `reported to the FEC for ${y - 1}–${y}`, tn: `reported to the state Registry for ${y - 1}–${y}`, local: `reported to the county for ${y - 1}–${y}` });

  function countyVotes(county, el) {
    const y = Number(el.cycle), label = moneyLabel(y), races = [];
    const addMoney = (rows, m, src) => rows.map((r, i) => { const h = m.get(i); return h ? { ...r, money: { ...h, src: h.src || src, label: label[h.src || src] } } : r; });
    // 1. the state's own count: every race it reports for this county, with the whole race beside it
    const mine = has("tn_result") ? db.prepare("SELECT etype, office, candidate, party, votes FROM tn_result WHERE election = ? AND county = ? ORDER BY etype, office, votes DESC").all(el.sos, county) : [];
    // the whole race is added up over every county and every name, whether or not a name drew a vote here
    const judgeOf = (r) => (r.etype === "Judicial Retention" ? r.candidate.replace(/^(Retain|Replace)\s*-\s*/i, "") : ""), keyOf = (r) => `${r.etype}|${r.office}|${judgeOf(r)}`;
    const whole = new Map(), wholeRace = new Map();
    if (mine.length) for (const r of db.prepare(`SELECT etype, office, candidate, SUM(votes) votes, COUNT(DISTINCT county) counties FROM tn_result WHERE election = ? AND (etype || '|' || office) IN (SELECT DISTINCT etype || '|' || office FROM tn_result WHERE election = ? AND county = ?) GROUP BY etype, office, candidate`).all(el.sos, el.sos, county)) {
      whole.set(`${r.etype}|${r.office}|${r.candidate}`, r);
      const k = keyOf(r), w = wholeRace.get(k) || wholeRace.set(k, { total: 0, counties: 1, list: [] }).get(k);
      w.total += r.votes; w.counties = Math.max(w.counties, r.counties); w.list.push(r);
    }
    const byRace = new Map();
    for (const r of mine) {
      const judge = judgeOf(r), k = keyOf(r);
      (byRace.get(k) || byRace.set(k, { etype: r.etype, office: r.office, judge, rows: [] }).get(k)).rows.push(r);
    }
    for (const g of byRace.values()) {
      const part = g.etype === "State General" || g.etype === "Judicial Retention" ? "" : g.etype, title = g.judge ? `${g.office}: ${g.judge}` : g.office, total = g.rows.reduce((a, r) => a + r.votes, 0);
      const all = wholeRace.get(`${g.etype}|${g.office}|${g.judge}`) || { total: 0, counties: 1, list: [] }, w = g.rows.map((r) => whole.get(`${g.etype}|${g.office}|${r.candidate}`)), wTotal = all.total, nCounties = all.counties;
      const lead = [...all.list].sort((a, b) => b.votes - a.votes), winner = lead[0] && lead[0].votes > (lead[1]?.votes ?? -1) && lead[0].votes > 0 ? lead[0].candidate : "";
      const group = groupOf(g.office, ""), real = g.rows.filter((r) => !isWriteIn(r.candidate) && !/^No Candidate Qualified$/i.test(r.candidate));
      let rows = g.rows.filter((r) => !/^No Candidate Qualified$/i.test(r.candidate)).map((r, i) => ({ name: g.judge ? r.candidate.replace(/\s*-\s*.+$/, "") : r.candidate, party: g.judge ? "" : partyLetter(r.party), votes: r.votes, share: pct(r.votes, total), raceVotes: w[i]?.votes ?? null, raceShare: pct(w[i]?.votes || 0, wTotal), won: !!winner && r.candidate === winner, writeIn: isWriteIn(r.candidate) }));
      const ballot = rows.map((r) => ({ name: r.name, party: r.party }));
      if (group === "federal") { const id = sosRaceId(g.office), m = fedMoney(el.cycle, id.startsWith("SEN") ? "S" : "H", "TN", id.startsWith("SEN") ? "" : id.slice(3), ballot);
        rows = rows.map((r, i) => { const h = m.hit.get(i), f = h ? m.by.get(h.key) : null; return f ? { ...r, money: { src: "fec", id: f.id, name: f.name, match: h.how, why: h.why, raised: f.receipts, last: f.through, label: label.fec } } : r; }); }
      else if (!g.judge && group !== "measure") rows = addMoney(rows, stateMoney(el.cycle, g.office, ballot), "tn");
      const notes = [];
      if (!real.length) notes.push("No candidate qualified for this race.");
      else if (real.length === 1 && !g.judge && group !== "measure") notes.push("Only one candidate was on the ballot, so the vote share says nothing about support.");
      if (part) notes.push(`A party primary: only voters in the ${part.replace(/ Primary$/i, "")} primary chose among these names.${/Executive Committee/i.test(g.office) ? "" : " The winner became the party’s nominee for November."}`);
      if (group === "measure") { rows = rows.map((r) => ({ ...r, won: false })); notes.push("An amendment passes in Tennessee only if the yes votes also come to more than half of all the votes cast for governor, so no result is marked here."); }
      races.push({ id: `sos|${g.etype}|${g.office}|${g.judge}`, group, title, kind: part || (g.judge ? "Retention question" : ""), seats: 1, countyTotal: total, raceTotal: wTotal, raceCounties: nCounties, wholeCounty: nCounties === 1, certified: true, label: "Certified", detail: "official results from the Tennessee Secretary of State",
        source: { name: "Tennessee Secretary of State, results by precinct, added up by county", url: SOS_PAGE, uploaded: uploads()[el.sos]?.at || null, credit: [] }, rows, notes, winnerKnown: !!winner && group !== "measure" });
    }
    // 2. the county's own report: county and city races, and any state race the state has not published yet
    const have = new Set(races.map((r) => tidy(r.title).toLowerCase())), docList = docsOf(el.id, county);
    for (const d of docList) for (const [n, c] of d.contests.entries()) {
      const title = tidy(c.title), section = tidy(c.section || ""), gov = /^Governor$/i.test(title) && isGeneral(el) && !have.has("governor");
      // the state's own count covers its own races, where it is on file for this county; Governor is taken from the county until the state publishes it
      if (!gov && (have.has(title.toLowerCase()) || /^Governor$/i.test(title) || (mine.length > 0 && (STATE_SECTION.test(section) || STATE_OFFICE.test(title))))) continue;
      const group = groupOf(title, section || "County General"), total = c.cands.reduce((a, x) => a + x.votes, 0), real = c.cands.filter((x) => !isWriteIn(x.name));
      // a report may list each write-in on a line of its own under the same words: they are shown as one line
      const lines = []; for (const x of c.cands) { const same = isWriteIn(x.name) && lines.find((l) => l.name === x.name); if (same) same.votes += x.votes; else lines.push({ ...x }); }
      lines.sort((a, b) => isWriteIn(a.name) - isWriteIn(b.name) || b.votes - a.votes);
      let rows = lines.map((x) => ({ name: x.name, party: partyLetter(x.party), votes: x.votes, share: pct(x.votes, total), raceVotes: null, raceShare: null, won: false, writeIn: isWriteIn(x.name) }));
      const ballot = rows.map((r) => ({ name: r.name, party: r.party }));
      const seats = c.seats ?? (ONE_SEAT.test(title) || /\bSeat [A-Z0-9]+\b/.test(title) ? 1 : null), marked = d.mark_ok === 1;
      rows = gov ? addMoney(rows, stateMoney(el.cycle, title, ballot), "tn") : addMoney(rows, localMoney(el.cycle, county, title, ballot), "local");
      const notes = [], primary = /primary/i.test(section);
      if (group === "measure") notes.push("A local question: these are this county’s votes, and no result is marked here.");
      else if (seats > 1) notes.push(`Voters could mark up to ${seats} names here, so a share is a share of votes, not of voters.`);
      else if (seats == null) notes.push("The county’s report does not say how many seats this contest fills. Where it fills more than one, voters could mark several names and a share is a share of votes, not of voters.");
      if (real.length === 1) notes.push("Only one candidate was on the ballot, so the vote share says nothing about support.");
      if (primary) notes.push(`This is the ${section.toLowerCase()}: the winners went on to a later election.`);
      if (group === "city") notes.push("These are this county’s votes only. A city that crosses the county line also has voters in the next county, so no winner is marked here.");
      if (gov) { const ctm = raceOf(el.id, "GOV-TN"), tot = ctm?.total || 0; rows = rows.map((r) => { const o = ctm?.cands.find((x) => sameName(x.name, r.name) === 3); return o ? { ...r, raceVotes: o.votes, raceShare: o.share ?? pct(o.votes, tot), won: !!o.won } : r; });
        notes.push(`The Secretary of State will publish the official count for Governor after the General Assembly certifies it in January ${Number(el.id.slice(0, 4)) + 1}. The county figures are the county’s own; the whole-race figures are Call the Map’s unofficial count.`);
        races.push({ id: `doc|${d.url}|${n}`, group: "state", title, kind: "", seats: 1, countyTotal: total, raceTotal: tot, raceCounties: 95, wholeCounty: false, certified: false, label: "Unofficial", detail: `the county’s own count${d.says ? `, which it marks “${d.says}”` : ""}; the state has not certified this race`, source: { name: `${county} County Election Commission: ${d.title}`, url: d.url, page: d.page, printed: d.printed, credit: ctm ? [CREDIT.ctm, ...(ctm.source === "civicAPI" ? [CREDIT.civic] : [])] : [] }, rows, notes, winnerKnown: !!ctm?.cands.some((x) => x.won) });
        have.add("governor"); continue; }
      // who won: only a county office, only where the report gives the number of seats (or the office has one), and only without a tie at the cut
      const sure = seats >= 1 && !primary && group !== "city" && group !== "measure" && real.length > 0, top = sure ? rows.filter((r) => !r.writeIn) : [];
      if (sure && top.length >= seats && top[seats - 1].votes > (top[seats]?.votes ?? -1)) { const in_ = new Set(top.slice(0, seats).map((r) => r.name)); rows = rows.map((r) => ({ ...r, won: !r.writeIn && in_.has(r.name) })); }
      races.push({ id: `doc|${d.url}|${n}`, group, title: section && !/^County General$/i.test(section) && !new RegExp(section.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i").test(title) ? `${title} (${section.replace(/^Municipal - /i, "")})` : title, kind: primary ? section : "", seats, countyTotal: total, raceTotal: null, raceCounties: 1, wholeCounty: true,
        certified: marked, label: marked ? "Certified" : "Unofficial", detail: marked ? `the county’s own count, which it marks “${d.says}”` : d.says ? `the county’s own count, which it marks “${d.says}”` : "the county’s own count; its report does not say it is certified",
        source: { name: `${county} County Election Commission: ${d.title}`, url: d.url, page: d.page, printed: d.printed, credit: [] }, rows, notes, winnerKnown: sure && rows.some((r) => r.won) });
    }
    // 3. Governor in November, where neither the state nor the county's report has it: Call the Map's two leaders
    if (isGeneral(el) && !have.has("governor")) {
      const p = db.prepare("SELECT * FROM el_place WHERE election = ? AND race = 'GOV-TN' AND place = ?").get(el.id, county), ctm = raceOf(el.id, "GOV-TN");
      if (p && ctm) {
        const whole2 = (name) => ctm.cands.find((x) => x.name === name), tot = ctm.total;
        let rows = [[p.a, p.party_a, p.votes_a], [p.b, p.party_b, p.votes_b]].sort((x, z) => z[2] - x[2]).map(([name, party, votes]) => ({ name, party, votes, share: pct(votes, p.total), raceVotes: whole2(name)?.votes ?? null, raceShare: whole2(name)?.share ?? null, won: !!whole2(name)?.won, writeIn: false }));
        rows = addMoney(rows, stateMoney(el.cycle, "Governor", rows.map((r) => ({ name: r.name, party: r.party }))), "tn");
        const rest = ctm.cands.filter((x) => x.name !== p.a && x.name !== p.b), restVotes = rest.reduce((a, x) => a + x.votes, 0);
        rows.push({ name: `All ${rest.length} other candidates and write-ins`, party: "", votes: p.other, share: pct(p.other, p.total), raceVotes: restVotes, raceShare: pct(restVotes, tot), won: false, writeIn: false, lump: true });
        races.push({ id: "ctm|GOV-TN", group: "state", title: "Governor", kind: "", seats: 1, countyTotal: p.total, raceTotal: tot, raceCounties: 95, wholeCounty: false, ...statusOf({ status: ctm.status }), source: { name: ctm.source, url: ctm.sourceUrl, page: ctm.pageUrl, read: ctm.sourceRead, credit: [CREDIT.ctm, ...(ctm.source === "civicAPI" ? [CREDIT.civic] : [])] }, rows,
          notes: [`The Secretary of State will publish the official count for Governor after the General Assembly certifies it in January ${Number(el.id.slice(0, 4)) + 1}. Until then this is Call the Map’s unofficial count, which names only the two leading candidates in each county.`, ...(p.finished === "no" ? ["Its source marked this county as still counting when it was read."] : [])], winnerKnown: ctm.cands.some((x) => x.won) });
      }
    }
    races.sort((a, b) => ORDER.indexOf(a.group) - ORDER.indexOf(b.group));
    const gaps = [];
    if (!mine.length) gaps.push("No results yet from the Secretary of State for this county in this election.");
    if (!docList.length) { const d = db.prepare("SELECT error FROM el_county_doc WHERE election = ? AND county = ?").get(el.id, county);
      gaps.push(d?.error ? `No results yet for county and city races: the county’s report could not be read (${d.error}).` : `No results yet for county and city races. ${COUNTY_GAPS[county] || "No report from this county’s election commission has been added to the app."}`); }
    return { county, fips: fipsOf.get(county.toLowerCase()) || "", election: el.id, electionName: `${el.name} ${el.what}`, period: `${y - 1}–${y}`, races, gaps, docs: docList.map((d) => ({ title: d.title, url: d.url, page: d.page, printed: d.printed, readAt: d.read_at })) };
  }
  app.get("/api/tn/countyvotes", (req, res) => {
    const list = tnElections(), county = countyName(qstr(req.query.county)), el = list.find((e) => e.id === qstr(req.query.election)) || list[0];
    if (!county) return fail(res, 400, "Name a Tennessee county.");
    res.json(countyVotes(county, el));
  });
  // every county at once, for the map: who led the race at the top of the ticket there, and whether county races are on file
  app.get("/api/tn/countyvotes/map", (req, res) => {
    const list = tnElections(), el = list.find((e) => e.id === qstr(req.query.election)) || list[0], out = {};
    // the race to shade by: one every county voted in, with candidates of parties, and the most votes (the top of the ticket)
    const wide = has("tn_result") ? db.prepare("SELECT etype, office, SUM(votes) votes FROM tn_result WHERE election = ? AND etype NOT LIKE '%Primary%' AND etype != 'Judicial Retention' AND COALESCE(party, '') != '' GROUP BY etype, office HAVING COUNT(DISTINCT county) >= 0.9 * (SELECT COUNT(DISTINCT county) FROM tn_result WHERE election = ?) ORDER BY votes DESC LIMIT 1").get(el.sos, el.sos) : null;
    const top = wide ? [wide.etype, wide.office] : null;
    const lead = top ? db.prepare("SELECT county, candidate, party, votes FROM tn_result WHERE election = ? AND etype = ? AND office = ? ORDER BY county, votes DESC").all(el.sos, ...top) : [];
    const sum = new Map(); for (const r of lead) sum.set(r.county, (sum.get(r.county) || 0) + r.votes);
    for (const r of lead) if (!out[r.county]) out[r.county] = { leader: r.candidate, party: partyLetter(r.party), share: pct(r.votes, sum.get(r.county)) };
    const state = has("tn_result") ? new Set(db.prepare("SELECT DISTINCT county FROM tn_result WHERE election = ?").all(el.sos).map((r) => r.county)) : new Set();
    const local = new Set(db.prepare("SELECT DISTINCT county FROM el_county_doc WHERE election = ? AND contests IS NOT NULL").all(el.id).map((r) => r.county));
    res.json({ election: el.id, electionName: `${el.name} ${el.what}`, elections: list.map((e) => ({ id: e.id, name: e.name, what: e.what })), shade: top ? { race: top[1], certified: true } : null,
      counties: Object.fromEntries(Object.entries(counties).map(([fips, name]) => [fips, { name, state: state.has(name), local: local.has(name), ...(out[name] || {}) }])) });
  });

  // =====================================================================================
  //  The state's own file: found by the reader, uploaded here
  // =====================================================================================
  // where the state's spreadsheet for an election is: the address this file knows, else one the Election
  // results page has already noted in the app's cache, else the state's results page and what to choose there
  const noted = () => { try { const v = JSON.parse(db.prepare("SELECT value FROM cache WHERE key = 'tn:sos:resultfiles:v2'").get()?.value || "null"); return new Map((v?.files || v?.data?.files || []).map((f) => [f.date, f.url])); } catch { return new Map(); } };
  const linkOf = (id, seen = noted()) => { const url = STATE_FILES[id] || seen.get(id); return url ? { url, direct: true, how: "Opens the state’s spreadsheet for this election. Save it, then upload it here." }
    : { url: SOS_PAGE, direct: false, how: `Opens the state’s results page. Under ${dayName(id)}, choose “Results by Precinct Spreadsheet”, save the file, then upload it here.` }; };
  const onFile = (sos) => (has("tn_result") ? db.prepare("SELECT COUNT(DISTINCT etype || '|' || office) races, COUNT(DISTINCT county) counties, COUNT(*) rows, SUM(votes) votes FROM tn_result WHERE election = ?").get(sos) : { races: 0 });
  function stateFiles() {
    const seen = noted(), ids = new Set([...Object.keys(STATE_FILES), ...seen.keys(), ...tnElections().map((e) => e.id)].filter((id) => /^\d{4}-\d\d-\d\d$/.test(id))), up = uploads();
    return { page: SOS_PAGE, elections: [...ids].sort().reverse().map((id) => { const el = elOf(id), f = onFile(el.sos); return { id, name: el.name, what: el.what, onFile: f.races ? { races: f.races, counties: f.counties, votes: f.votes || 0 } : null, uploaded: up[el.sos] || null, link: linkOf(id, seen) }; }) };
  }
  // A file is looked at whole before anything is saved, and saved only if nothing about it is wrong.
  //   election: the day the reader says it is for (optional; the file names its own day)
  function checkStateFile(buf, { election = "", name = "" } = {}) {
    const bad = (...problems) => ({ ok: false, problems, name });
    if (!buf?.length) return bad("No file arrived.");
    if (buf.subarray(0, 5).toString("latin1") === "%PDF-") return bad("This is a PDF. The app reads the state’s spreadsheet (the link named “Results by Precinct Spreadsheet”, a file ending in .xlsx), not its PDFs.");
    if (buf.subarray(0, 2).toString("latin1") !== "PK") return bad("This is not a spreadsheet file (.xlsx).");
    let got; try { got = stateFile(xlsxRows(buf)); } catch (e) { return bad(/not the state/.test(e.message) ? e.message : "The file is not a complete spreadsheet (.xlsx): it may have been cut short while downloading, or it is another kind of file."); }
    const problems = [];
    if (got.dates.length > 1) problems.push(`The file names more than one election day (${got.dates.join(", ")}).`);
    const day = got.dates[0] || (/^\d{4}-\d\d-\d\d$/.test(election) ? election : "");
    if (!day) problems.push("The file does not say which election it is for, and no election was chosen.");
    if (got.dates[0] && election && got.dates[0] !== election) problems.push(`This file is for the election of ${dayName(got.dates[0])}, not ${dayName(election)}.`);
    const names = [...new Set(got.rows.map((r) => r.county))], unknown = names.filter((n) => !countyName(n));
    if (unknown.length) problems.push(`${unknown.length} county name${unknown.length === 1 ? " is" : "s are"} not a Tennessee county: ${unknown.slice(0, 5).join(", ")}.`);
    const votes = got.rows.reduce((a, r) => a + r.votes, 0);
    if (!got.rows.length || !votes) problems.push("The file holds no votes: it may be cut short, or the count is not in it yet."); // a special election in one county is a small file, so smallness alone is no fault
    if (problems.length || !day) return { ok: false, problems, name };
    const el = elOf(day), raceOfRow = (r) => `${r.etype}\u0001${r.office}`, mine = new Map();
    for (const r of got.rows) { const k = raceOfRow(r), m = mine.get(k) || mine.set(k, { etype: r.etype, office: r.office, counties: new Set(), votes: 0, cands: new Map() }).get(k); m.counties.add(r.county); m.votes += r.votes; m.cands.set(r.candidate, (m.cands.get(r.candidate) || 0) + r.votes); }
    // against what is stored: a race may be new, or replace the stored one; it may not cover fewer counties than the stored one does
    const stored = new Map();
    if (has("tn_result")) for (const r of db.prepare("SELECT etype, office, candidate, COUNT(DISTINCT county) counties, SUM(votes) votes FROM tn_result WHERE election = ? GROUP BY etype, office, candidate").all(el.sos)) { const k = `${r.etype}\u0001${r.office}`, m = stored.get(k) || stored.set(k, { counties: 0, cands: new Map() }).get(k); m.counties = Math.max(m.counties, r.counties); m.cands.set(tidy(r.candidate), r.votes); }
    const adds = [], changes = []; let same = 0;
    for (const [k, m] of mine) {
      const old = stored.get(k), title = `${m.office}${m.etype && !/^(State )?General$/i.test(m.etype) ? ` (${m.etype})` : ""}`;
      if (!old) { adds.push(title); continue; }
      if (m.counties.size < old.counties) problems.push(`${title}: the file covers ${m.counties.size} counties, but ${old.counties} are stored. It may be cut short.`);
      let moved = false; for (const [cand, v] of m.cands) if ((old.cands.get(cand) ?? null) !== v) { moved = true; if (changes.length < 12) changes.push({ race: title, candidate: cand, was: old.cands.get(cand) ?? null, now: v }); }
      if (!moved) same++;
    }
    if (problems.length) return { ok: false, problems, name };
    const kept = [...stored.keys()].filter((k) => !mine.has(k)).length;
    // the races every county voted in, most votes first: the lines a reader checks the file by
    const wide = [...mine.values()].filter((m) => m.counties.size >= 0.9 * names.length), named = wide.filter((m) => m.etype !== "Judicial Retention");
    const headline = (named.length ? named : wide).sort((a, b) => b.votes - a.votes).slice(0, 4).map((m) => ({ race: m.office, type: m.etype, counties: m.counties.size, votes: m.votes,
      lines: [...m.cands].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([candidate, v]) => ({ name: candidate, votes: v, share: pct(v, m.votes) })) }));
    return { ok: true, problems: [], name, election: { id: el.id, sos: el.sos, name: el.name, what: el.what }, precinctRows: got.precinctRows, rows: got.rows.length, races: mine.size, counties: names.length, votes, types: [...new Set(got.rows.map((r) => r.etype))].filter(Boolean),
      stored: stored.size ? { races: stored.size } : null, adds, changed: changes, unchanged: same, kept, headline, data: got.rows };
  }
  function saveStateFile(check) {
    if (!has("tn_result")) throw new Error("The table of state results is not here.");
    const sos = check.election.sos, at = Math.round(now());
    tx(() => {
      const drop = db.prepare("DELETE FROM tn_result WHERE election = ? AND etype = ? AND office = ?"), ins = db.prepare("INSERT OR REPLACE INTO tn_result (election, etype, office, county, candidate, party, votes) VALUES (?, ?, ?, ?, ?, ?, ?)");
      for (const k of new Set(check.data.map((r) => `${r.etype}\u0001${r.office}`))) { const [etype, office] = k.split("\u0001"); drop.run(sos, etype, office); } // a race in the file replaces the stored one; a race not in the file stays
      for (const r of check.data) ins.run(sos, r.etype, r.office, countyName(r.county), r.candidate, r.party, r.votes);
    });
    put("tnResultFiles", { ...uploads(), [sos]: { at, name: check.name || "", races: check.races, rows: check.rows, counties: check.counties, votes: check.votes } });
    return at;
  }
  app.get("/api/results/state-files", (_req, res) => res.json(stateFiles()));
  const rawBody = express ? express.raw({ type: () => true, limit: "120mb" }) : (_req, _res, next) => next();
  // ?election=YYYY-MM-DD (optional), &name= the file's name, &save=1 to save; without save the file is only looked at
  app.post("/api/results/state-file", rawBody, (req, res) => {
    const buf = Buffer.isBuffer(req.body) ? req.body : null, check = checkStateFile(buf, { election: qstr(req.query.election), name: tidy(qstr(req.query.name)).slice(0, 120) });
    const { data, ...shown } = check; // the rows themselves are not sent back
    if (!check.ok) return res.status(400).json({ ...shown, error: { message: check.problems[0] || "The file could not be used." } });
    if (qstr(req.query.save) !== "1") return res.json({ ...shown, saved: false });
    try { const at = saveStateFile(check); res.json({ ...shown, saved: true, savedAt: at, files: stateFiles() }); } catch (e) { fail(res, 500, e.message); }
  });

  // =====================================================================================
  //  Keeping it current
  // =====================================================================================
  // the county reports to read: the ones this file lists, and any the reader added in Admin
  const added = () => { const v = get("resultsDocs", []); return Array.isArray(v) ? v.filter((d) => d && d.url && d.county && d.election) : []; };
  const allDocs = () => [...docs, ...added().filter((x) => !docs.some((d) => d.url === x.url)).map((x) => ({ ...x, mine: true }))];
  // a report whose layout is not known is tried with each reader; the one that finds the most contests is taken
  const readWith = (layout, text) => {
    if (READERS[layout]) return { layout, got: READERS[layout](text) };
    let best = { layout: "", got: { county: "", printed: "", contests: [] }, n: 0 };
    for (const [name, fn] of Object.entries(READERS)) { let got; try { got = fn(text); } catch { continue; } const n = got.contests.filter((c) => c.cands.length).length; if (n > best.n) best = { layout: name, got, n }; }
    return best;
  };
  const lastAsk = new Map(); // host → when it was last asked
  async function politely(d) {
    const host = new URL(d.url).host, wait = gapMs > 0 ? Math.max(gapMs, (d.delay || 0) * 1000) : 0, since = now() - (lastAsk.get(host) || 0);
    if (wait > 0 && lastAsk.has(host) && since < wait) await sleep(wait - since);
    lastAsk.set(host, now());
  }
  async function readCounty(d, force) {
    const at = db.prepare("SELECT mark, contests, read_at FROM el_county_doc WHERE election = ? AND county = ? AND url = ?").get(d.election, d.county, d.url);
    if (at?.contests && !force && now() - (at.read_at || 0) < 7 * DAY) return false;
    const markOf = (r) => [r.headers?.get?.("last-modified"), r.headers?.get?.("etag"), r.headers?.get?.("content-length")].filter(Boolean).join("|");
    if (at?.contests && !force) { // already read: only read again when the county has replaced the file
      let seen = "";
      await politely(d);
      try { seen = markOf(await page(d.url, { method: "HEAD" })); } catch { /* read it again below */ }
      if (seen && seen === at.mark) { db.prepare("UPDATE el_county_doc SET read_at = ? WHERE election = ? AND county = ? AND url = ?").run(Math.round(now()), d.election, d.county, d.url); return false; }
    }
    let mark = "";
    const save = db.prepare("INSERT OR REPLACE INTO el_county_doc (election, county, url, title, page, layout, printed, says, mark, contests, read_at, error, mark_ok) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
    try {
      await politely(d);
      const r = await fetcher(d.url, { headers: { "user-agent": UA, accept: "*/*" }, signal: AbortSignal.timeout(120_000) });
      if (!r.ok) throw new Error(`${new URL(d.url).host} → HTTP ${r.status}`);
      mark = markOf(r);
      // a PDF is turned into text; anything else is read as the page it is
      const body = Buffer.from(await r.arrayBuffer()), isPdf = d.layout !== "tables" && (toText ? !/^\s*</.test(body.subarray(0, 64).toString("utf8")) : body.subarray(0, 5).toString("latin1") === "%PDF-"), text = isPdf ? await pdfText(body) : body.toString("utf8");
      const { layout, got } = readWith(d.layout, text);
      if (!got.contests.length) throw new Error(isPdf && !text.trim() ? "the report is a scan with no text in it" : "no contest could be read from the report");
      if (got.county && countyName(got.county) && countyName(got.county) !== d.county) throw new Error(`the report is for ${got.county} County`);
      const st = standing(layout === "tables" ? text.replace(/<[^>]+>/g, " ") : text, d.title);
      save.run(d.election, d.county, d.url, d.title, d.page || "", layout, got.printed || "", st.says, mark, JSON.stringify(got.contests), Math.round(now()), null, st.certified ? 1 : 0);
      return true;
    } catch (e) {
      if (at?.contests) db.prepare("UPDATE el_county_doc SET error = ? WHERE election = ? AND county = ? AND url = ?").run(e.message, d.election, d.county, d.url); // what was read before stays
      else save.run(d.election, d.county, d.url, d.title, d.page || "", d.layout || "", "", "", "", null, Math.round(now()), e.message, 0);
      throw e;
    }
  }
  // the 2026 district lines, one small file a state, and which states' lines changed from the ones before
  async function readLines() {
    if (!linesDir) return;
    fs.mkdirSync(linesDir, { recursive: true });
    for (const [st, fips] of Object.entries(STATE_FIPS)) {
      const file = path.join(linesDir, `${fips}.json`);
      if (fs.existsSync(file) && fs.statSync(file).size > 200) continue;
      state.what = `2026 district lines: ${st}`;
      const d = JSON.parse(await page(`${TIGER}/0/query?where=STATE%3D'${fips}'&outFields=STATE,CD120,BASENAME,AREALAND,CENTLAT,CENTLON&returnGeometry=true&f=geojson&maxAllowableOffset=0.002&geometryPrecision=4`));
      if (d?.features?.length) fs.writeFileSync(file, JSON.stringify(d));
      await gap();
    }
    const changed = {}, old = path.join(dataDir, "districts");
    for (const [st, fips] of Object.entries(STATE_FIPS)) {
      try {
        const land = (f, key) => new Map(JSON.parse(fs.readFileSync(f, "utf8")).features.map((x) => [x.properties[key], Number(x.properties.AREALAND)]));
        const a = land(path.join(old, `${fips}.json`), "CD119"), b = land(path.join(linesDir, `${fips}.json`), "CD120");
        if (a.size !== b.size || [...b].some(([cd, area]) => !a.has(cd) || Math.abs(a.get(cd) - area) > Math.max(1, area) * 0.002)) changed[st] = true;
      } catch { /* one of the two files is not here: say nothing about this state */ }
    }
    put("resultsRedrawn", changed);
  }
  // every race of the newest election on file is certified
  const allCertified = () => { const r = db.prepare("SELECT COUNT(*) n, SUM(status = 'final') final FROM el_race WHERE election = (SELECT MAX(election) FROM el_race)").get(); return r.n > 0 && r.final === r.n; };
  const settled = (y) => { const r = db.prepare("SELECT COUNT(*) n, SUM(status = 'final') final FROM el_race WHERE election = ?").get(generalDay(y)); return r.n > 0 && r.final === r.n; };
  async function refresh({ force = false } = {}) {
    if (state.running) return { running: true };
    state.running = true; state.errors = []; state.notes = [];
    const step = async (what, fn) => { state.what = what; try { return await fn(); } catch (e) { state.errors.push(`${what}: ${e.message}`); return null; } };
    const missing = (e) => /HTTP 40[34]/.test(e.message);
    try {
      // each general election from the first year the files cover to the one now due; an older one that is certified throughout is left alone
      const top = yearNow(), newest = Number(raceYears()[0] || 0);
      for (let y = FIRST_YEAR; y <= top; y += 2) {
        if (!force && y < newest && settled(y)) continue;
        const day = generalDay(y);
        const got = await step(`Call the Map: every ${y} race`, async () => {
          let text; try { text = await page(`${CTM}/${y}/races.csv`); } catch (e) { if (y > FIRST_YEAR && missing(e)) { state.notes.push(`Call the Map has published no results file for ${y} yet.`); return false; } throw e; }
          const races = ctmRaces(text); if (races.size < least.races) throw new Error("the file came back short, so what is on file was kept"); storeRaces(day, races); return true;
        });
        if (!got) continue;
        await gap();
        await step(`Call the Map: Tennessee by county, ${y}`, async () => { const rows = ctmPlaces(await page(`${CTM}/${y}/counties.csv`), "TN"); if (rows.length < least.places) throw new Error("the file came back short, so what is on file was kept"); storePlaces(day, rows); });
      }
      // the FEC's summary for each cycle an election on file belongs to; a cycle closed for a year is read once
      const cycles = new Set([String(top), ...raceYears(), ...tnElections().map((e) => e.cycle)]);
      for (const c of [...cycles].filter((x) => Number(x) >= 2008).sort()) {
        const have = db.prepare("SELECT MAX(fetched_at) at FROM fec_summary WHERE cycle = ?").get(c).at, closed = now() > Date.UTC(Number(c) + 1, 11, 31);
        if (!force && have && closed) continue;
        await step(`FEC: campaigns of ${Number(c) - 1}–${c}`, async () => {
          let buf; try { buf = await page(`${FEC_BULK}/${c}/webl${c.slice(2)}.zip`, { binary: true }); } catch (e) { if (missing(e)) { state.notes.push(`The FEC has no summary file for ${Number(c) - 1}–${c} yet.`); return; } throw e; }
          const z = entries(buf), name = [...z.keys()].find((k) => /\.txt$/i.test(k)); if (!name) throw new Error("the archive holds no file");
          const rows = fecSummary(read(buf, z.get(name))); if (rows.length < least.campaigns) throw new Error("the file came back short, so what is on file was kept"); storeSummary(c, rows);
        });
      }
      for (const d of allDocs()) { await step(`${d.county} County: ${d.title}`, () => readCounty(d, force)); }
      await step("2026 district lines", readLines);
    } finally { state.running = false; state.what = ""; put("resultsRun", { at: Math.round(now()), errors: state.errors, notes: state.notes }); }
    return status();
  }
  function status() {
    const last = get("resultsRun", null), r = db.prepare("SELECT COUNT(*) n, SUM(status = 'final') final, SUM(office IN ('House', 'Senate')) fed, MAX(fetched_at) at FROM el_race").get();
    const stored = new Map(db.prepare("SELECT county, election, url, layout, printed, says, read_at readAt, error, contests IS NOT NULL ok FROM el_county_doc").all().map((x) => [`${x.election}|${x.county}|${x.url}`, x]));
    return { running: state.running, what: state.what, errors: state.running ? state.errors : last?.errors || [], notes: state.running ? state.notes || [] : last?.notes || [], lastRunAt: last?.at || null, races: r.n, certified: r.final || 0, federal: r.fed || 0, allCertified: allCertified(),
      elections: db.prepare("SELECT election, COUNT(*) n, SUM(status = 'final') final, MAX(fetched_at) at FROM el_race GROUP BY election ORDER BY election DESC").all().map((e) => ({ id: e.election, name: `${dayName(e.election)} general election`, races: e.n, certified: e.final || 0, readAt: e.at })),
      tnElections: tnElections().map((e) => ({ id: e.id, name: e.name, what: e.what })),
      money: { ...db.prepare("SELECT COUNT(*) n, MAX(through) through, MAX(fetched_at) at FROM fec_summary").get(), cycles: db.prepare("SELECT cycle, COUNT(*) n, MAX(fetched_at) at FROM fec_summary GROUP BY cycle ORDER BY cycle DESC").all() },
      countyDocs: allDocs().map((d) => { const x = stored.get(`${d.election}|${d.county}|${d.url}`); return { county: d.county, election: d.election, title: d.title, url: d.url, page: d.page || "", mine: !!d.mine, layout: x?.layout || d.layout, readAt: x?.readAt || null, error: x?.error || null, ok: x ? x.ok : 0, says: x?.says || "" }; }).sort((x, y) => x.county.localeCompare(y.county) || y.election.localeCompare(x.election)),
      gaps: COUNTY_GAPS, redrawn: Object.keys(redrawn()).sort(), next: last?.at ? last.at + (allCertified() ? 7 * DAY : 20 * 3600_000) : null, every: allCertified() ? "weekly, now that every race of the newest election is certified" : "daily until every race is certified, then weekly", credit: [CREDIT.ctm, CREDIT.civic] };
  }
  app.get("/api/results/status", (_req, res) => res.json(status()));
  app.post("/api/results/refresh", (req, res) => { if (state.running) return res.json({ running: true, ...status() }); refresh({ force: req.body?.all === true }).catch((e) => console.warn("[results]", e.message)); res.json({ started: true, ...status(), running: true }); });
  // A county report the reader adds: the county, the election day and the address of the report on the county's
  // own site. The layout is worked out from the report itself. A site whose robots file closes its lists of files is not read.
  const RULED_OUT = [/(^|\.)maurycounty-tn\.gov$/i];
  app.post("/api/results/docs", (req, res) => {
    const county = countyName(qstr(req.body?.county)), election = qstr(req.body?.election), title = tidy(qstr(req.body?.title)).slice(0, 120);
    let u; try { u = new URL(qstr(req.body?.url)); } catch { return fail(res, 400, "Give the full address of the report, starting with https://."); }
    if (!county) return fail(res, 400, "Choose a Tennessee county.");
    if (!/^\d{4}-\d\d-\d\d$/.test(election) || Number.isNaN(Date.parse(election))) return fail(res, 400, "Give the election day as YYYY-MM-DD.");
    if (!/^https?:$/.test(u.protocol) || !u.hostname.includes(".") || /^[\d.]+$/.test(u.hostname) || u.hostname.includes(":") || /(^|\.)(localhost|local|internal|lan|home)$/i.test(u.hostname)) return fail(res, 400, "The address must be a page or file on a public web site.");
    if (RULED_OUT.some((re) => re.test(u.hostname))) return fail(res, 400, "The app does not read that site: its lists of files sit behind an address its robots file closes to automated visitors.");
    if (allDocs().some((d) => d.url === u.href)) return fail(res, 409, "That report is already on the list.");
    const doc = { county, election, url: u.href, title: title || "Results report", page: "", layout: "auto", delay: 10 };
    put("resultsDocs", [...added(), doc]);
    if (!state.running) { state.running = true; state.what = `${county} County: ${doc.title}`; readCounty({ ...doc, mine: true }, true).catch(() => {}).finally(() => { state.running = false; state.what = ""; }); }
    res.json({ ok: true, ...status() });
  });
  app.delete("/api/results/docs", (req, res) => {
    const url = qstr(req.query.url), mine = added().find((d) => d.url === url);
    if (!mine) return fail(res, 404, "Only a report you added can be removed.");
    put("resultsDocs", added().filter((d) => d.url !== url));
    db.prepare("DELETE FROM el_county_doc WHERE url = ? AND election = ? AND county = ?").run(url, mine.election, mine.county);
    res.json({ ok: true, ...status() });
  });
  // every day until each race is certified, then once a week (the FEC's totals keep moving)
  const tick = () => { const last = get("resultsRun", null); if (!state.running && (!last?.at || now() - last.at > (allCertified() ? 7 * DAY : 20 * 3600_000))) refresh().catch((e) => console.warn("[results]", e.message)); };
  if (background) { setTimeout(tick, Number(process.env.RESULTS_CHECK_MS || 90_000)).unref(); setInterval(tick, 30 * 60_000).unref(); }
  return { refresh, status, fedRace, countyVotes, checkStateFile, saveStateFile, stateFiles };
}
