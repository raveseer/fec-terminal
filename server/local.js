// Local (county and city) campaign finance.
//
// Tennessee has no statewide feed for local offices: each county election commission keeps its own
// filings. Fourteen of them publish through the same vendor portal (EasyVote "Easy Campaign
// Finance"), which exposes — without a login — (1) every filer and document, (2) the itemized
// contributions and expenditures of reports that were filed electronically, and (3) the redacted PDF
// of every document. Paper filings exist only as scanned PDFs; those are read here by OCR.
//
// Accuracy model for anything read from a PDF (server/localread.js does the checking):
//   • a row is only trusted when independent evidence agrees — the literal text layer, a second
//     reader, and the form's own running totals;
//   • everything else is stored as `pending` and stays OUT of totals until a person approves it in
//     the review queue (Tennessee → Local → Review).
// Verified against the live portal, Nov 2026.

import fs from "node:fs";
import crypto from "node:crypto";
import express from "express";
import path from "node:path";
import { rawDb, settingGet, settingSet, alertAdd } from "./db.js";
import { TN_COUNTIES } from "./tnx.js";
import { readDocument, readTyped, renderPage, toolsAvailable, ollamaUp, inReadingHours, modelLoads, installedModels, holdOverReport, NO_TOTAL } from "./localread.js";
import { shared } from "./sharedmodel.js";
import { createAsked } from "./asked.js";
import { isCycle, periodOf, localCycleSql } from "./rollup.js";
import { createCountySites, SITES, siteOf } from "./countysites.js";
import { createReview } from "./review.js";
import { countiesOf, IN_COUNTIES } from "./place.js";
import { STATE_LATE, LATE_URL, COUNTED_BY_STATE, lateDocId, lateIdOf, parseLateList, lateEmpty, typedBlank } from "./statelate.js";

const API = "https://ecf-api.easyvoteapp.com";
const UA = "fec-terminal/4.2 (personal campaign-finance research)";
const DATA_DIR = process.env.DATA_DIR || path.join(process.cwd(), "data");
const REHEARSAL = process.env.RESTORE_TEST === "1"; // started by the weekly test restore: no background work
const PDF_DIR = path.join(DATA_DIR, "local-pdf");
const UPLOAD_DIR = path.join(DATA_DIR, "local-upload"); // reports a person supplied; never pruned
const UPLOADS = "uploads";
const SITE_DIR = path.join(DATA_DIR, "local-site"); // reports cut from a county's own archive, kept until they are read
const PDF_CACHE_MAX = Number(process.env.LOCAL_PDF_CACHE_MB || 1500) * 1024 * 1024;
const DAY = 86_400_000;

// Portal sites confirmed live. `discover()` re-sweeps all 95 counties for new ones.
export const KNOWN_SOURCES = [
  ["washingtoncountytn", "683CABF8-1501-48E7-A4DE-A68A9DF9E44F", "Washington"],
  ["sullivancountytn", "6074E035-D00A-404F-8A84-6ED696F1378D", "Sullivan"],
  ["greenecountytn", "B703BCE6-0E9C-4C19-B17C-0D6969D1E507", "Greene"],
  ["hamblencountytn", "B4520609-C0BC-43FE-ADC4-04C6C1E02872", "Hamblen"],
  ["knoxcountytn", "4BB07902-FDCA-4D3B-BF6F-EA8F3A3E99A4", "Knox"],
  ["andersoncountytn", "F3FFF032-32E1-46E6-9FE7-D27E29ED5190", "Anderson"],
  ["hamiltoncountytn", "0F5A08EE-617A-4B11-AD30-E963AE98E120", "Hamilton"],
  ["davidsoncountytn", "1A0C899A-456B-4913-BFF0-4A8B0AE932A1", "Davidson"],
  ["williamsoncountytn", "38C18856-1015-498C-9A35-D162A05FA0DF", "Williamson"],
  ["rutherfordcountytn", "09ECD306-F24C-4CDD-9580-F9815F736BD5", "Rutherford"],
  ["maurycountytn", "B5C91383-E324-410A-812E-826D6F5AF93F", "Maury"],
  ["madisoncountytn", "B97BABE0-EB4E-498E-9C15-A2274E75B1FF", "Madison"],
  ["marioncountytn", "64B80BAC-CC7E-4287-986F-E7200BA3C357", "Marion"],
  ["shelbycountytn", "EE6EBC62-7B7C-432F-869E-4DE111271E07", "Shelby"],
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const qstr = (v, d = "") => (typeof v === "string" ? v : d);
const up = (v) => String(v || "").toUpperCase().replace(/\s+/g, " ").trim();
export const normName = (v) => up(v).replace(/[^A-Z0-9 ]/g, " ").replace(/\b(MR|MRS|MS|DR|JR|SR|II|III|IV|LLC|INC|CO|CORP|THE)\b/g, " ").replace(/\s+/g, " ").trim();
const isoFromUS = (s) => { // "05/02/24" or "5/2/2024" → 2024-05-02
  const m = String(s || "").match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/);
  if (!m) return /^\d{4}-\d{2}-\d{2}/.test(String(s || "")) ? String(s).slice(0, 10) : null;
  const y = m[3].length === 2 ? (Number(m[3]) > 60 ? 1900 : 2000) + Number(m[3]) : Number(m[3]);
  return `${y}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
};
export function docKind(type, name) {
  const t = `${type || ""} ${name || ""}`;
  if (/treasurer/i.test(type || "")) return "treasurer";
  if (/petition|non-?disclosure|statement of interest/i.test(type || "")) return "other";
  if (/interim/i.test(t)) return "interim";
  if (/CFD|financial|disclosure|quarter|pre-?(primary|general)|year-?end|mid-?year|supplemental|amend/i.test(t)) return "cfd";
  return "other";
}
// counted in totals: structured portal rows, PDF rows that passed every check, and anything a person approved
const COUNTED = "('ok','approved','edited')";

async function ev(sub, pathname, { binary = false, timeout = 180_000 } = {}) {
  const origin = `https://${sub}.easyvotecampaignfinance.com`;
  const r = await fetch(API + pathname, { headers: { origin, referer: origin + "/", accept: binary ? "application/pdf,*/*" : "application/json", "user-agent": UA }, signal: AbortSignal.timeout(timeout) });
  if (!r.ok) throw new Error(`${sub}: portal answered HTTP ${r.status}`);
  if (binary) return Buffer.from(await r.arrayBuffer());
  const text = await r.text();
  try { return JSON.parse(text); } catch { throw new Error(`${sub}: portal did not return JSON`); }
}

// When will the reader get there? `waiting` is the queue in reading order (each entry names its county
// and whether it is followed); the pace is reports a day over the last days. Returns the time the last
// report of each county, of the followed ones, and of everything is done.
export function queueDates(waiting, perDay, now = Date.now()) {
  const at = (i) => (perDay > 0 ? Math.round(now + ((i + 1) / perDay) * DAY) : null);
  const out = { all: waiting.length ? at(waiting.length - 1) : null, followed: null, subs: {}, filers: {} };
  waiting.forEach((d, i) => { out.subs[d.sub] = at(i); if (d.followed) { out.followed = at(i); out.filers[d.filer_id] = at(i); } });
  return out;
}

// Which counties are due for their weekly look at the portal. Each is judged by its own last sync.
// The check used to ask whether ANY sync had run in seven days, and the daily check of the home
// counties is one, so it never came due and every other county went unchecked. A county that could
// not be reached is tried again a day later, not every time this is asked.
export function dueForSync(list, now = Date.now(), tried = new Map(), { every = 7 * DAY, retry = DAY } = {}) {
  return list.filter((s) => s.customer_id && now - (s.synced_at || 0) > every && now - (tried.get(s.sub) || 0) > retry).map((s) => s.sub);
}

// `askFn` stands in for the reading model in a test, `siteFetch` and `siteTools` for the county sites and the PDF tools
export function registerLocal(app, { askFn = null, rollup = null, siteFetch = null, siteTools = {} } = {}) {
  const fail = (res, code, message) => res.status(code).json({ error: { message } });
  const db = rawDb();
  if (!db) { app.all("/api/tn/local*", (_q, res) => fail(res, 503, "Local filings need the SQLite store.")); return { sync: async () => ({}), state: {} }; }
  db.exec(`
    CREATE TABLE IF NOT EXISTS local_source (
      sub TEXT PRIMARY KEY, customer_id TEXT NOT NULL, county TEXT NOT NULL, synced_at INTEGER, error TEXT,
      filers INTEGER DEFAULT 0, docs INTEGER DEFAULT 0, contribs INTEGER DEFAULT 0, dists INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS local_filer (
      filer_id TEXT PRIMARY KEY, sub TEXT NOT NULL, county TEXT, first TEXT, middle TEXT, last TEXT, committee TEXT, display TEXT,
      office TEXT, filer_type TEXT, status TEXT, norm TEXT, first_seen INTEGER NOT NULL, fetched_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS idx_local_filer_sub ON local_filer(sub, office);
    CREATE INDEX IF NOT EXISTS idx_local_filer_norm ON local_filer(norm);
    CREATE TABLE IF NOT EXISTS local_doc (
      doc_id TEXT PRIMARY KEY, filer_id TEXT, sub TEXT NOT NULL, name TEXT, doc_type TEXT, kind TEXT, submitted TEXT,
      efiled INTEGER DEFAULT 0, extract_status TEXT DEFAULT 'none', extract_method TEXT, pages INTEGER, totals TEXT,
      period_start TEXT, period_end TEXT, flags TEXT, error TEXT, first_seen INTEGER NOT NULL, extracted_at INTEGER);
    CREATE INDEX IF NOT EXISTS idx_local_doc_filer ON local_doc(filer_id);
    CREATE INDEX IF NOT EXISTS idx_local_doc_sub ON local_doc(sub, submitted);
    CREATE INDEX IF NOT EXISTS idx_local_doc_status ON local_doc(extract_status);
    CREATE TABLE IF NOT EXISTS local_item (
      id INTEGER PRIMARY KEY, doc_id TEXT, sub TEXT NOT NULL, filer_id TEXT, kind TEXT NOT NULL, name TEXT, norm TEXT,
      recipient TEXT, office TEXT, date TEXT, amount REAL, source TEXT NOT NULL, address TEXT, city TEXT, state TEXT, zip TEXT,
      occupation TEXT, employer TEXT, purpose TEXT, page INTEGER, confidence REAL, flags TEXT, review TEXT NOT NULL DEFAULT 'ok',
      original TEXT, reviewed_at INTEGER);
    CREATE INDEX IF NOT EXISTS idx_local_item_doc ON local_item(doc_id);
    CREATE INDEX IF NOT EXISTS idx_local_item_filer ON local_item(filer_id, kind);
    CREATE INDEX IF NOT EXISTS idx_local_item_norm ON local_item(norm);
    CREATE INDEX IF NOT EXISTS idx_local_item_review ON local_item(review) WHERE review = 'pending';
    CREATE INDEX IF NOT EXISTS idx_local_item_match ON local_item(filer_id, kind, norm, amount);
  `);
  // who and what to read first: one candidate or committee, or every account for one office in one county
  db.exec(`CREATE TABLE IF NOT EXISTS local_follow (
      key TEXT PRIMARY KEY, kind TEXT NOT NULL, sub TEXT NOT NULL, filer_id TEXT, office TEXT, added_at INTEGER NOT NULL)`);
  const seed = db.prepare("INSERT OR IGNORE INTO local_source (sub, customer_id, county) VALUES (?, ?, ?)");
  for (const [sub, cid, county] of KNOWN_SOURCES) seed.run(sub, cid, county);
  seed.run(UPLOADS, "", "Uploaded");
  // state late reports (statelate.js): a stand-in source with no portal, and the text each filer typed
  seed.run(STATE_LATE, "", "State");
  // counties that post reports on their own sites (countysites.js): no portal, so no customer id
  for (const site of SITES) seed.run(site.sub, "", site.county);
  db.exec("CREATE TABLE IF NOT EXISTS tn_late_report (id TEXT PRIMARY KEY, name TEXT, entered TEXT, submitted TEXT, body TEXT NOT NULL, first_seen INTEGER NOT NULL, fetched_at INTEGER NOT NULL)");
  try { db.exec("ALTER TABLE local_doc ADD COLUMN needs_review INTEGER DEFAULT 0"); } catch { /* already there */ }
  // a crash mid-read leaves rows marked as in progress
  db.exec("UPDATE local_doc SET extract_status = 'none' WHERE extract_status IN ('queued','reading')");
  // reports read before the review flag existed
  db.exec(`UPDATE local_doc SET needs_review = 1 WHERE extract_status = 'done' AND needs_review = 0 AND (totals LIKE '%"verified":false%' OR (flags IS NOT NULL AND flags != '[]'))`);

  const tx = (fn) => { db.exec("BEGIN"); try { const r = fn(); db.exec("COMMIT"); return r; } catch (e) { try { db.exec("ROLLBACK"); } catch { /* already closed */ } throw e; } };
  const sources = () => db.prepare("SELECT * FROM local_source ORDER BY county").all();
  const sites = createCountySites({ db, tx, normName, settingGet, settingSet, keepDir: SITE_DIR, ...(siteFetch ? { fetcher: siteFetch } : {}), ...siteTools, onNew: () => { progressMemo = null; kickReader(); } });
  // where a county's own filings can be seen: its portal, or its own site
  const publicUrl = (sub) => (sub === UPLOADS || sub === STATE_LATE ? null : sites.linkOf(sub) || `https://${sub}.easyvotecampaignfinance.com/home/publicfilings`);
  const sourceOf = (sub) => db.prepare("SELECT * FROM local_source WHERE sub = ?").get(sub);

  // =====================================================================================
  //  Sync — three requests per county
  // =====================================================================================
  // ---- rows whose report is missing from the county's filer list ----
  // The itemized search returns rows for reports that the filer/document list never mentions
  // (all of Anderson County; 351 committees statewide, about $10M). Those rows had no filer, so the
  // committee was missing from the filers list and its totals appeared nowhere. Each group of such
  // rows (same committee name and office) is attached to the listed filer of that exact name and
  // office when there is exactly one, and otherwise to a stand-in filer marked "Unlisted". The
  // stand-in's id is derived from the names, so it is the same on every sync.
  const standInId = (sub, recipient, office) => `LOCAL-${crypto.createHash("sha1").update(`${sub}|${normName(recipient)}|${up(office)}`).digest("hex").slice(0, 24).toUpperCase()}`;
  function adoptOrphans(sub, now = Date.now()) {
    const src = sourceOf(sub);
    const groups = db.prepare("SELECT recipient, COALESCE(office, '') office, COUNT(*) n FROM local_item WHERE sub = ? AND filer_id IS NULL AND source = 'portal' AND COALESCE(recipient, '') != '' GROUP BY recipient, COALESCE(office, '')").all(sub);
    if (!groups.length) return { groups: 0, rows: 0, standIns: 0 };
    const listed = db.prepare("SELECT filer_id, display, first, last, office FROM local_filer WHERE sub = ? AND filer_id NOT LIKE 'LOCAL-%'").all(sub);
    const byName = new Map();
    for (const f of listed) for (const key of new Set([normName(f.display), normName(`${f.first || ""} ${f.last || ""}`)])) {
      if (!key) continue;
      const k = `${key}|${up(f.office)}`;
      byName.set(k, byName.has(k) && byName.get(k) !== f.filer_id ? null : f.filer_id); // null = two listed filers share it: do not guess
    }
    const upF = db.prepare(`INSERT INTO local_filer (filer_id, sub, county, first, middle, last, committee, display, office, filer_type, status, norm, first_seen, fetched_at)
      VALUES (?, ?, ?, NULL, NULL, NULL, ?, ?, ?, 'Not in the county''s filer list', 'Unlisted', ?, ?, ?)
      ON CONFLICT(filer_id) DO UPDATE SET display = excluded.display, office = excluded.office, norm = excluded.norm, fetched_at = excluded.fetched_at`);
    const setItems = db.prepare("UPDATE local_item SET filer_id = ? WHERE sub = ? AND filer_id IS NULL AND source = 'portal' AND recipient = ? AND COALESCE(office, '') = ?");
    const out = { groups: groups.length, rows: 0, standIns: 0 };
    for (const g of groups) {
      let id = byName.get(`${normName(g.recipient)}|${up(g.office)}`) || null;
      if (!id) {
        // some counties' rows name no committee at all ("N/A"): say so rather than list a filer called N/A
        const shown = /^(n\/?a|none|unknown|-+)$/i.test(g.recipient.trim()) ? `Committee not named in the county’s data${g.office ? ` (${g.office})` : ""}` : g.recipient;
        id = standInId(sub, g.recipient, g.office); upF.run(id, sub, src?.county || null, shown, shown, g.office || null, normName(shown), now, now); out.standIns++;
      }
      out.rows += Number(setItems.run(id, sub, g.recipient, g.office).changes) || 0;
    }
    // the reports those rows came from: known only by id, so they are listed without a name or date
    db.prepare(`INSERT OR IGNORE INTO local_doc (doc_id, filer_id, sub, name, doc_type, kind, submitted, efiled, first_seen)
      SELECT DISTINCT i.doc_id, i.filer_id, i.sub, 'Report filed online (not in the county''s document list)', 'Campaign Financial Disclosure', 'cfd', NULL, 1, ?
      FROM local_item i WHERE i.sub = ? AND i.source = 'portal' AND i.filer_id LIKE 'LOCAL-%' AND COALESCE(i.doc_id, '') != ''`).run(now, sub);
    // a stand-in whose rows have since found a listed filer is dropped
    db.prepare("DELETE FROM local_doc WHERE sub = ? AND filer_id LIKE 'LOCAL-%' AND NOT EXISTS (SELECT 1 FROM local_item i WHERE i.doc_id = local_doc.doc_id)").run(sub);
    db.prepare("DELETE FROM local_filer WHERE sub = ? AND filer_id LIKE 'LOCAL-%' AND NOT EXISTS (SELECT 1 FROM local_item i WHERE i.filer_id = local_filer.filer_id) AND NOT EXISTS (SELECT 1 FROM local_doc d WHERE d.filer_id = local_filer.filer_id)").run(sub);
    return out;
  }

  // ---- the same entry listed in more than one report ----
  // Two cases were being added up twice: (1) an amended report repeats the rows of the report it
  // replaces; (2) an unpaid loan is listed again, under its original date, on every later report.
  // The earlier copy of an amended row, and every later copy of a loan, is marked 'repeat': it stays
  // visible on its report, but is left out of totals and searches like anything else outside COUNTED.
  // Only an exact match counts (same filer, kind, name, amount and date) and nothing a person has
  // ruled on is touched; "Correct" on a repeat row counts it again.
  // A row with no date (the county's search gives expenditures none) cannot be matched that way: the
  // same $50 to the same vendor in two different quarters is two payments. Those are marked only
  // when the amended report restates the earlier one as a whole — at least 80% of the earlier
  // report's rows (three or more) are in it.
  function markRestated(docScope, arg) {
    const key = (r) => `${r.kind}|${r.norm}|${r.amount}|${r.date || ""}`;
    const amended = db.prepare(`SELECT d.doc_id, d.filer_id, COALESCE(d.submitted, '') submitted FROM local_doc d
      WHERE ${docScope} AND d.filer_id IS NOT NULL AND d.name LIKE '%amend%' AND EXISTS (SELECT 1 FROM local_item i WHERE i.doc_id = d.doc_id)`).all(arg);
    const rowsOf = db.prepare("SELECT id, kind, norm, amount, date, review FROM local_item WHERE doc_id = ?");
    const others = db.prepare("SELECT doc_id, COALESCE(submitted, '') submitted, COALESCE(name, '') name FROM local_doc WHERE filer_id = ? AND doc_id != ?");
    const mark = db.prepare(`UPDATE local_item SET review = 'repeat', flags = '["repeated_in_amended_report"]' WHERE id = ? AND review IN ('ok','pending')`);
    let n = 0;
    for (const B of amended) {
      const bRows = rowsOf.all(B.doc_id).filter((r) => ["ok", "pending", "approved", "edited"].includes(r.review));
      if (!bRows.length) continue;
      const inB = new Map();
      for (const r of bRows) inB.set(key(r), (inB.get(key(r)) || 0) + 1);
      for (const A of others.all(B.filer_id, B.doc_id)) {
        if (!(A.submitted < B.submitted || (A.submitted === B.submitted && !/amend/i.test(A.name)))) continue;
        const aRows = rowsOf.all(A.doc_id).filter((r) => r.review !== "rejected");
        if (aRows.length < 3) continue;
        const left = new Map(inB), hits = [];
        for (const r of aRows) { const c = left.get(key(r)) || 0; if (c > 0) { left.set(key(r), c - 1); hits.push(r); } }
        if (hits.length / aRows.length < 0.8) continue;
        for (const r of hits) if (!r.date && (r.review === "ok" || r.review === "pending")) n += Number(mark.run(r.id).changes) || 0;
      }
    }
    return n;
  }
  // The same report on file twice: a county's own site sometimes posts one report under two links, and a report can sit
  // both on a site and in an upload. Two reports of one account that cover the same period and list the same entries
  // (at least 80% of the shorter one's, three or more) are one report: the one with more entries stands, and the
  // matching rows of the other are marked 'repeat'. Nothing a person has ruled on is touched.
  function markTwins(docScope, arg) {
    const key = (r) => `${r.kind}|${r.norm}|${r.amount}|${r.date || ""}`, rowsOf = db.prepare("SELECT id, kind, norm, amount, date, review FROM local_item WHERE doc_id = ? AND source != 'portal'");
    const mark = db.prepare(`UPDATE local_item SET review = 'repeat', flags = '["same_report_on_file_twice"]' WHERE id = ? AND review IN ('ok','pending')`);
    let n = 0;
    for (const g of db.prepare(`SELECT d.filer_id, d.period_start ps, d.period_end pe, json_group_array(d.doc_id) ids FROM local_doc d
        WHERE ${docScope} AND d.filer_id IS NOT NULL AND d.period_start IS NOT NULL AND d.period_end IS NOT NULL AND d.extract_status = 'done' AND COALESCE(d.name, '') NOT LIKE '%amend%' GROUP BY d.filer_id, d.period_start, d.period_end HAVING COUNT(*) > 1`).all(arg)) {
      const docs = JSON.parse(g.ids).map((id) => ({ id, rows: rowsOf.all(id).filter((r) => ["ok", "pending", "approved", "edited"].includes(r.review)) })).filter((d) => d.rows.length >= 3).sort((a, b) => b.rows.length - a.rows.length || String(a.id).localeCompare(String(b.id)));
      for (let i = 1; i < docs.length; i++) {
        const left = new Map(), hits = [];
        for (const r of docs[0].rows) left.set(key(r), (left.get(key(r)) || 0) + 1);
        for (const r of docs[i].rows) { const c = left.get(key(r)) || 0; if (c > 0) { left.set(key(r), c - 1); hits.push(r); } }
        if (hits.length / docs[i].rows.length >= 0.8) for (const r of hits) n += Number(mark.run(r.id).changes) || 0;
      }
    }
    return n;
  }
  function markRepeats({ sub = null, filerId = null } = {}) {
    const scope = filerId ? "a.filer_id = ?" : "a.sub = ?", arg = filerId || sub;
    if (!arg) return { amended: 0, loans: 0 };
    const amended = db.prepare(`UPDATE local_item SET review = 'repeat', flags = '["repeated_in_amended_report"]' WHERE id IN (
        SELECT a.id FROM local_item a
        JOIN local_doc da ON da.doc_id = a.doc_id
        JOIN local_item b ON b.filer_id = a.filer_id AND b.kind = a.kind AND b.norm = a.norm AND b.amount = a.amount AND COALESCE(b.date, '') = COALESCE(a.date, '') AND b.doc_id != a.doc_id
        JOIN local_doc dn ON dn.doc_id = b.doc_id
        WHERE ${scope} AND a.filer_id IS NOT NULL AND a.date IS NOT NULL AND a.review IN ('ok','pending') AND b.review IN ('ok','pending','approved','edited')
          AND dn.name LIKE '%amend%'
          AND (COALESCE(da.submitted, '') < COALESCE(dn.submitted, '') OR (COALESCE(da.submitted, '') = COALESCE(dn.submitted, '') AND COALESCE(da.name, '') NOT LIKE '%amend%')))`).run(arg);
    const loans = db.prepare(`UPDATE local_item SET review = 'repeat', flags = '["loan_listed_in_earlier_report"]' WHERE id IN (
        SELECT a.id FROM local_item a
        JOIN local_doc da ON da.doc_id = a.doc_id
        JOIN local_item b ON b.filer_id = a.filer_id AND b.kind = 'loan' AND b.norm = a.norm AND b.amount = a.amount AND b.date = a.date AND b.doc_id != a.doc_id
        JOIN local_doc de ON de.doc_id = b.doc_id
        WHERE ${scope} AND a.kind = 'loan' AND a.filer_id IS NOT NULL AND a.date IS NOT NULL AND a.review IN ('ok','pending') AND b.review != 'rejected'
          AND (COALESCE(de.submitted, '') < COALESCE(da.submitted, '') OR (COALESCE(de.submitted, '') = COALESCE(da.submitted, '') AND b.id < a.id)))`).run(arg);
    // A loan read from a PDF often comes out under a slightly different name or date each time it is
    // listed ("STOREY, RICK" / "Committee to Elect Rick Storey", 03/16 / 03/26), so the exact match
    // above misses it and one $14,000 loan was counted four times. A machine-read loan whose amount
    // already appears as a counted loan on an earlier report of the same filer is therefore held for
    // a person to decide, not counted. (Two real loans of the same amount: press "Correct" on the second.)
    const held = db.prepare(`UPDATE local_item SET review = 'pending', flags = '["same_amount_loan_on_earlier_report"]', confidence = 0.5 WHERE id IN (
        SELECT a.id FROM local_item a
        JOIN local_doc da ON da.doc_id = a.doc_id
        JOIN local_item b ON b.filer_id = a.filer_id AND b.kind = 'loan' AND b.amount = a.amount AND b.doc_id != a.doc_id
        JOIN local_doc de ON de.doc_id = b.doc_id
        WHERE ${scope} AND a.kind = 'loan' AND a.source != 'portal' AND a.filer_id IS NOT NULL AND a.review = 'ok' AND b.review IN ('ok','approved','edited')
          AND (COALESCE(de.submitted, '') < COALESCE(da.submitted, '') OR (COALESCE(de.submitted, '') = COALESCE(da.submitted, '') AND b.id < a.id)))`).run(arg);
    const restated = markRestated(filerId ? "d.filer_id = ?" : "d.sub = ?", arg), twins = markTwins(filerId ? "d.filer_id = ?" : "d.sub = ?", arg);
    return { amended: (Number(amended.changes) || 0) + restated, loans: Number(loans.changes) || 0, loansHeld: Number(held.changes) || 0, twins };
  }

  // ---- alerts for new filings in the user's own counties ----
  // Raised by every sync (weekly, or "Fetch all again"), not only by the Tennessee automatic check:
  // that check is off unless switched on, and with it off the weekly sync found new filings for a
  // month without telling anyone. Refs are stable, so a filing never alerts twice.
  function alertsForNewDocs(newDocs, giftThreshold = 5000) {
    const alerts = [], usd = (v) => `$${Math.round(v).toLocaleString()}`;
    const fresh = (newDocs || []).filter((d) => d.kind === "cfd" || d.kind === "interim");
    for (const d of fresh.slice(0, 15)) {
      const rows = db.prepare(`SELECT name, amount FROM local_item WHERE doc_id = ? AND kind IN ('contribution','inkind') AND review IN ${COUNTED} ORDER BY amount DESC`).all(d.docId);
      const total = rows.reduce((a, x) => a + x.amount, 0);
      alerts.push({ kind: "local", subject: d.filer, amount: total || null, ref: `local-doc:${d.docId}`,
        detail: `New ${d.county} County filing: ${d.name || "report"}${d.office ? ` — ${d.office}` : ""}${rows.length ? ` · ${rows.length} itemized gifts, ${usd(total)}` : " · scanned or not itemized; read it from Tennessee → Counties"}` });
      const big = rows.filter((x) => x.amount >= giftThreshold);
      if (big.length) alerts.push({ kind: "local", subject: d.filer, amount: big.reduce((a, x) => a + x.amount, 0), ref: `local-big:${d.docId}`,
        detail: `${big.length} gift${big.length === 1 ? "" : "s"} of ${usd(giftThreshold)}+: ${big.slice(0, 5).map((x) => `${x.name} ${usd(x.amount)}`).join(" · ")}` });
    }
    if (fresh.length > 15) alerts.push({ kind: "local", subject: "Local filings", ref: `local-more:${new Date().toISOString().slice(0, 10)}`, detail: `${fresh.length - 15} more new local filings — see Tennessee → Counties` });
    return alerts;
  }
  const giftThreshold = () => { try { return Number(JSON.parse(settingGet("tnAuto") || "null")?.giftThreshold) || 5000; } catch { return 5000; } };

  const state = { running: false, at: null, done: 0, total: 0, current: null, errors: [], newDocs: [] };
  async function syncSource(src) {
    const now = Date.now();
    const filers = await ev(src.sub, `/filer/documentsearch/${src.customer_id}`);
    await sleep(400);
    const contribs = await ev(src.sub, `/advancedsearch/contributions/${src.customer_id}?minAmount=1`);
    await sleep(400);
    const dists = await ev(src.sub, `/advancedsearch/distributions/${src.customer_id}?minAmount=1`);
    if (!Array.isArray(filers) || !Array.isArray(contribs) || !Array.isArray(dists)) throw new Error(`${src.sub}: unexpected portal response`);
    const efiled = new Set([...contribs, ...dists].map((x) => up(x.DocumentFilingId).replace("_REDACTED", "")));
    const known = new Set(db.prepare("SELECT doc_id FROM local_doc WHERE sub = ?").all(src.sub).map((r) => r.doc_id));
    const firstSync = known.size === 0;
    const fresh = [];
    tx(() => {
      const upF = db.prepare(`INSERT INTO local_filer (filer_id, sub, county, first, middle, last, committee, display, office, filer_type, status, norm, first_seen, fetched_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(filer_id) DO UPDATE SET first=excluded.first, middle=excluded.middle, last=excluded.last, committee=excluded.committee, display=excluded.display,
          office=excluded.office, filer_type=excluded.filer_type, status=excluded.status, norm=excluded.norm, fetched_at=excluded.fetched_at`);
      const upD = db.prepare(`INSERT INTO local_doc (doc_id, filer_id, sub, name, doc_type, kind, submitted, efiled, first_seen)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(doc_id) DO UPDATE SET filer_id=excluded.filer_id, name=excluded.name, doc_type=excluded.doc_type, kind=excluded.kind, submitted=excluded.submitted, efiled=excluded.efiled`);
      const docFiler = new Map();
      for (const f of filers) {
        const id = up(f.filerid);
        if (!id) continue;
        const display = (f.committeename || "").trim() || f.displayname || [f.lastname, f.firstname].filter(Boolean).join(", ");
        upF.run(id, src.sub, src.county, f.firstname || null, f.middlename || null, f.lastname || null, (f.committeename || "").trim() || null, display,
          f.officename || null, f.filertype || null, f.status || null, normName(`${f.firstname || ""} ${f.lastname || ""} ${f.committeename || ""}`), now, now);
        for (const d of f.documents || []) {
          const did = up(d.documentid);
          if (!did) continue;
          docFiler.set(did, id);
          upD.run(did, id, src.sub, (d.documentname || "").trim() || null, d.documenttype || null, docKind(d.documenttype, d.documentname), isoFromUS(d.datesubmitted), efiled.has(did) ? 1 : 0, now);
          if (!known.has(did) && !firstSync) fresh.push({ docId: did, filerId: id, filer: display, office: f.officename || "", name: d.documentname, kind: docKind(d.documenttype, d.documentname) });
        }
      }
      // structured rows are replaced wholesale; address/employer learned from a PDF is carried across by (doc, name, amount, date)
      const keep = new Map(db.prepare("SELECT doc_id, norm, amount, date, address, city, state, zip, occupation, employer FROM local_item WHERE sub = ? AND source = 'portal' AND (address IS NOT NULL OR employer IS NOT NULL)").all(src.sub)
        .map((r) => [`${r.doc_id}|${r.norm}|${r.amount}|${r.date}`, r]));
      db.prepare("DELETE FROM local_item WHERE sub = ? AND source = 'portal'").run(src.sub);
      const ins = db.prepare(`INSERT INTO local_item (doc_id, sub, filer_id, kind, name, norm, recipient, office, date, amount, source, address, city, state, zip, occupation, employer, confidence, review)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'portal', ?, ?, ?, ?, ?, ?, 1, 'ok')`);
      const person = (first, mid, last, org) => {
        const o = (org || "").trim(), l = (last || "").trim(), f = (first || "").trim();
        if (f || (l && l !== o)) return [l, [f, (mid || "").trim()].filter(Boolean).join(" ")].filter(Boolean).join(", ");
        return o || l;
      };
      for (const c of contribs) {
        const did = up(c.DocumentFilingId).replace("_REDACTED", "");
        const name = person(c.ContributorFirstName, c.ContributorMiddleName, c.ContributorLastName, c.ContributorOrganizationName);
        const kind = /loan/i.test(c.ItemizedListType || "") ? "loan" : /in-?kind/i.test(c.ItemizedListType || "") ? "inkind" : "contribution";
        const date = (c.ContributionDate || "").slice(0, 10) || null, amount = Number(c.ContributionAmount) || 0, norm = normName(name);
        const k = keep.get(`${did}|${norm}|${amount}|${date}`);
        ins.run(did, src.sub, docFiler.get(did) || null, kind, name, norm, (c.RecipientCommitteeName || "").trim() || [c.RecipientFirstName, c.RecipientLastName].filter(Boolean).join(" "), c.OfficeName || null,
          date, amount, k?.address ?? null, k?.city ?? null, k?.state ?? null, k?.zip ?? null, k?.occupation ?? null, k?.employer ?? null);
      }
      for (const d of dists) {
        const did = up(d.DocumentFilingId).replace("_REDACTED", "");
        const name = person(d.PayeeFirstName, null, d.PayeeLastName, d.PayeeOrganizationName);
        ins.run(did, src.sub, docFiler.get(did) || null, "expenditure", name, normName(name), (d.CandidateCommitteeName || "").trim() || [d.CandidateFirstName, d.CandidateLastName].filter(Boolean).join(" "), d.OfficeName || null,
          (d.DistributionDate || "").slice(0, 10) || null, Number(d.DistributionAmount) || 0, null, null, null, null, null, null);
      }
      adoptOrphans(src.sub, now);
      markRepeats({ sub: src.sub });
      const n = db.prepare("SELECT (SELECT COUNT(*) FROM local_filer WHERE sub = ?) filers, (SELECT COUNT(*) FROM local_doc WHERE sub = ?) docs").get(src.sub, src.sub);
      db.prepare("UPDATE local_source SET synced_at = ?, error = NULL, filers = ?, docs = ?, contribs = ?, dists = ? WHERE sub = ?")
        .run(now, n.filers, n.docs, contribs.length, dists.length, src.sub);
    });
    return fresh;
  }
  async function sync({ subs = null } = {}) {
    if (state.running) return { error: "Already running." };
    const list = sources().filter((s) => s.customer_id && (!subs || subs.includes(s.sub)));
    Object.assign(state, { running: true, at: Date.now(), done: 0, total: list.length, current: null, errors: [], newDocs: [] });
    try {
      for (const src of list) {
        state.current = src.county;
        try { state.newDocs.push(...(await syncSource(src)).map((d) => ({ ...d, sub: src.sub, county: src.county }))); }
        catch (e) { state.errors.push(e.message); db.prepare("UPDATE local_source SET error = ? WHERE sub = ?").run(e.message.slice(0, 300), src.sub); }
        state.done++;
        await sleep(800);
      }
      settingSet("localSyncAt", String(Date.now()));
      try { const home = new Set(homeSubs()); alertAdd(alertsForNewDocs(state.newDocs.filter((d) => home.has(d.sub) || followed().ids.has(d.filerId)), giftThreshold())); }
      catch (e) { console.warn("[local alerts]", e.message); }
      return { ok: true, synced: state.done, errors: state.errors, newDocs: state.newDocs };
    } finally { state.running = false; state.current = null; }
  }

  // sweep every county name for a portal site we don't know yet (95 small requests)
  async function discover() {
    const have = new Set(sources().map((s) => s.sub));
    const found = [];
    const names = Object.values(TN_COUNTIES);
    for (let i = 0; i < names.length; i += 4) {
      await Promise.all(names.slice(i, i + 4).map(async (county) => {
        const sub = `${county.toLowerCase().replace(/[^a-z]/g, "")}countytn`;
        if (have.has(sub)) return;
        try {
          const r = await ev(sub, `/authentication/getwebsiteuser/${sub}`, { timeout: 20_000 });
          if (r?.CustomerId) { seed.run(sub, up(r.CustomerId), county); found.push(county); }
        } catch { /* no portal for this county */ }
      }));
      await sleep(300);
    }
    settingSet("localDiscoverAt", String(Date.now()));
    return found;
  }

  // =====================================================================================
  //  PDF cache
  // =====================================================================================
  // =====================================================================================
  //  State late reports: the Registry's list, checked on a schedule (statelate.js)
  // =====================================================================================
  const lateState = { running: false, error: null, added: 0, changed: 0 };
  function lateBody(docId) { try { return JSON.parse(db.prepare("SELECT body FROM tn_late_report WHERE id = ?").get(lateIdOf(docId))?.body || "null"); } catch { return null; } }
  // One request brings the whole list. A report not seen before becomes a document for the reader; one
  // whose text has changed is read again; one that lists no money in is stored as read, with nothing in it.
  // `json` is the Registry's answer, for a test or a trial; without it the Registry is asked.
  async function syncStateLate({ json = null } = {}) {
    if (lateState.running) return { error: "Already running." };
    Object.assign(lateState, { running: true, error: null });
    try {
      const list = parseLateList(json || await lateGet("/becf/search.json", { body: { candidate_or_committee_name: "" } }));
      if (!list.length) throw new Error("The Registry’s list of late reports came back empty.");
      const now = Date.now();
      let added = 0, changed = 0;
      tx(() => {
        const old = db.prepare("SELECT body FROM tn_late_report WHERE id = ?");
        const put = db.prepare("INSERT INTO tn_late_report (id, name, entered, submitted, body, first_seen, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name, entered = excluded.entered, submitted = excluded.submitted, body = excluded.body, fetched_at = excluded.fetched_at");
        const doc = db.prepare("INSERT INTO local_doc (doc_id, filer_id, sub, name, doc_type, kind, submitted, efiled, extract_status, extract_method, pages, flags, first_seen, extracted_at) VALUES (?, NULL, ?, ?, 'Interim report filed online', 'interim', ?, 0, ?, ?, ?, ?, ?, ?) ON CONFLICT(doc_id) DO NOTHING");
        const again = db.prepare("UPDATE local_doc SET extract_status = 'none', name = ?, submitted = ? WHERE doc_id = ? AND extract_status IN ('done','failed')");
        for (const x of list) {
          const body = JSON.stringify(x.body), was = old.get(x.id), empty = lateEmpty(x.body);
          put.run(x.id, x.name, x.entered, x.submitted, body, now, now);
          if (!was) { doc.run(lateDocId(x.id), STATE_LATE, x.name, x.submitted, empty ? "done" : "none", empty ? "typed" : null, empty ? 1 : null, empty ? "[]" : null, now, empty ? now : null); added++; }
          else if (was.body !== body) { again.run(x.name, x.submitted, lateDocId(x.id)); changed++; }
        }
        db.prepare("UPDATE local_source SET docs = (SELECT COUNT(*) FROM local_doc WHERE sub = ?), synced_at = ?, error = NULL WHERE sub = ?").run(STATE_LATE, now, STATE_LATE);
      });
      settingSet("stateLateAt", String(now));
      Object.assign(lateState, { added, changed });
      if (added || changed) console.log(`[state late] ${added} new late report${added === 1 ? "" : "s"}${changed ? `, ${changed} changed` : ""} of ${list.length} on the Registry’s list`);
      return { ok: true, listed: list.length, added, changed };
    } catch (e) {
      lateState.error = e.message;
      try { db.prepare("UPDATE local_source SET error = ? WHERE sub = ?").run(String(e.message).slice(0, 300), STATE_LATE); } catch { /* closing */ }
      console.warn("[state late]", e.message);
      return { error: e.message };
    } finally { lateState.running = false; }
  }
  const lateStatus = () => ({ at: Number(settingGet("stateLateAt") || 0) || null, running: lateState.running, error: lateState.error, added: lateState.added, source: `${LATE_URL}/public/searchbecf`,
    reports: db.prepare("SELECT COUNT(*) n, SUM(extract_status = 'done') read, SUM(extract_status = 'none') waiting, SUM(extract_status = 'failed') failed FROM local_doc WHERE sub = ?").get(STATE_LATE) });

  async function lateGet(pathname, { binary = false, body = null } = {}) {
    const r = await fetch(`${LATE_URL}${pathname}`, { method: body ? "POST" : "GET", headers: { "user-agent": UA, accept: binary ? "application/pdf" : "application/json", ...(body ? { "content-type": "application/json;charset=UTF-8" } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(120_000) });
    if (!r.ok) throw new Error(`${new URL(LATE_URL).hostname} → HTTP ${r.status}`);
    return binary ? Buffer.from(await r.arrayBuffer()) : r.json();
  }
  async function pdfPath(doc) {
    if (doc.sub === UPLOADS) {
      const up0 = path.join(UPLOAD_DIR, `${doc.doc_id}.pdf`);
      if (!fs.existsSync(up0)) throw new Error("The uploaded file is no longer on disk.");
      return up0;
    }
    const onSite = sites.of(doc); // a report from a county's own site: its PDF may already be in hand
    if (onSite) { const kept = sites.kept(doc.doc_id); if (kept) return kept; }
    fs.mkdirSync(PDF_DIR, { recursive: true });
    const file = path.join(PDF_DIR, `${doc.doc_id}.pdf`);
    if (fs.existsSync(file) && fs.statSync(file).size > 500) { const t = new Date(); try { fs.utimesSync(file, t, t); } catch { /* read-only */ } return file; }
    const buf = onSite ? await sites.pdf(doc) : doc.sub === STATE_LATE ? await lateGet(`/becf/pdfview/${encodeURIComponent(lateIdOf(doc.doc_id))}`, { binary: true }) : await ev(doc.sub, `/documents/${doc.doc_id}/viewfinalredactedpdf`, { binary: true });
    if (buf.subarray(0, 4).toString("latin1") !== "%PDF") throw new Error(onSite ? "The county’s site did not return a PDF for this report." : doc.sub === STATE_LATE ? "The Registry did not return a PDF for this report." : "The portal did not return a PDF for this document.");
    fs.writeFileSync(file, buf);
    prunePdfs();
    return file;
  }
  function prunePdfs() {
    try {
      const files = fs.readdirSync(PDF_DIR).map((f) => { const s = fs.statSync(path.join(PDF_DIR, f)); return { f, size: s.size, at: s.mtimeMs }; }).sort((a, b) => b.at - a.at);
      let total = 0;
      for (const x of files) { total += x.size; if (total > PDF_CACHE_MAX) fs.unlinkSync(path.join(PDF_DIR, x.f)); }
    } catch { /* cache dir missing */ }
  }

  // =====================================================================================
  //  Reading PDFs (text layer or OCR) — one document at a time
  // =====================================================================================
  const ownModels = () => {
    let saved = {};
    try { saved = JSON.parse(settingGet("localRead") || "null") || {}; } catch { /* defaults */ }
    // Defaults changed in December 2026: an Ollama update left the first pair (gemma4:31b and
    // mistral-small3.2) unable to load. These two load, read images, and come from different
    // families, which is what makes the second reading worth having. Choose others on the Local page.
    return { vision: process.env.LOCAL_OCR_MODEL || "gemma4:26b-a4b", verify: process.env.LOCAL_OCR_VERIFY_MODEL || "qwen3.8:27b", text: process.env.LOCAL_TEXT_MODEL || "gemma4:26b-a4b", ...saved };
  };
  // When another program shares the Ollama server, its model reads everything here (sharedmodel.js),
  // and the reader's own choices wait unused. There is then no second model, so a scanned page gets
  // its second reading from the same model looking at a sharper picture (`again`, see localread.js).
  const models = () => { const m = shared.current(); return m ? { vision: m, verify: "", text: m, shared: true, again: true } : ownModels(); };
  const askOptsFor = async (m) => (m.shared ? { shared: true, numCtx: await shared.numCtx(m.vision) } : {});
  // models this app itself asked for before a switch: still in memory for a while, and nobody else's
  const ownNames = () => [...new Set([...Object.values(ownModels()), settingGet("ollama_model"), settingGet("agent_model"), process.env.OLLAMA_MODEL, process.env.OLLAMA_TOOL_MODEL].filter((x) => typeof x === "string" && x))];
  const reader = { running: false, stop: false, done: 0, total: 0, current: null, startedAt: null, errors: [], last: null, auto: false, note: null, modelDown: null };
  // reports asked for by hand, ahead of the background queue; kept in the settings table (asked.js)
  const asked = createAsked({ get: settingGet, set: settingSet });
  const readerState = () => ({ ...reader, priority: asked.list(), asked: asked.status() });
  // Background reading (off until switched on under Local → Counties and reader). The reader used to
  // read one batch and stop, and nothing started it again — so after the first evening it sat idle
  // for weeks. With this on it keeps going until nothing is left, resumes after a restart, and can be
  // limited to certain hours because the models share the machine with everything else.
  const autoCfg = () => {
    let saved = {};
    try { saved = JSON.parse(settingGet("localReaderAuto") || "null") || {}; } catch { /* defaults */ }
    return { enabled: false, subs: [], since: "", includeEfiled: false, fromHour: null, toHour: null, ...saved };
  };
  const localHour = () => Number(new Intl.DateTimeFormat("en-US", { timeZone: process.env.LOCAL_TZ || "America/New_York", hour: "numeric", hourCycle: "h23" }).format(new Date()));
  const autoOpts = (cfg = autoCfg()) => ({ auto: true, subs: cfg.subs?.length ? cfg.subs : null, includeEfiled: !!cfg.includeEfiled, since: cfg.since || "" });

  function storeReading(doc, out) {
    tx(() => {
      // (a state late row a person has ruled on is kept as well: it stands as 'repeat' with the time of the ruling)
      db.prepare("DELETE FROM local_item WHERE doc_id = ? AND source != 'portal' AND review NOT IN ('approved','edited','rejected') AND NOT (review = 'repeat' AND reviewed_at IS NOT NULL)").run(doc.doc_id);
      const reviewed = new Set(db.prepare("SELECT kind, norm, amount, date FROM local_item WHERE doc_id = ? AND source != 'portal'").all(doc.doc_id).map((r) => `${r.kind}|${r.norm}|${r.amount}|${r.date}`));
      const portal = db.prepare("SELECT id, kind, norm, amount, date FROM local_item WHERE doc_id = ? AND source = 'portal'").all(doc.doc_id);
      const used = new Set();
      const enrich = db.prepare("UPDATE local_item SET address = COALESCE(?, address), city = COALESCE(?, city), state = COALESCE(?, state), zip = COALESCE(?, zip), occupation = COALESCE(?, occupation), employer = COALESCE(?, employer), purpose = COALESCE(?, purpose), page = ? WHERE id = ?");
      const fillDate = db.prepare("UPDATE local_item SET date = COALESCE(date, ?), page = COALESCE(page, ?) WHERE id = ?");
      const countAmt = (list, kind, amount) => list.filter((x) => x.kind === kind && Math.abs(x.amount - amount) < 0.005).length;
      const ins = db.prepare(`INSERT INTO local_item (doc_id, sub, filer_id, kind, name, norm, recipient, office, date, amount, source, address, city, state, zip, occupation, employer, purpose, page, confidence, flags, review)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      const filer = doc.filer_id ? db.prepare("SELECT display, office FROM local_filer WHERE filer_id = ?").get(doc.filer_id) : null;
      const docFlags = [...out.flags];
      let unmatched = 0;
      for (const r of out.rows) {
        const norm = normName(r.name);
        if (portal.length) {
          // the portal already holds this report's rows: the PDF only adds address / employer / purpose
          const lastTok = norm.split(" ")[0];
          const sameAmt = (p) => !used.has(p.id) && p.kind === r.kind && Math.abs(p.amount - r.amount) < 0.005;
          const named = portal.find((p) => sameAmt(p) && (p.date === r.date || !r.date || !p.date) && (p.norm === norm || (lastTok && p.norm.includes(lastTok))));
          // same amount on the same date, or the only entry of that amount on both sides: the same entry, but the names differ
          const loose = named ? null : portal.find((p) => sameAmt(p) && ((r.date && p.date === r.date) || (countAmt(portal, r.kind, r.amount) === 1 && countAmt(out.rows, r.kind, r.amount) === 1)));
          const hit = named || loose;
          if (named && r.review === "ok") { used.add(hit.id); enrich.run(r.address, r.city, r.state, r.zip, r.occupation, r.employer, r.purpose, r.page, hit.id); fillDate.run(r.date, r.page, hit.id); continue; }
          if (loose && r.review === "ok") { used.add(hit.id); fillDate.run(r.date, r.page, hit.id); continue; } // the portal's name stands; only the missing date is taken
          if (hit) { used.add(hit.id); continue; } // a doubtful reading never overrides the filer's own structured entry
          unmatched++;
          r.flags = [...r.flags, "not_in_portal_data"]; r.review = "pending";
        }
        if (reviewed.has(`${r.kind}|${norm}|${r.amount}|${r.date}`)) continue; // a person already ruled on this row
        ins.run(doc.doc_id, doc.sub, doc.filer_id, r.kind, r.name, norm, filer?.display || (doc.sub === STATE_LATE ? doc.name : null), filer?.office || null, r.date, r.amount, r.source || (out.method === "text" ? "pdf-text" : "ocr"),
          r.address, r.city, r.state, r.zip, r.occupation, r.employer, r.purpose, r.page, r.confidence, JSON.stringify(r.flags), r.review);
      }
      if (unmatched) docFlags.push(`${unmatched} row${unmatched === 1 ? "" : "s"} read from the PDF are not in the portal's data`);
      // figures a person already confirmed are kept across a re-read
      const prev = (() => { try { return JSON.parse(db.prepare("SELECT totals FROM local_doc WHERE doc_id = ?").get(doc.doc_id)?.totals || "null"); } catch { return null; } })();
      const totals = prev?.confirmedBy === "person" ? prev : out.totals;
      const flagsOut = prev?.confirmedBy === "person" ? docFlags.filter((f) => !/summary figure/.test(f)) : docFlags;
      db.prepare("UPDATE local_doc SET extract_status = 'done', extract_method = ?, pages = ?, totals = ?, period_start = ?, period_end = ?, flags = ?, needs_review = ?, error = NULL, extracted_at = ? WHERE doc_id = ?")
        .run(out.method, out.pages, totals ? JSON.stringify(totals) : null, out.periodStart, out.periodEnd, JSON.stringify(flagsOut), flagsOut.length || (totals && !totals.verified) ? 1 : 0, Date.now(), doc.doc_id);
    });
  }
  async function readOne(doc) {
    db.prepare("UPDATE local_doc SET extract_status = 'reading' WHERE doc_id = ?").run(doc.doc_id);
    try {
      // a state late report is read from what the filer typed; everything else from its PDF
      const typed = doc.sub === STATE_LATE ? lateBody(doc.doc_id) : null;
      if (doc.sub === STATE_LATE && !typed) throw new Error("The text of this late report is no longer on file.");
      const file = typed ? null : await pdfPath(doc);
      await shared.model(); // a switch made in the other program is followed from the next report on
      const m = models();
      const out = typed ? await readTyped(typed, { models: m, isStopped: () => reader.stop, askOpts: await askOptsFor(m), blank: typedBlank, ...(askFn ? { askFn } : {}) }) : await readDocument(file, { models: m, isStopped: () => reader.stop, askOpts: await askOptsFor(m) });
      if (out.stopped) { db.prepare("UPDATE local_doc SET extract_status = 'none' WHERE doc_id = ?").run(doc.doc_id); return null; }
      // never counted here: the same gift is in the candidate's full state report
      if (typed) for (const r of out.rows) if (r.review === "ok") { r.review = "repeat"; r.flags = [...r.flags, COUNTED_BY_STATE]; }
      storeReading(doc, out);
      if (doc.filer_id) { try { markRepeats({ filerId: doc.filer_id }); } catch (e) { console.warn("[local repeats]", e.message); } }
      // a kept copy of a county-site report has done its work: it moves to the ordinary cache, which is pruned by size
      if (file && sites.kept(doc.doc_id) === file) { try { fs.mkdirSync(PDF_DIR, { recursive: true }); fs.renameSync(file, path.join(PDF_DIR, `${doc.doc_id}.pdf`)); prunePdfs(); } catch { sites.done(doc.doc_id); } }
      return out;
    } catch (e) {
      db.prepare("UPDATE local_doc SET extract_status = 'failed', error = ? WHERE doc_id = ?").run(String(e.message).slice(0, 300), doc.doc_id);
      throw e;
    }
  }
  // ---- followed accounts ----
  // Followed here (one account, or every account for an office in a county), or a federal or state
  // candidate on the app's other watchlists who has a local account under the same first and last
  // name. The last kind is a guess by name, good enough to decide what is read sooner.
  const officeKey = (v) => up(v);
  const followKey = { filer: (id) => `F|${id}`, race: (sub, office) => `R|${sub}|${officeKey(office)}` };
  let followMemo = null;
  const firstLast = (name) => { // "BURKE, KRISTI" and "TAMMY ALBRIGHT" → [first, last]
    const [a, b] = String(name || "").split(","), w = normName(b ? `${b} ${a}` : a).split(" ").filter(Boolean);
    return w.length > 1 ? [w[0], b ? normName(a) : w[w.length - 1]] : null;
  };
  function followed() {
    if (followMemo && Date.now() - followMemo.at < 60_000) return followMemo;
    const ids = new Map(), list = []; // filer id → why
    const add = (entry, filers) => { for (const f of filers) if (!ids.has(f.filer_id)) ids.set(f.filer_id, entry.kind); list.push({ ...entry, filerIds: filers.map((f) => f.filer_id) }); };
    for (const w of db.prepare("SELECT * FROM local_follow ORDER BY added_at").all()) {
      if (w.kind === "filer") {
        const f = db.prepare("SELECT filer_id, display, office, county FROM local_filer WHERE filer_id = ?").get(w.filer_id);
        if (f) add({ key: w.key, kind: "filer", name: f.display, office: f.office, county: f.county, sub: w.sub }, [f]);
      } else {
        const list2 = db.prepare("SELECT filer_id, office, county FROM local_filer WHERE sub = ? AND office IS NOT NULL").all(w.sub).filter((f) => officeKey(f.office) === w.office);
        add({ key: w.key, kind: "race", name: list2[0]?.office || w.office, office: list2[0]?.office || w.office, county: sourceOf(w.sub)?.county || "", sub: w.sub }, list2);
      }
    }
    const watched = (t) => { try { return db.prepare(`SELECT name FROM ${t}`).all(); } catch { return []; } };
    for (const { name } of [...watched("cand_watch"), ...watched("tn_watch")]) {
      const p = firstLast(name);
      if (!p) continue;
      const hits = db.prepare("SELECT filer_id, first, last, display, office, county, sub FROM local_filer WHERE UPPER(last) = ?").all(p[1]).filter((f) => normName(f.first).split(" ")[0] === p[0] && !ids.has(f.filer_id));
      if (hits.length) add({ key: `W|${normName(name)}`, kind: "watchlist", name: hits[0].display, office: [...new Set(hits.map((h) => h.office).filter(Boolean))].join(", "), county: [...new Set(hits.map((h) => h.county))].join(", "), sub: hits[0].sub }, hits);
    }
    followMemo = { at: Date.now(), ids, list, json: JSON.stringify([...ids.keys()]) };
    return followMemo;
  }
  const followJson = () => followed().json;
  let progressMemo = null;
  function followChanged() {
    followMemo = null; progressMemo = null;
    reader.repick = true; // the batch in hand was chosen before: finish the current report, then choose again
    kickReader();
  }
  // How far along is the reading, at what pace, and when is each part done?
  function progress() {
    if (progressMemo && Date.now() - progressMemo.at < 15_000) return progressMemo.value;
    const now = Date.now(), cfg = autoCfg(), o = autoOpts(cfg), { where, args } = docFilter(o), q = queueOrder(), f = followed();
    const waiting = db.prepare(`SELECT sub, filer_id FROM local_doc WHERE ${where} ORDER BY ${q.order}`).all(...args, ...q.args).map((d) => ({ ...d, followed: f.ids.has(d.filer_id) }));
    const p = db.prepare("SELECT COUNT(*) n, MIN(extracted_at) first FROM local_doc WHERE extracted_at > ?").get(now - 3 * DAY);
    const days = p.n ? Math.max((now - p.first) / DAY, 0.25) : 0;
    const perDay = p.n >= 10 ? Math.round(p.n / days) : null; // too few readings say nothing about the pace
    const dates = queueDates(waiting, cfg.enabled ? perDay : null, now);
    const bySub = {};
    for (const r of db.prepare("SELECT sub, COUNT(*) paper, SUM(extract_status = 'done') read, SUM(extract_status = 'failed') failed FROM local_doc WHERE kind IN ('cfd','interim') AND efiled = 0 GROUP BY sub").all())
      bySub[r.sub] = { paper: r.paper, read: r.read, failed: r.failed, waiting: 0, doneAt: dates.subs[r.sub] ?? null };
    for (const d of waiting) if (bySub[d.sub]) bySub[d.sub].waiting++;
    const one = db.prepare("SELECT COUNT(*) reports, SUM(extract_status = 'done' OR efiled = 1) read FROM local_doc WHERE filer_id IN (SELECT value FROM json_each(?)) AND kind IN ('cfd','interim')");
    const follows = f.list.map(({ filerIds, ...w }) => {
      const c = one.get(JSON.stringify(filerIds)), mine = new Set(filerIds);
      return { ...w, accounts: filerIds.length, filerId: filerIds.length === 1 ? filerIds[0] : null, reports: c.reports || 0, read: c.read || 0,
        waiting: waiting.filter((d) => mine.has(d.filer_id)).length, doneAt: Math.max(0, ...filerIds.map((id) => dates.filers[id] || 0)) || null };
    });
    const value = { perDay, days: Math.round(days * 10) / 10, waiting: waiting.length, doneAt: dates.all, followedWaiting: waiting.filter((d) => d.followed).length, followedDoneAt: dates.followed, subs: bySub, follows };
    progressMemo = { at: now, value };
    return value;
  }

  // Order: accounts the user follows first; then reports with no structured data (their contents exist
  // nowhere else), newest first; then e-filed reports, where the PDF only adds addresses, employers
  // and totals. Within each group the user's own counties come first.
  function docFilter({ subs, filerId, includeEfiled = true, retryFailed = false, since = "", auto = false }) {
    const where = ["kind IN ('cfd','interim')", retryFailed ? "extract_status IN ('none','failed')" : "extract_status = 'none'"], args = [];
    const limits = [], limitArgs = []; // which counties, and how far back
    if (filerId) { where.push("filer_id = ?"); args.push(filerId); }
    else if (subs?.length) { limits.push(`sub IN (${subs.map(() => "?").join(",")})`); limitArgs.push(...subs); }
    if (!includeEfiled) where.push("efiled = 0");
    if (/^\d{4}-\d{2}-\d{2}$/.test(since)) { limits.push("(submitted >= ? OR (length(submitted) = 4 AND submitted >= ?))"); limitArgs.push(since, since.slice(0, 4)); } // a county-site report may be known only by its year
    if (limits.length) { // the background reader reads a followed account in full, whatever its date or county
      where.push(auto ? `((${limits.join(" AND ")}) OR filer_id IN (SELECT value FROM json_each(?)) OR sub = ?)` : limits.join(" AND "));
      args.push(...limitArgs, ...(auto ? [followJson(), STATE_LATE] : []));
    }
    return { where: where.join(" AND "), args };
  }
  // followed accounts, then the user's own counties, then the rest; newest first within each
  const queueOrder = () => {
    const home = homeSubs();
    return { order: `CASE WHEN filer_id IN (SELECT value FROM json_each(?)) THEN 0 ELSE 1 END, CASE WHEN kind = 'interim' THEN 0 ELSE 1 END, efiled ASC, ${home.length ? `CASE WHEN sub IN (${home.map(() => "?").join(",")}) THEN 0 ELSE 1 END` : "0"}, submitted DESC, doc_id`, args: [followJson(), ...home] };
  };
  function pickDocs(o) {
    if (o.docIds?.length) return db.prepare(`SELECT * FROM local_doc WHERE doc_id IN (${o.docIds.map(() => "?").join(",")})`).all(...o.docIds);
    const { where, args } = docFilter(o), q = queueOrder();
    return db.prepare(`SELECT * FROM local_doc WHERE ${where} ORDER BY ${q.order} LIMIT ?`).all(...args, ...q.args, Math.max(1, Math.min(5000, o.limit ?? 50)));
  }
  const waitingCount = (o) => { const { where, args } = docFilter(o); return db.prepare(`SELECT COUNT(*) n FROM local_doc WHERE ${where}`).get(...args).n; };
  const failCount = new Map(); // docId → failures since the app started: a report that keeps failing is left as failed
  async function runReader(opts) {
    if (reader.running) return;
    const auto = !!opts.auto;
    Object.assign(reader, { running: true, stop: false, done: 0, total: 0, current: null, startedAt: Date.now(), errors: [], last: null, auto, note: null });
    let streak = []; // reports that failed one after another
    const one = async (doc) => {
      reader.current = { docId: doc.doc_id, name: doc.name, sub: doc.sub };
      let how = "read"; // or "stopped", "later" (the model did not answer: not the report's fault), "failed"
      try { if (!(await readOne(doc))) how = "stopped"; streak = []; }
      catch (e) {
        reader.errors.push(`${doc.name || doc.doc_id}: ${e.message}`.slice(0, 200)); if (reader.errors.length > 30) reader.errors.shift();
        const model = /reading model did not answer/i.test(e.message); // the model's failure is not held against the report
        const n = (failCount.get(doc.doc_id) || 0) + 1;
        failCount.set(doc.doc_id, n);
        if (model && auto && n < 3) db.prepare("UPDATE local_doc SET extract_status = 'none', error = NULL WHERE doc_id = ? AND extract_status = 'failed'").run(doc.doc_id); // read later, twice at most
        streak.push({ id: doc.doc_id, model });
        how = model && n < 3 ? "later" : "failed"; // a report the model fails on three times is given up on, as before
      }
      reader.done++;
      return how;
    };
    // Three in a row is the machine (model unloaded, portal down, disk), not three bad reports: stop,
    // and put them back so they are read later instead of sitting in "failed".
    const machineTrouble = () => {
      if (streak.length < 3) return false;
      const back = db.prepare("UPDATE local_doc SET extract_status = 'none', error = NULL WHERE doc_id = ? AND extract_status = 'failed'");
      for (const x of streak) if (x.model || (failCount.get(x.id) || 0) < 3) back.run(x.id);
      reader.note = "Stopped: three reports in a row failed, which points at the model or the portal rather than the reports. They are back in the queue.";
      if (streak.every((x) => x.model)) reader.modelDown = { at: Date.now(), model: null, error: reader.errors[reader.errors.length - 1] || "" };
      return true;
    };
    // Before a background run touches any report: do the models it needs actually load?
    const modelsReady = async () => {
      await shared.model();
      const m = models();
      for (const name of [...new Set([m.vision, m.verify, m.text].filter(Boolean))]) {
        const r = await modelLoads(name, m.shared ? await shared.numCtx(name) : 0);
        if (!r.ok) {
          reader.modelDown = { at: Date.now(), model: name, error: r.error };
          reader.note = `The model ${name} does not load in Ollama (${r.error}). Nothing was read. ${m.shared ? `It is the model named by ${shared.url()}; the reader follows it` : `Fix it there (for example: ollama pull ${name}) or choose another model; the reader`} checks again every 30 minutes.`;
          return false;
        }
      }
      reader.modelDown = null;
      return true;
    };
    // Background reading never makes Ollama swap models. While a different large model is in memory
    // for another program and the shared one is not, loading ours would push theirs out, and theirs
    // would push ours out again: so wait, a minute at a time, and say why.
    const giveWay = async () => {
      for (let waited = false; ; waited = true) {
        if (reader.stop) return false;
        const other = models().shared ? await shared.busyWith(ownNames()) : null;
        if (!other) { if (waited) reader.note = null; reader.waitingFor = null; return true; }
        reader.waitingFor = other;
        reader.note = `Waiting: Ollama has ${other} in memory for another program, and loading ${shared.current()} now would push it out. Reading carries on by itself when it is done.`;
        // look again in a minute; a Stop is noticed within a second
        for (let left = Number(process.env.LOCAL_GIVE_WAY_MS || 60_000); left > 0 && !reader.stop; left -= 1000) await new Promise((r) => setTimeout(r, 1000));
      }
    };
    // A report someone asked for by hand goes ahead of the background queue. It leaves the stored
    // list only when its reading has finished: one cut short by Stop or a restart is still first in
    // line next time. false = three reports in a row failed, and the run should end.
    const askedFirst = async () => {
      for (let id, tried = new Set(); !reader.stop && (id = asked.next()) && !tried.has(id);) {
        const d = db.prepare("SELECT * FROM local_doc WHERE doc_id = ?").get(id);
        if (!d) { asked.finish(id, false); continue; }
        if (auto && !(await giveWay())) break;
        reader.total++;
        const how = await one(d);
        if (how === "stopped") break;
        if (how === "later") { tried.add(id); asked.later(id); } // once more on a later pass, behind the others
        else asked.finish(id, how === "read");
        if (machineTrouble()) return false;
      }
      return true;
    };
    try {
      if (!auto) {
        const docs = opts.askedOnly ? [] : pickDocs(opts);
        reader.total = docs.length;
        let trouble = false;
        for (const doc of docs) { if (reader.stop) break; await one(doc); if ((trouble = machineTrouble())) break; }
        if (!trouble) await askedFirst();
      } else {
        if (!(await ollamaUp())) reader.note = "The model server (Ollama) is not answering; it tries again in ten minutes.";
        else if ((await giveWay()) && (await modelsReady())) for (;;) {
          if (reader.stop) break;
          if (!(await askedFirst())) break;
          if (!inReadingHours(autoCfg(), localHour())) { reader.note = "Outside the reading hours; it starts again by itself."; break; }
          if (!(await ollamaUp())) { reader.note = "The model server (Ollama) is not answering; it tries again in ten minutes."; break; }
          reader.repick = false;
          const docs = pickDocs({ ...opts, limit: 10 });
          if (!docs.length) { reader.note = "Nothing left to read with these settings."; break; }
          reader.total = reader.done + waitingCount(opts);
          let halt = false;
          for (const doc of docs) {
            if (reader.stop || reader.repick) break; // repick: someone was followed or unfollowed, so the order has changed
            if (!(await askedFirst())) { halt = true; break; }
            if (!(await giveWay())) break;
            await one(doc);
            if (machineTrouble() || !inReadingHours(autoCfg(), localHour())) { halt = true; break; }
          }
          if (halt) { reader.note ||= "Outside the reading hours; it starts again by itself."; break; }
        }
      }
    } finally {
      reader.last = { at: Date.now(), done: reader.done, total: reader.total, stopped: reader.stop, seconds: Math.round((Date.now() - reader.startedAt) / 1000), auto, note: reader.note };
      reader.running = false; reader.current = null;
    }
  }
  // started 90 seconds after boot and re-checked every ten minutes: this is what makes it resume
  function kickReader() {
    const cfg = autoCfg();
    if (!cfg.enabled || reader.running || !toolsAvailable().pdftotext || !inReadingHours(cfg, localHour())) return false;
    if (reader.modelDown && Date.now() - reader.modelDown.at < 30 * 60_000) return false; // a model that does not load is re-checked every half hour, not every ten minutes
    const opts = autoOpts(cfg);
    if (!waitingCount(opts) && !asked.length) return false;
    runReader(opts).catch((e) => console.warn("[local read]", e.message));
    return true;
  }
  // Reports asked for by hand are read whether or not background reading is switched on. With it on,
  // they wait for the background run (its hours, its model check); with it off, they get a run of their own.
  function readAsked() {
    if (reader.running || kickReader()) return true;
    if (autoCfg().enabled || !asked.length || !toolsAvailable().pdftotext) return false;
    runReader({ askedOnly: true }).catch((e) => console.warn("[local read]", e.message));
    return true;
  }
  if (!REHEARSAL) setTimeout(() => { try { readAsked(); } catch (e) { console.warn("[local read]", e.message); } }, 90_000).unref();
  if (!REHEARSAL) setInterval(() => { try { readAsked(); } catch (e) { console.warn("[local read]", e.message); } }, 600_000).unref();

  // =====================================================================================
  //  Routes
  // =====================================================================================
  const reviewCounts = () => Object.fromEntries(db.prepare("SELECT sub, COUNT(*) n FROM local_item WHERE review = 'pending' GROUP BY sub").all().map((r) => [r.sub, r.n]));
  const reviewDocs = () => Object.fromEntries(db.prepare("SELECT sub, COUNT(*) n FROM local_doc d WHERE needs_review = 1 OR EXISTS (SELECT 1 FROM local_item i WHERE i.doc_id = d.doc_id AND i.review = 'pending') GROUP BY sub").all().map((r) => [r.sub, r.n]));
  app.get("/api/tn/local/sources", (_req, res) => {
    const pending = reviewCounts(), pendingDocs = reviewDocs();
    const read = Object.fromEntries(db.prepare("SELECT sub, SUM(extract_status = 'done') done, SUM(kind IN ('cfd','interim')) reports, SUM(kind IN ('cfd','interim') AND efiled = 0) paper, SUM(extract_status = 'failed') failed FROM local_doc GROUP BY sub").all().map((r) => [r.sub, r]));
    res.json({
      sources: sources().filter((s) => s.sub !== STATE_LATE).map((s) => ({ sub: s.sub, county: s.county, syncedAt: s.synced_at, error: s.error, filers: s.filers, docs: s.docs, contribs: s.contribs, dists: s.dists,
        reports: read[s.sub]?.reports || 0, paper: read[s.sub]?.paper || 0, read: read[s.sub]?.done || 0, failed: read[s.sub]?.failed || 0, pending: pending[s.sub] || 0, reviewDocs: pendingDocs[s.sub] || 0,
        url: publicUrl(s.sub), uploads: s.sub === UPLOADS, site: !!siteOf(s.sub) })),
      sync: { running: state.running, done: state.done, total: state.total, current: state.current, errors: state.errors.slice(0, 5), at: Number(settingGet("localSyncAt") || 0) || null },
      reader: { ...readerState(), tools: toolsAvailable(), models: models(), autoCfg: autoCfg(), hourNow: localHour(), inHours: inReadingHours(autoCfg(), localHour()), waitingAuto: waitingCount(autoOpts()) },
      home: homeSubs(), progress: progress(),
    });
  });
  // ---- follow: read these first, and say when they file something new ----
  app.get("/api/tn/local/follows", (_req, res) => { const p = progress(); res.json({ follows: p.follows, perDay: p.perDay, waiting: p.followedWaiting, doneAt: p.followedDoneAt }); });
  app.post("/api/tn/local/follow", (req, res) => {
    const b = req.body || {}, on = b.on !== false;
    let row;
    if (b.filerId) {
      const f = db.prepare("SELECT filer_id, sub FROM local_filer WHERE filer_id = ?").get(up(b.filerId));
      if (!f) return fail(res, 404, "No such local filer.");
      row = { key: followKey.filer(f.filer_id), kind: "filer", sub: f.sub, filerId: f.filer_id, office: null };
    } else {
      const sub = qstr(b.sub), office = officeKey(qstr(b.office));
      if (!sourceOf(sub) || !office) return fail(res, 400, "Give a candidate or committee, or a county and an office.");
      if (on && !db.prepare("SELECT office FROM local_filer WHERE sub = ? AND office IS NOT NULL").all(sub).some((f) => officeKey(f.office) === office)) return fail(res, 404, "Nobody has filed for that office in that county.");
      row = { key: followKey.race(sub, office), kind: "race", sub, filerId: null, office };
    }
    if (on) db.prepare("INSERT OR IGNORE INTO local_follow (key, kind, sub, filer_id, office, added_at) VALUES (?, ?, ?, ?, ?, ?)").run(row.key, row.kind, row.sub, row.filerId, row.office, Date.now());
    else db.prepare("DELETE FROM local_follow WHERE key = ?").run(row.key);
    followChanged();
    res.json({ ok: true, following: on, follows: progress().follows });
  });
  const homeSubs = () => { try { const v = JSON.parse(settingGet("localHome") || "null"); if (Array.isArray(v)) return v; } catch { /* default */ } return ["washingtoncountytn"]; };
  app.post("/api/tn/local/home", (req, res) => {
    const valid = new Set(sources().map((s) => s.sub));
    const subs = (Array.isArray(req.body?.subs) ? req.body.subs : []).filter((s) => valid.has(s)).slice(0, 20);
    settingSet("localHome", JSON.stringify(subs));
    res.json({ ok: true, home: subs });
  });
  app.post("/api/tn/local/sync", (req, res) => {
    if (state.running) return res.json({ running: true });
    const subs = Array.isArray(req.body?.subs) && req.body.subs.length ? req.body.subs.map(String) : null;
    sync({ subs }).catch((e) => console.warn("[local sync]", e.message));
    res.json({ started: true });
  });
  app.post("/api/tn/local/discover", async (_req, res) => {
    try { res.json({ found: await discover() }); } catch (e) { fail(res, 502, e.message); }
  });

  // ---- filers ----
  app.get("/api/tn/local/filers", (req, res) => {
    const sub = qstr(req.query.sub), q = normName(qstr(req.query.q)), office = qstr(req.query.office), active = req.query.active === "1", cycle = isCycle(qstr(req.query.cycle)) ? qstr(req.query.cycle) : "";
    const where = [], args = [], fol = followed();
    if (req.query.followed === "1") { where.push("f.filer_id IN (SELECT value FROM json_each(?))"); args.push(fol.json); }
    const several = sub ? [] : countiesOf(req.query.counties); // the counties picked on the map, when they are not one county's own list
    if (sub) { where.push("f.sub = ?"); args.push(sub); }
    else if (several.length) { where.push(IN_COUNTIES("f.county")); args.push(JSON.stringify(several)); }
    if (q) { for (const tok of q.split(" ").slice(0, 4)) { where.push("(f.norm LIKE ? OR UPPER(f.office) LIKE ?)"); args.push(`%${tok}%`, `%${tok}%`); } }
    if (office) { where.push("f.office = ?"); args.push(office); }
    if (active) where.push("f.status IN ('Active','Unlisted')");
    const w = where.length ? `WHERE ${where.join(" AND ")}` : "";
    // Raised and spent come from the stored figures (server/rollup.js) for the app's period, the same ones every
    // other page shows. While the index is being built the rows are added up here over every year instead.
    const byMoney = q || sub || several.length;
    let rows = db.prepare(`
      SELECT f.filer_id id, f.sub, f.county, f.display name, f.office, f.filer_type type, f.status,
        (SELECT COUNT(*) FROM local_doc d WHERE d.filer_id = f.filer_id) docs,
        (SELECT MAX(submitted) FROM local_doc d WHERE d.filer_id = f.filer_id) latest,
        (SELECT COUNT(*) FROM local_item i WHERE i.filer_id = f.filer_id AND i.review = 'pending') pending
      FROM local_filer f ${w} ORDER BY latest DESC${byMoney ? "" : " LIMIT 400"}`).all(...args);
    const rolls = rollup?.many("local", rows.map((r) => r.id), cycle) || null;
    if (rolls) rows = rows.map((r) => { const x = rolls.get(r.id); return { ...r, raised: x?.itemizedIn || 0, spent: x?.itemizedOut || 0, reportedIn: x?.reportedIn ?? null, reports: x?.reports || 0, listed: x?.listed || 0 }; });
    else {
      const sum = db.prepare(`SELECT COALESCE(SUM(CASE WHEN kind IN ('contribution','inkind') THEN amount END), 0) raised, COALESCE(SUM(CASE WHEN kind = 'expenditure' THEN amount END), 0) spent FROM local_item WHERE filer_id = ? AND review IN ${COUNTED}`);
      rows = rows.map((r) => ({ ...r, ...sum.get(r.id) }));
    }
    if (byMoney) rows = rows.sort((a, b) => b.raised - a.raised || String(b.latest || "").localeCompare(String(a.latest || ""))).slice(0, 400);
    const total = db.prepare(`SELECT COUNT(*) n FROM local_filer f ${w}`).get(...args).n;
    const offices = sub ? db.prepare("SELECT office, COUNT(*) n FROM local_filer WHERE sub = ? AND office IS NOT NULL GROUP BY office ORDER BY n DESC, office LIMIT 200").all(sub) : [];
    const races = new Set(fol.list.filter((w) => w.kind === "race" && w.sub === sub).map((w) => officeKey(w.office)));
    res.json({ period: periodOf(rolls ? cycle : ""), filers: rows.map((r) => ({ ...r, followed: fol.ids.get(r.id) || null })), total, offices: offices.map((o) => ({ ...o, followed: races.has(officeKey(o.office)) })), following: fol.ids.size });
  });
  app.get("/api/tn/local/filer/:id", (req, res) => {
    const id = up(req.params.id);
    const f = db.prepare("SELECT * FROM local_filer WHERE filer_id = ?").get(id);
    if (!f) return fail(res, 404, "No such local filer.");
    const docs = db.prepare(`SELECT d.doc_id id, d.name, d.doc_type type, d.kind, d.submitted, d.efiled, d.extract_status status, d.extract_method method, d.pages, d.totals, d.period_start, d.period_end, d.flags, d.error,
      (SELECT COUNT(*) FROM local_item i WHERE i.doc_id = d.doc_id) items, (SELECT COUNT(*) FROM local_item i WHERE i.doc_id = d.doc_id AND i.review = 'pending') pending
      FROM local_doc d WHERE d.filer_id = ? ORDER BY d.submitted DESC`).all(id)
      .map((d) => ({ ...d, totals: d.totals ? JSON.parse(d.totals) : null, flags: d.flags ? JSON.parse(d.flags) : [] }));
    // the app's period: a row belongs to the cycle of its own date, or of the report it is in (server/rollup.js)
    const cycle = isCycle(qstr(req.query.cycle)) ? qstr(req.query.cycle) : "", rowsOf = "local_item i LEFT JOIN local_doc d ON d.doc_id = i.doc_id", inPeriod = cycle ? ` AND ${localCycleSql("i", "d")} = '${cycle}'` : "";
    const donors = db.prepare(`SELECT MAX(i.name) name, i.norm, SUM(i.amount) total, COUNT(*) n, MIN(i.date) first, MAX(i.date) last, MAX(i.city) city, MAX(i.state) state, MAX(i.zip) zip, MAX(i.employer) employer, MAX(i.occupation) occupation,
        SUM(i.kind = 'inkind') inkind, SUM(i.source != 'portal') machine, SUM(i.review = 'ok' AND i.flags LIKE '%${NO_TOTAL}%') noTotal
      FROM ${rowsOf} WHERE i.filer_id = ? AND i.kind IN ('contribution','inkind') AND i.review IN ${COUNTED}${inPeriod} GROUP BY i.norm ORDER BY total DESC LIMIT 2000`).all(id);
    const payees = db.prepare(`SELECT MAX(i.name) name, SUM(i.amount) total, COUNT(*) n, MAX(i.purpose) purpose FROM ${rowsOf} WHERE i.filer_id = ? AND i.kind = 'expenditure' AND i.review IN ${COUNTED}${inPeriod} GROUP BY i.norm ORDER BY total DESC LIMIT 500`).all(id);
    const loans = db.prepare(`SELECT i.name, i.date, i.amount, i.source FROM ${rowsOf} WHERE i.filer_id = ? AND i.kind = 'loan' AND i.review IN ${COUNTED}${inPeriod} ORDER BY i.date DESC LIMIT 100`).all(id);
    const sums = db.prepare(`SELECT SUM(CASE WHEN i.kind IN ('contribution','inkind') AND i.review IN ${COUNTED} THEN i.amount END) raised, SUM(CASE WHEN i.kind = 'expenditure' AND i.review IN ${COUNTED} THEN i.amount END) spent,
      SUM(CASE WHEN i.kind = 'loan' AND i.review IN ${COUNTED} THEN i.amount END) loans, SUM(i.review = 'pending') pending, SUM(CASE WHEN i.review = 'pending' THEN i.amount END) pendingAmt,
      SUM(i.review = 'repeat') repeats, SUM(CASE WHEN i.review = 'repeat' THEN i.amount END) repeatAmt,
      SUM(i.review = 'ok' AND i.flags LIKE '%${NO_TOTAL}%') noTotal, SUM(CASE WHEN i.review = 'ok' AND i.flags LIKE '%${NO_TOTAL}%' THEN i.amount END) noTotalAmt FROM ${rowsOf} WHERE i.filer_id = ?${inPeriod}`).get(id);
    const reports = docs.filter((d) => d.kind === "cfd" || d.kind === "interim");
    res.json({
      filer: { id: f.filer_id, sub: f.sub, county: f.county, name: f.display, first: f.first, last: f.last, office: f.office, type: f.filer_type, status: f.status,
        url: publicUrl(f.sub), site: !!siteOf(f.sub) },
      period: periodOf(cycle), roll: rollup?.one("local", f.filer_id, cycle) || null, cycles: (rollup?.cyclesOf("local", f.filer_id) || []).map((r) => r.cycle).filter(Boolean),
      totals: { raised: sums.raised || 0, spent: sums.spent || 0, loans: sums.loans || 0, pending: sums.pending || 0, pendingAmt: sums.pendingAmt || 0, repeats: sums.repeats || 0, repeatAmt: sums.repeatAmt || 0, noTotal: sums.noTotal || 0, noTotalAmt: sums.noTotalAmt || 0 },
      follow: { filer: !!db.prepare("SELECT 1 FROM local_follow WHERE key = ?").get(followKey.filer(f.filer_id)), race: !!(f.office && db.prepare("SELECT 1 FROM local_follow WHERE key = ?").get(followKey.race(f.sub, f.office))),
        watchlist: followed().ids.get(f.filer_id) === "watchlist" },
      coverage: { reports: reports.length, structured: reports.filter((d) => d.efiled).length, read: reports.filter((d) => d.status === "done").length,
        unread: reports.filter((d) => !d.efiled && d.status !== "done").length },
      docs, donors, payees, loans,
    });
  });

  // ---- search every county's itemized rows by donor or payee name ----
  app.get("/api/tn/local/search", (req, res) => {
    const q = normName(qstr(req.query.q)), sub = qstr(req.query.sub), kind = qstr(req.query.kind), cycle = isCycle(qstr(req.query.cycle)) ? qstr(req.query.cycle) : "";
    if (q.length < 2) return res.json({ rows: [], total: 0, period: periodOf(cycle) });
    const where = [`i.review IN ${COUNTED}`], args = [];
    if (cycle) where.push(`${localCycleSql("i", "d")} = '${cycle}'`);
    for (const tok of q.split(" ").slice(0, 4)) { where.push("i.norm LIKE ?"); args.push(`%${tok}%`); }
    const several = sub ? [] : countiesOf(req.query.counties);
    if (sub) { where.push("i.sub = ?"); args.push(sub); }
    else if (several.length) { where.push(`i.filer_id IN (SELECT filer_id FROM local_filer WHERE ${IN_COUNTIES("county")})`); args.push(JSON.stringify(several)); }
    if (kind === "out") where.push("i.kind = 'expenditure'"); else where.push("i.kind != 'expenditure'");
    const w = where.join(" AND ");
    const rows = db.prepare(`SELECT i.id, i.name, i.kind, i.date, i.amount, i.source, i.city, i.state, i.employer, i.recipient, i.office, i.filer_id filerId, i.doc_id docId, (i.review = 'ok' AND i.flags LIKE '%${NO_TOTAL}%') noTotal, COALESCE(f.county, s.county) county
      FROM local_item i JOIN local_source s ON s.sub = i.sub LEFT JOIN local_filer f ON f.filer_id = i.filer_id LEFT JOIN local_doc d ON d.doc_id = i.doc_id WHERE ${w} ORDER BY i.amount DESC LIMIT 500`).all(...args);
    const agg = db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(i.amount), 0) total FROM local_item i LEFT JOIN local_doc d ON d.doc_id = i.doc_id WHERE ${w}`).get(...args);
    res.json({ rows, total: agg.n, amount: agg.total, period: periodOf(cycle) });
  });

  // ---- late money: the short reports filed in the last days before an election ----
  // County reports come from the portals, state ones from the Registry's list. A late gift is usually
  // repeated in the next full report, where it is counted; here every late gift is shown once with what
  // became of it: counted, counted elsewhere (a later county report, or the state's own reports), or
  // waiting for review.
  app.get("/api/tn/local/late", (req, res) => {
    const sub = qstr(req.query.sub), scope = ["state", "county"].includes(req.query.scope) ? req.query.scope : "", year = /^\d{4}$/.test(qstr(req.query.year)) ? qstr(req.query.year) : "", words = normName(qstr(req.query.q)).split(" ").filter(Boolean).slice(0, 4), min = Math.max(0, Number(req.query.min) || 0);
    const where = ["d.kind = 'interim'"], args = [];
    if (scope === "state") { where.push("d.sub = ?"); args.push(STATE_LATE); }
    else if (sub) { where.push("d.sub = ?"); args.push(sub); }
    else if (scope === "county") { where.push("d.sub != ?"); args.push(STATE_LATE); }
    // the counties picked on the map: their own reports only (a state late report names no county)
    const several = scope === "state" || sub ? [] : countiesOf(req.query.counties);
    if (several.length) { where.push(`d.sub != ? AND d.sub IN (SELECT sub FROM local_source WHERE ${IN_COUNTIES("county")})`); args.push(STATE_LATE, JSON.stringify(several)); }
    if (year) { where.push("substr(d.submitted, 1, 4) = ?"); args.push(year); }
    // the app's period: reports filed in the cycle's two years
    const cycle = isCycle(qstr(req.query.cycle)) ? qstr(req.query.cycle) : "";
    if (cycle) { where.push("substr(d.submitted, 1, 4) IN (?, ?)"); args.push(String(Number(cycle) - 1), cycle); }
    const w = where.join(" AND "), round = (v) => Math.round(v * 100) / 100;
    const docs = db.prepare(`SELECT d.doc_id id, d.sub, d.filer_id filerId, d.name, d.submitted filed, d.efiled, d.extract_status status, COALESCE(f.display, d.name) filer, f.office, COALESCE(f.county, s.county) county
      FROM local_doc d JOIN local_source s ON s.sub = d.sub LEFT JOIN local_filer f ON f.filer_id = d.filer_id WHERE ${w} ORDER BY d.submitted DESC, d.doc_id`).all(...args).map((d) => ({ ...d, state: d.sub === STATE_LATE, county: d.sub === STATE_LATE ? null : d.county, efiled: !!d.efiled, gifts: 0, total: 0, biggest: 0, held: 0 }));
    const byDoc = new Map(docs.map((d) => [d.id, d])), gifts = [], t = { gifts: 0, amount: 0, counted: 0, repeat: 0, state: 0, held: 0, heldAmount: 0 };
    for (const i of db.prepare(`SELECT i.id, i.doc_id docId, i.kind, i.name, i.norm, i.date, i.amount, i.city, i.state, i.employer, i.occupation, i.review FROM local_item i JOIN local_doc d ON d.doc_id = i.doc_id
      WHERE ${w} AND i.kind IN ('contribution','inkind','loan') AND i.review != 'rejected'`).iterate(...args)) {
      const d = byDoc.get(i.docId);
      if (!d) continue;
      const became = i.review === "pending" ? "held" : d.state ? "state" : i.review === "repeat" ? "repeat" : "counted";
      d.gifts++; d.total += i.amount; if (i.amount > d.biggest) d.biggest = i.amount; if (became === "held") d.held++;
      if (i.amount < min || !words.every((x) => (i.norm || "").includes(x))) continue;
      t.gifts++; t.amount += i.amount; t[became]++; if (became === "held") t.heldAmount += i.amount;
      gifts.push({ id: i.id, docId: i.docId, kind: i.kind, name: i.name, date: i.date, amount: i.amount, city: i.city, state: i.state, employer: i.employer, occupation: i.occupation, became, filer: d.filer, filerId: d.filerId, office: d.office, county: d.county, stateReport: d.state, filed: d.filed });
    }
    gifts.sort(qstr(req.query.sort) === "amount" ? (a, b) => b.amount - a.amount : (a, b) => String(b.filed || "").localeCompare(String(a.filed || "")) || b.amount - a.amount);
    res.json({ reports: docs.map((d) => ({ ...d, total: round(d.total) })), gifts: gifts.slice(0, 500), totals: { ...t, amount: round(t.amount), heldAmount: round(t.heldAmount), reports: docs.length, stateReports: docs.filter((d) => d.state).length, read: docs.filter((d) => d.status === "done" || d.efiled).length, unread: docs.filter((d) => (d.status === "none" || d.status === "reading") && !d.efiled).length, failed: docs.filter((d) => d.status === "failed").length },
      counties: db.prepare("SELECT d.sub, s.county, COUNT(*) n FROM local_doc d JOIN local_source s ON s.sub = d.sub WHERE d.kind = 'interim' AND d.sub != ? GROUP BY d.sub ORDER BY n DESC").all(STATE_LATE),
      period: periodOf(cycle), years: db.prepare("SELECT DISTINCT substr(submitted, 1, 4) y FROM local_doc WHERE kind = 'interim' AND submitted IS NOT NULL ORDER BY y DESC").all().map((r) => r.y).filter((y) => /^\d{4}$/.test(y)), stateList: lateStatus() });
  });
  // ask the Registry for its list now, instead of waiting for the next scheduled look
  app.post("/api/tn/local/late/sync", async (_req, res) => { const r = await syncStateLate(); if (r.ok && (r.added || r.changed)) { try { readAsked(); } catch (e) { console.warn("[local read]", e.message); } } res.json({ ...r, stateList: lateStatus() }); });

  // ---- one document: its rows, flags and page images ----
  const docOut = (id) => {
    const d = db.prepare("SELECT d.*, f.display filer, f.office, COALESCE(f.county, s.county) county FROM local_doc d LEFT JOIN local_filer f ON f.filer_id = d.filer_id JOIN local_source s ON s.sub = d.sub WHERE d.doc_id = ?").get(id);
    if (!d) return null;
    const items = db.prepare("SELECT * FROM local_item WHERE doc_id = ? ORDER BY CASE kind WHEN 'expenditure' THEN 2 WHEN 'loan' THEN 1 ELSE 0 END, page, id").all(id)
      .map((i) => ({ ...i, flags: i.flags ? JSON.parse(i.flags) : [], original: i.original ? JSON.parse(i.original) : null }));
    const late = d.sub === STATE_LATE;
    return { typed: late ? lateBody(d.doc_id) : null, doc: { id: d.doc_id, filerId: d.filer_id, filer: d.filer || (late ? d.name : null), office: d.office || (late ? "State candidate or PAC" : null), county: d.county, state: late, sub: d.sub, name: d.name, type: d.doc_type, kind: d.kind, submitted: d.submitted, efiled: !!d.efiled,
      status: d.extract_status, method: d.extract_method, pages: d.pages, totals: d.totals ? JSON.parse(d.totals) : null, periodStart: d.period_start, periodEnd: d.period_end,
      flags: d.flags ? JSON.parse(d.flags) : [], error: d.error, extractedAt: d.extracted_at }, items };
  };
  app.get("/api/tn/local/doc/:id", (req, res) => {
    const out = docOut(up(req.params.id));
    return out ? res.json(out) : fail(res, 404, "No such document.");
  });
  app.get("/api/tn/local/doc/:id/pdf", async (req, res) => {
    const d = db.prepare("SELECT * FROM local_doc WHERE doc_id = ?").get(up(req.params.id));
    if (!d) return fail(res, 404, "No such document.");
    try { const file = await pdfPath(d); res.setHeader("Content-Type", "application/pdf"); res.setHeader("Cache-Control", "private, max-age=86400"); fs.createReadStream(file).pipe(res); }
    catch (e) { fail(res, 502, e.message); }
  });
  app.get("/api/tn/local/doc/:id/page/:n", async (req, res) => {
    const d = db.prepare("SELECT * FROM local_doc WHERE doc_id = ?").get(up(req.params.id));
    const n = Math.max(1, Math.min(500, Number(req.params.n) || 1));
    if (!d) return fail(res, 404, "No such document.");
    try { const png = await renderPage(await pdfPath(d), n, 110); res.setHeader("Content-Type", "image/png"); res.setHeader("Cache-Control", "private, max-age=86400"); res.end(png); }
    catch (e) { fail(res, 502, e.message); }
  });
  app.post("/api/tn/local/doc/:id/read", (req, res) => {
    const id = up(req.params.id);
    if (!db.prepare("SELECT 1 FROM local_doc WHERE doc_id = ?").get(id)) return fail(res, 404, "No such document.");
    // Always put on the stored list first: whatever happens next (a busy reader, a restart), it is not lost.
    asked.add(id);
    if (reader.running) return res.json({ started: true, queued: true, asked: asked.status(), message: "Queued next: the reader takes it as soon as the report in hand is finished." });
    // nothing is running: with background reading on, that run takes it (now, if it may start; an asked
    // report does not wait for the reading hours); otherwise it gets a run of its own
    if (!kickReader()) runReader({ askedOnly: true }).catch((e) => console.warn("[local read]", e.message));
    res.json({ started: true, asked: asked.status() });
  });

  // ---- reader queue ----
  app.get("/api/tn/local/reader", (_req, res) => res.json({ ...readerState(), tools: toolsAvailable(), models: models(), autoCfg: autoCfg(), hourNow: localHour(), inHours: inReadingHours(autoCfg(), localHour()), waitingAuto: waitingCount(autoOpts()),
    waiting: db.prepare("SELECT sub, SUM(efiled = 0) paper, SUM(efiled = 1) efiled FROM local_doc WHERE kind IN ('cfd','interim') AND extract_status = 'none' GROUP BY sub").all() }));
  app.post("/api/tn/local/reader/start", (req, res) => {
    if (reader.running) return res.json({ running: true });
    const t = toolsAvailable();
    if (!t.pdftotext) return fail(res, 503, "PDF tools are missing from this build (poppler-utils).");
    const valid = new Set(sources().map((s) => s.sub));
    const subs = (Array.isArray(req.body?.subs) ? req.body.subs : []).filter((s) => valid.has(s));
    const opts = { subs: subs.length ? subs : homeSubs(), filerId: req.body?.filerId ? up(req.body.filerId) : null, limit: Number(req.body?.limit) || 50,
      includeEfiled: req.body?.includeEfiled !== false, retryFailed: !!req.body?.retryFailed };
    runReader(opts).catch((e) => console.warn("[local read]", e.message));
    res.json({ started: true });
  });
  // Stop also switches background reading off — otherwise it would start again within ten minutes.
  app.post("/api/tn/local/reader/stop", (_req, res) => {
    reader.stop = true;
    const cfg = autoCfg();
    if (cfg.enabled) settingSet("localReaderAuto", JSON.stringify({ ...cfg, enabled: false }));
    res.json({ ok: true, auto: false });
  });
  app.post("/api/tn/local/reader/auto", (req, res) => {
    const valid = new Set(sources().map((s) => s.sub)), b = req.body || {};
    const hour = (v) => (v === null || v === "" || v === undefined || !Number.isInteger(Number(v)) || Number(v) < 0 || Number(v) > 23 ? null : Number(v));
    const cfg = { enabled: !!b.enabled, subs: (Array.isArray(b.subs) ? b.subs : []).filter((x) => valid.has(x)).slice(0, 40),
      since: /^\d{4}-\d{2}-\d{2}$/.test(String(b.since || "")) ? String(b.since) : "", includeEfiled: !!b.includeEfiled, fromHour: hour(b.fromHour), toHour: hour(b.toHour) };
    settingSet("localReaderAuto", JSON.stringify(cfg));
    reader.modelDown = null;
    const started = cfg.enabled ? kickReader() : false;
    res.json({ ok: true, autoCfg: cfg, started, waiting: waitingCount(autoOpts(cfg)), inHours: inReadingHours(cfg, localHour()) });
  });
  // `models` are the reader's own choices; `shared` says whether another program's model is used instead
  app.get("/api/tn/local/reader/models", async (_req, res) => {
    const base = { models: ownModels(), shared: shared.status() };
    try { res.json({ ...base, installed: await installedModels() }); }
    catch (e) { res.json({ ...base, installed: [], error: `Ollama is not answering (${e.message}).` }); }
  });
  app.post("/api/tn/local/reader/models", async (req, res) => {
    const clean = (v) => (typeof v === "string" && /^[\w.:\-/]{1,80}$/.test(v) ? v : undefined);
    const next = { ...ownModels(), ...Object.fromEntries(Object.entries({ vision: clean(req.body?.vision), verify: req.body?.verify === "" ? "" : clean(req.body?.verify), text: clean(req.body?.text) }).filter(([, v]) => v !== undefined)) };
    // a scanned page is an image: refuse a model Ollama says cannot read one
    let installed = [];
    try { installed = await installedModels(); } catch { /* cannot check: save as asked */ }
    for (const role of ["vision", "verify"]) {
      const m = installed.find((x) => x.name === next[role]);
      if (m?.caps && !m.caps.includes("vision")) return fail(res, 400, `${next[role]} cannot read images, so it cannot read scanned pages.`);
    }
    settingSet("localRead", JSON.stringify(next));
    reader.modelDown = null; // a different model may load where the old one did not
    const started = autoCfg().enabled ? kickReader() : false;
    res.json({ ok: true, models: next, started });
  });

  // ---- review queue ----
  app.get("/api/tn/local/review", (req, res) => {
    const sub = qstr(req.query.sub);
    const args = sub ? [sub] : [];
    const docs = db.prepare(`SELECT d.doc_id id, d.name, d.submitted, d.extract_method method, d.flags, d.totals, d.pages, COALESCE(f.display, CASE WHEN d.sub = '${STATE_LATE}' THEN d.name END) filer, COALESCE(f.office, CASE WHEN d.sub = '${STATE_LATE}' THEN 'State late report' END) office, COALESCE(f.county, s.county) county, d.filer_id filerId,
        (SELECT COUNT(*) FROM local_item i WHERE i.doc_id = d.doc_id AND i.review = 'pending') pending,
        (SELECT COALESCE(SUM(amount), 0) FROM local_item i WHERE i.doc_id = d.doc_id AND i.review = 'pending') amount
      FROM local_doc d LEFT JOIN local_filer f ON f.filer_id = d.filer_id JOIN local_source s ON s.sub = d.sub
      WHERE (d.needs_review = 1 OR EXISTS (SELECT 1 FROM local_item i WHERE i.doc_id = d.doc_id AND i.review = 'pending')) ${sub ? "AND d.sub = ?" : ""}
      ORDER BY amount DESC, d.submitted DESC LIMIT 300`).all(...args)
      .map((d) => { const t = d.totals ? JSON.parse(d.totals) : null; return { ...d, totals: undefined, flags: d.flags ? JSON.parse(d.flags) : [], figures: t ? (t.verified ? "ok" : "check") : null }; });
    const t = db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(amount), 0) amount FROM local_item WHERE review = 'pending' ${sub ? "AND sub = ?" : ""}`).get(...args);
    const dc = db.prepare(`SELECT COUNT(*) n FROM local_doc d WHERE (d.needs_review = 1 OR EXISTS (SELECT 1 FROM local_item i WHERE i.doc_id = d.doc_id AND i.review = 'pending')) ${sub ? "AND d.sub = ?" : ""}`).get(...args);
    res.json({ docs, total: t.n, amount: t.amount, docCount: dc.n });
  });
  // a person settles the report-level figures and/or the document warnings
  app.post("/api/tn/local/doc/:id/totals", (req, res) => {
    const id = up(req.params.id);
    const d = db.prepare("SELECT totals, flags FROM local_doc WHERE doc_id = ?").get(id);
    if (!d) return fail(res, 404, "No such document.");
    let totals = d.totals ? JSON.parse(d.totals) : null, flags = d.flags ? JSON.parse(d.flags) : [];
    if (req.body?.figures) {
      const f = req.body.figures, n = (v) => (v === "" || v == null ? null : Number(v));
      const next = { balanceLast: n(f.balanceLast), receipts: n(f.receipts), disbursements: n(f.disbursements), balance: n(f.balance) };
      if (Object.values(next).some((v) => v != null && !Number.isFinite(v))) return fail(res, 400, "Figures must be numbers.");
      const adds = next.receipts != null && next.disbursements != null && next.balance != null ? Math.abs((next.balanceLast || 0) + next.receipts - next.disbursements - next.balance) < 0.005 : null;
      totals = { ...(totals || {}), ...next, adds, confirmed: true, verified: true, confirmedBy: "person", machine: totals && totals.confirmedBy !== "person" ? { balanceLast: totals.balanceLast, receipts: totals.receipts, disbursements: totals.disbursements, balance: totals.balance } : totals?.machine ?? null };
      flags = flags.filter((x) => !/summary figure/.test(x));
    }
    if (req.body?.dismissFlags) flags = [];
    db.prepare("UPDATE local_doc SET totals = ?, flags = ?, needs_review = ? WHERE doc_id = ?").run(totals ? JSON.stringify(totals) : null, JSON.stringify(flags), flags.length || (totals && !totals.verified) ? 1 : 0, id);
    res.json({ ok: true });
  });
  const EDITABLE = ["name", "date", "amount", "address", "city", "state", "zip", "occupation", "employer", "purpose", "kind"];
  app.post("/api/tn/local/item/:id", (req, res) => {
    const id = Number(req.params.id), action = qstr(req.body?.action);
    const it = db.prepare("SELECT * FROM local_item WHERE id = ?").get(id);
    if (!it) return fail(res, 404, "No such row.");
    if (it.source === "portal") return fail(res, 400, "This row came from the county's own structured data and is not editable here.");
    const now = Date.now();
    const late = it.sub === STATE_LATE; // right as read, and still counted only in the state's own reports
    if (action === "approve") db.prepare(late ? "UPDATE local_item SET review = 'repeat', reviewed_at = ? WHERE id = ?" : "UPDATE local_item SET review = 'approved', reviewed_at = ? WHERE id = ?").run(now, id);
    else if (action === "reject") db.prepare("UPDATE local_item SET review = 'rejected', reviewed_at = ? WHERE id = ?").run(now, id);
    else if (action === "reopen") db.prepare("UPDATE local_item SET review = 'pending', reviewed_at = NULL WHERE id = ?").run(id);
    else if (action === "edit") {
      const f = req.body?.fields || {};
      const next = {};
      for (const k of EDITABLE) if (k in f) next[k] = k === "amount" ? Number(f[k]) : (f[k] === "" || f[k] == null ? null : String(f[k]).slice(0, 200));
      if ("amount" in next && !(next.amount > 0)) return fail(res, 400, "Amount must be a positive number.");
      if ("date" in next && next.date && !/^\d{4}-\d{2}-\d{2}$/.test(next.date)) return fail(res, 400, "Date must be YYYY-MM-DD.");
      if ("kind" in next && !["contribution", "inkind", "loan", "expenditure"].includes(next.kind)) return fail(res, 400, "Unknown row type.");
      if (!Object.keys(next).length) return fail(res, 400, "Nothing to change.");
      const original = it.original || JSON.stringify(Object.fromEntries(EDITABLE.map((k) => [k, it[k]]))); // what the machine read, kept for audit
      const merged = { ...it, ...next };
      db.prepare(`UPDATE local_item SET ${Object.keys(next).map((k) => `${k} = ?`).join(", ")}, norm = ?, original = ?, review = ?, reviewed_at = ? WHERE id = ?`)
        .run(...Object.values(next), normName(merged.name), original, late ? "repeat" : "edited", now, id);
    } else return fail(res, 400, "action must be approve, reject, edit or reopen.");
    res.json({ ok: true, item: db.prepare("SELECT * FROM local_item WHERE id = ?").get(id) });
  });
  app.post("/api/tn/local/doc/:id/review", (req, res) => {
    const id = up(req.params.id), action = qstr(req.body?.action);
    if (!["approve", "reject"].includes(action)) return fail(res, 400, "action must be approve or reject.");
    const r = db.prepare("UPDATE local_item SET review = CASE WHEN ? = 'rejected' THEN 'rejected' WHEN sub = ? THEN 'repeat' ELSE 'approved' END, reviewed_at = ? WHERE doc_id = ? AND review = 'pending'").run(action === "approve" ? "approved" : "rejected", STATE_LATE, Date.now(), id);
    res.json({ ok: true, changed: Number(r.changes) });
  });
  app.post("/api/tn/local/doc/:id/add", (req, res) => { // a row the reader missed entirely
    const d = db.prepare("SELECT * FROM local_doc WHERE doc_id = ?").get(up(req.params.id));
    if (!d) return fail(res, 404, "No such document.");
    const f = req.body || {}, amount = Number(f.amount), kind = ["contribution", "inkind", "loan", "expenditure"].includes(f.kind) ? f.kind : "contribution";
    const name = String(f.name || "").trim().slice(0, 200);
    if (!name || !(amount > 0)) return fail(res, 400, "A name and a positive amount are required.");
    if (f.date && !/^\d{4}-\d{2}-\d{2}$/.test(f.date)) return fail(res, 400, "Date must be YYYY-MM-DD.");
    const filer = d.filer_id ? db.prepare("SELECT display, office FROM local_filer WHERE filer_id = ?").get(d.filer_id) : null;
    const r = db.prepare(`INSERT INTO local_item (doc_id, sub, filer_id, kind, name, norm, recipient, office, date, amount, source, page, confidence, flags, review, reviewed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'manual', ?, 1, '["entered_by_hand"]', ?, ?)`).run(d.doc_id, d.sub, d.filer_id, kind, name, normName(name), filer?.display || (d.sub === STATE_LATE ? d.name : null), filer?.office || null, f.date || null, amount, Number(f.page) || null, d.sub === STATE_LATE ? "repeat" : "edited", Date.now());
    res.json({ ok: true, id: Number(r.lastInsertRowid) });
  });

  // ---- the review workbench: held rows beside their page, decided in batches, with an undo (server/review.js) ----
  const review = createReview({ db, normName, stateLate: STATE_LATE });
  app.get("/api/tn/local/held", (req, res) => res.json({ ...review.held({ county: qstr(req.query.county), several: countiesOf(req.query.counties), reason: qstr(req.query.reason), doc: up(qstr(req.query.doc)), q: qstr(req.query.q), min: Number(req.query.min) || 0, sort: qstr(req.query.sort), offset: Number(req.query.offset) || 0, limit: Number(req.query.limit) || 25 }), undo: review.recent(5) }));
  app.post("/api/tn/local/held/decide", (req, res) => { try { res.json({ ...review.decide(req.body?.items), undo: review.recent(5) }); } catch (e) { fail(res, 400, e.message); } });
  app.post("/api/tn/local/held/undo", (req, res) => { try { res.json({ ...review.undo(qstr(req.body?.batch)), undo: review.recent(5) }); } catch (e) { fail(res, 409, e.message); } });

  // ---- a report from a county that is not online: upload the PDF, read it like any other ----
  app.post("/api/tn/local/upload", express.raw({ type: ["application/pdf", "application/octet-stream"], limit: "40mb" }), (req, res) => {
    const buf = req.body;
    if (!Buffer.isBuffer(buf) || buf.length < 500 || buf.subarray(0, 4).toString("latin1") !== "%PDF") return fail(res, 400, "Send one PDF file.");
    const clean = (v, max = 120) => qstr(v).replace(/\s+/g, " ").trim().slice(0, max);
    const county = clean(req.query.county, 40).replace(/ county$/i, ""), filer = clean(req.query.filer), office = clean(req.query.office), name = clean(req.query.name) || "Uploaded report";
    const filed = /^\d{4}-\d{2}-\d{2}$/.test(qstr(req.query.filed)) ? req.query.filed : null;
    if (!county || !filer) return fail(res, 400, "Give the county and the candidate or committee name.");
    const now = Date.now();
    const filerId = `U-${crypto.createHash("sha1").update(`${county}|${filer}|${office}`.toUpperCase()).digest("hex").slice(0, 16).toUpperCase()}`;
    const docId = `U-${crypto.createHash("sha1").update(buf).digest("hex").slice(0, 24).toUpperCase()}`;
    if (db.prepare("SELECT 1 FROM local_doc WHERE doc_id = ?").get(docId)) return res.json({ ok: true, docId, filerId, duplicate: true });
    fs.mkdirSync(UPLOAD_DIR, { recursive: true });
    fs.writeFileSync(path.join(UPLOAD_DIR, `${docId}.pdf`), buf);
    const parts = filer.includes(",") ? filer.split(",").map((x) => x.trim()) : null;
    db.prepare(`INSERT INTO local_filer (filer_id, sub, county, first, middle, last, committee, display, office, filer_type, status, norm, first_seen, fetched_at) VALUES (?, ?, ?, ?, NULL, ?, NULL, ?, ?, 'Candidate', 'Uploaded', ?, ?, ?)
      ON CONFLICT(filer_id) DO UPDATE SET fetched_at = excluded.fetched_at`).run(filerId, UPLOADS, county, parts?.[1] || null, parts?.[0] || null, filer, office || null, normName(filer), now, now);
    db.prepare("INSERT INTO local_doc (doc_id, filer_id, sub, name, doc_type, kind, submitted, efiled, first_seen) VALUES (?, ?, ?, ?, 'Uploaded PDF', 'cfd', ?, 0, ?)").run(docId, filerId, UPLOADS, name, filed, now);
    db.prepare("UPDATE local_source SET filers = (SELECT COUNT(*) FROM local_filer WHERE sub = ?), docs = (SELECT COUNT(*) FROM local_doc WHERE sub = ?), synced_at = ? WHERE sub = ?").run(UPLOADS, UPLOADS, now, UPLOADS);
    asked.add(docId); // read next, and still on the list after a restart
    if (!reader.running && !kickReader()) runReader({ askedOnly: true }).catch((e) => console.warn("[local read]", e.message));
    res.json({ ok: true, docId, filerId, reading: true });
  });

  // ---- links from the rest of the app ----
  // a person by name: do they also hold a county or city campaign account?
  app.get("/api/tn/local/match", (req, res) => {
    const toks = normName(qstr(req.query.name)).split(" ").filter((t) => t.length > 1);
    if (toks.length < 2) return res.json({ filers: [] });
    const last = toks[toks.length - 1], first = toks[0];
    const rows = db.prepare(`SELECT f.filer_id id, f.display name, f.office, f.county, f.status,
        (SELECT COALESCE(SUM(amount), 0) FROM local_item i WHERE i.filer_id = f.filer_id AND i.kind IN ('contribution','inkind') AND i.review IN ${COUNTED}) raised
      FROM local_filer f WHERE (UPPER(f.last) = ? AND UPPER(f.first) LIKE ?) OR (UPPER(f.last) = ? AND UPPER(f.first) LIKE ?) ORDER BY raised DESC LIMIT 12`).all(last, `${first.slice(0, 3)}%`, first, `${last.slice(0, 3)}%`);
    res.json({ filers: rows });
  });
  // giving to county and city campaigns from one place (rows whose address was read from the report)
  app.get("/api/tn/local/place", (req, res) => {
    const zip = qstr(req.query.zip).replace(/\D/g, "").slice(0, 5), city = qstr(req.query.city).trim().toUpperCase();
    const cycle = isCycle(qstr(req.query.cycle)) ? qstr(req.query.cycle) : ""; // the app's period
    if (zip.length !== 5 && city.length < 2) return res.json({ rows: [], total: 0, amount: 0, period: periodOf(cycle) });
    const cond = `${zip.length === 5 ? "i.zip = ?" : "UPPER(i.city) = ?"}${cycle ? ` AND ${localCycleSql("i", "d")} = '${cycle}'` : ""}`, arg = zip.length === 5 ? zip : city;
    const rows = db.prepare(`SELECT MAX(i.name) name, i.recipient, i.office, COALESCE(f.county, s.county) county, i.filer_id filerId, COUNT(*) n, SUM(i.amount) total, MAX(i.date) last
      FROM local_item i JOIN local_source s ON s.sub = i.sub LEFT JOIN local_filer f ON f.filer_id = i.filer_id LEFT JOIN local_doc d ON d.doc_id = i.doc_id
      WHERE ${cond} AND i.kind IN ('contribution','inkind') AND i.review IN ${COUNTED} GROUP BY i.norm, i.filer_id ORDER BY total DESC LIMIT 200`).all(arg);
    const t = db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(i.amount), 0) amount FROM local_item i LEFT JOIN local_doc d ON d.doc_id = i.doc_id WHERE ${cond} AND i.kind IN ('contribution','inkind') AND i.review IN ${COUNTED}`).get(arg);
    res.json({ rows, total: t.n, amount: t.amount, period: periodOf(cycle) });
  });

  // Weekly re-sync, county by county, so new filings come in without anyone pressing a button. Asked a
  // few minutes after every start as well as every six hours: an app that is restarted often would
  // otherwise never reach the six-hour mark.
  const syncTried = new Map();
  const syncDue = () => {
    try {
      if (state.running || !(Number(settingGet("localSyncAt") || 0) > 0)) return; // not held up by the reader (each writes in its own transaction); never before the section was first opened
      const subs = dueForSync(sources(), Date.now(), syncTried);
      if (!subs.length) return;
      for (const sub of subs) syncTried.set(sub, Date.now());
      console.log(`[local sync] ${subs.length} ${subs.length === 1 ? "county is" : "counties are"} due for the weekly check`);
      sync({ subs }).catch((e) => console.warn("[local sync]", e.message));
    } catch (e) { console.warn("[local sync]", e.message); }
  };
  // The Registry's list of state late reports is one small request, so it is asked for every six hours
  // (a late report matters for days, not weeks) and a few minutes after every start.
  const lateDue = () => { if (Date.now() - Number(settingGet("stateLateAt") || 0) > 5.5 * 3_600_000) syncStateLate().then((r) => { if (r.ok && (r.added || r.changed)) readAsked(); }).catch((e) => console.warn("[state late]", e.message)); };
  // county sites: a bounded piece of work every twenty minutes (a first look a few minutes after every start)
  app.get("/api/tn/local/sites", (_req, res) => res.json(sites.status()));
  app.post("/api/tn/local/sites/sync", (req, res) => {
    const only = qstr(req.body?.sub);
    if (only && !siteOf(only)) return fail(res, 400, "That county’s site is not one this app reads.");
    if (sites.state.running) return res.json({ ok: true, already: true, ...sites.status() });
    sites.run({ only: only || null, force: !!req.body?.again }).catch((e) => console.warn("[county sites]", e.message));
    res.json({ ok: true, started: true, ...sites.status() });
  });
  app.post("/api/tn/local/sites/auto", (req, res) => { sites.setPaused(req.body?.enabled === false); res.json({ ok: true, ...sites.status() }); });
  if (!REHEARSAL) { setTimeout(sites.tick, Number(process.env.SITES_CHECK_MS || 420_000)).unref(); setInterval(sites.tick, 20 * 60_000).unref(); }
  if (!REHEARSAL) setTimeout(lateDue, Number(process.env.STATE_LATE_CHECK_MS || 240_000)).unref();
  if (!REHEARSAL) setInterval(lateDue, 3_600_000).unref();
  if (!REHEARSAL) setTimeout(syncDue, Number(process.env.LOCAL_SYNC_CHECK_MS || 180_000)).unref();
  if (!REHEARSAL) setInterval(syncDue, 6 * 3_600_000).unref();

  // used by the Tennessee auto-check: re-sync the home counties and describe what is new
  async function checkHome(giftThreshold = 5000) {
    const subs = homeSubs();
    if (!subs.length || state.running) return { alerts: [], notes: [] };
    const hadSync = new Set(sources().filter((s) => s.synced_at).map((s) => s.sub));
    const r = await sync({ subs });
    const alerts = alertsForNewDocs((r.newDocs || []).filter((d) => hadSync.has(d.sub)), giftThreshold);
    return { alerts, notes: r.errors || [] };
  }

  // What is already stored gets the same two passes a sync applies, once (index.js calls this after
  // making sure a backup exists). Returns the counts for the log.
  function repairStored() {
    const out = { subs: 0, rowsAttached: 0, standIns: 0, amended: 0, loans: 0, loansReleased: 0, confirmed: 0, confirmedOver: 0, reread: 0 };
    // Rows held back only because their page prints no total, although two readings agree on the name
    // and the amount: counted now, with the flag kept as a label — unless they come to more than the
    // report itself states (see NO_TOTAL and holdOverReport in localread.js).
    const only = JSON.stringify([NO_TOTAL]);
    tx(() => {
      const set = db.prepare("UPDATE local_item SET review = ?, flags = ?, confidence = ? WHERE id = ?");
      for (const { doc_id } of db.prepare("SELECT DISTINCT doc_id FROM local_item WHERE review = 'pending' AND source != 'portal' AND flags = ?").all(only)) {
        const totals = (() => { try { return JSON.parse(db.prepare("SELECT totals FROM local_doc WHERE doc_id = ?").get(doc_id)?.totals || "null"); } catch { return null; } })();
        const rows = db.prepare("SELECT id, kind, amount, review, flags FROM local_item WHERE doc_id = ?").all(doc_id).map((r) => {
          const mine = r.review === "pending" && r.flags === only;
          return { ...r, mine, flags: r.flags ? JSON.parse(r.flags) : [], review: mine ? "ok" : r.review, confidence: 0.8 };
        });
        holdOverReport(rows, totals);
        for (const r of rows) if (r.mine) { set.run(r.review, JSON.stringify(r.flags), r.confidence, r.id); if (r.review === "ok") out.confirmed++; else out.confirmedOver++; }
      }
    });
    // Reports stored as read although a page of them never got an answer ("fetch failed"): back in the
    // queue. What was read stays until the new reading replaces it.
    out.reread = Number(db.prepare("UPDATE local_doc SET extract_status = 'none' WHERE extract_status = 'done' AND flags LIKE '%: fetch failed%'").run().changes) || 0;
    // Loans read from PDFs were held for review only because their date is earlier than the report's
    // period — which is how an unpaid loan is always listed. The reader no longer flags that; release
    // the ones already stored (the repeat pass below then keeps the first listing and sets aside the rest).
    out.loansReleased = Number(db.prepare(`UPDATE local_item SET review = 'ok', flags = '[]', confidence = CASE source WHEN 'ocr' THEN 0.9 ELSE 0.98 END
      WHERE source != 'portal' AND kind = 'loan' AND review = 'pending' AND flags = '["date_outside_period"]' AND date IS NOT NULL
        AND EXISTS (SELECT 1 FROM local_doc d WHERE d.doc_id = local_item.doc_id AND d.period_start IS NOT NULL AND local_item.date < d.period_start)`).run().changes) || 0;
    for (const src of sources()) {
      tx(() => {
        const a = adoptOrphans(src.sub), m = markRepeats({ sub: src.sub });
        const n = db.prepare("SELECT (SELECT COUNT(*) FROM local_filer WHERE sub = ?) filers, (SELECT COUNT(*) FROM local_doc WHERE sub = ?) docs").get(src.sub, src.sub);
        db.prepare("UPDATE local_source SET filers = ?, docs = ? WHERE sub = ?").run(n.filers, n.docs, src.sub);
        out.subs++; out.rowsAttached += a.rows; out.standIns += a.standIns; out.amended += m.amended; out.loans += m.loans; out.loansHeld = (out.loansHeld || 0) + m.loansHeld;
      });
    }
    return out;
  }

  // how the reader stands, for Admin's status (server/sources.js). It only looks: nothing here starts, stops or reorders it.
  const reading = () => ({ ...readerState(), autoCfg: autoCfg(), inHours: inReadingHours(autoCfg(), localHour()), progress: progress() });
  return { sync, state, checkHome, alertAdd, repairStored, syncStateLate, readOne, sites, reading };
}
