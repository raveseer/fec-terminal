// County election commissions that post campaign finance reports on their own web sites, outside the vendor
// portal local.js reads. Each site lists its reports its own way; every report found here becomes a document
// for the same reader, the same checks and the same review queue as any other county PDF.
//
//   Sumner   one page for each election cycle; every report is a PDF link named "<candidate> <report>".
//   Wilson   one page for each candidate's account, found from an index; every report is a file link named
//            "<candidate> <report> <MMDDYYYY>".
//   Blount   the county's document archive: ONE scanned file per candidate, holding everything that candidate
//            ever filed, newest first. The archive gives each page a number of its own that never changes, so
//            the file is cut into reports at each cover page and a report is known by its cover's number.
//
// Gentle by design: a pause between requests, a small budget each run, a weekly look for anything new.
//
// Not read: Maury County. It posts reports in a folder for each year, but the list of files in a folder is only
// served from an address under /Admin, and the site's robots file closes /admin to automated visitors.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pageType, pagesAsText, joinPages } from "./localread.js";

const UA = "fec-terminal/4.2 (personal campaign-finance research)";
const DAY = 86_400_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (s) => crypto.createHash("sha1").update(String(s)).digest("hex");

export const SITES = [
  { sub: "blount-site", county: "Blount", kind: "archive", url: "http://weblink.blounttn.org/WebLink/Browse.aspx?id=1206377&dbid=1&repo=Blount", base: "http://weblink.blounttn.org/WebLink", repo: "Blount", folder: 1206377, what: "the county’s document archive" },
  { sub: "sumner-site", county: "Sumner", kind: "cycles", url: "https://www.votesumnertn.org/financial-disclosures-2026-election-cycle/", what: "the election commission’s own site" },
  { sub: "wilson-site", county: "Wilson", kind: "accounts", url: "https://www.wilsontnvotes.gov/financial-disclosures/", what: "the election commission’s own site" },
];
export const NOT_READ = [{ county: "Maury", url: "https://www.maurycounty-tn.gov/227/Election-Commission", why: "The county posts a folder of reports for each year, but the list of files in a folder is only served from an address under /Admin, which the site’s robots file closes to automated visitors." }];
export const siteOf = (sub) => SITES.find((s) => s.sub === sub) || null;

// ---------- text ----------
const plain = (s) => String(s || "").replace(/<[^>]+>/g, " ").replace(/&nbsp;|&#160;/g, " ").replace(/&amp;/g, "&").replace(/&#0?39;|&apos;|&[lr]squo;|&#821[67];/g, "'").replace(/&quot;|&[lr]dquo;|&#822[01];/g, '"').replace(/&[nm]dash;|&#821[12];/g, "-").replace(/&[a-z]+;|&#\d+;/gi, " ").replace(/\s+/g, " ").trim();
const fullYear = (y) => (String(y).length === 2 ? (Number(y) > 60 ? 1900 : 2000) + Number(y) : Number(y));
const usDay = (s) => { const m = String(s || "").match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})/); return m && Number(m[1]) >= 1 && Number(m[1]) <= 12 && Number(m[2]) >= 1 && Number(m[2]) <= 31 ? `${fullYear(m[3])}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}` : null; };
const titled = (s) => (/[a-z]/.test(s) ? s : s.toLowerCase().replace(/\b([a-z])/g, (c) => c.toUpperCase()).replace(/\b(Of|And|The|For|At)\b/g, (w) => w.toLowerCase()).replace(/^./, (c) => c.toUpperCase()));

// What a file is, judged by the name its county gave it. Anything on a finance page that is not plainly something
// else is a report.
export function siteDocKind(label) {
  const t = String(label || "");
  if (/\bAOPT\b|appointment|\bappt\b|treasurer|\btreas\b/i.test(t)) return "treasurer";
  if (/non-?\s*disclosure|exempt|\bPAC\s+form\b|petition|statement\s+of\s+interest|\bSOI\b|withdraw|\bletter\b|\bnotice\b|penalt/i.test(t)) return "other";
  if (/interim/i.test(t)) return "interim";
  return "cfd";
}
// "Dana Rivers Second Quarter 2022 Report" → who it is, and which report
const REPORT_WORD = /\b(first|second|third|fourth|1st|2nd|3rd|4th|q[1-4]|qtr|quarter(ly)?|pre[-\s]?(gen(eral)?|prim(ary)?|election)|pp|pg|mid[-\s]?(yr|year)|mdyr\w*|year[-\s]?end|ye|annual|final|early|supplemental|supp|amend(ed|ment)?|interim|non[-\s]*disclosure|appointment|aopt|appt|treasurer|treas|report|rpt|statement|financial|disclosure|cfd|pac|form|\d{8}|(19|20)\d\d)\b/i;
export function splitLabel(label) {
  const t = plain(label), m = t.match(REPORT_WORD);
  return m && m.index > 0 ? { name: t.slice(0, m.index).replace(/[\s,;:-]+$/, ""), report: t.slice(m.index) } : { name: "", report: t };
}
// "Rivers, Dana" / "Sam J Reeve" / "Fox, Jr., Pat" / 'Carla "Cee" Stone' → { first, middle, last }
export function personParts(name) {
  const SUFFIX = /^(jr|sr|ii|iii|iv)\.?$/i, t = plain(name).replace(/"[^"]*"|\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
  const parts = t.split(",").map((p) => p.trim()).filter((p) => p && !SUFFIX.test(p)), words = (s) => s.split(" ").filter((w) => w && !SUFFIX.test(w));
  if (parts.length >= 2) { const w = words(parts[1]); return { first: w[0] || "", middle: w.slice(1).join(" "), last: parts[0] }; }
  const w = words(parts[0] || "");
  return w.length > 1 ? { first: w[0], middle: w.slice(1, -1).join(" "), last: w[w.length - 1] } : { first: "", middle: "", last: w[0] || "" };
}
// "Pat Fox 1st Qtr 04152026" → 2026-04-15 (the day in the county's own name for the file)
export function labelDate(label) {
  for (const m of String(label || "").matchAll(/(?<!\d)(\d{2})(\d{2})((?:19|20)\d{2})(?!\d)/g)) { const d = usDay(`${m[1]}/${m[2]}/${m[3]}`); if (d) return d; }
  return null;
}
const GROUP = /\b(inc|llc|pac|committee|group|association|assn|citizens|friends|coalition|council|party|club|for)\b/i; // a name that is not a person's
const labelYear = (label) => { const ys = String(label || "").match(/\b(?:19|20)\d\d\b/g); return ys ? ys[ys.length - 1] : ""; };

// ---------- Sumner: a page for each election cycle ----------
export function parseSumnerMenu(html) {
  return [...new Set([...String(html || "").matchAll(/href=["'](?:https?:\/\/[^"'/]+)?(\/financial-disclosures-[a-z0-9-]*election-cycles?\/)["']/gi)].map((m) => m[1]))];
}
const SUB_OFFICE = /^(district|ward|zone|seat|position|division|part|place|at[-\s]?large|alder(man|woman|men)|mayor|vice|council|commission(er)?s?|judge|school|board)\b/i, MAIN_OFFICE = /^(city|town|county|state|municipal)\b/i;
// Headings name the office (and its district), then each candidate; under each candidate, one link per report.
// Older pages mark all three the same way, so a heading is told apart by what it says.
export function parseSumnerCycle(html, cycle = "") {
  const out = [], re = /<(h[2-4]|strong|b)\b[^>]*>([\s\S]*?)<\/\1>|<a\b[^>]*href=["']([^"']+\.pdf)["'][^>]*>([\s\S]*?)<\/a>/gi, link = /<a\b[^>]*href=["']([^"']+\.pdf)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let main = "", sub = "", person = "", skip = false;
  const add = (href, inner) => {
    const label = plain(inner), kind = siteDocKind(label);
    if (skip || !label || (kind !== "cfd" && kind !== "interim")) return;
    const { name, report } = splitLabel(label), shares = (a, b) => a.toLowerCase().split(/[^a-z]+/).some((w) => w.length > 2 && b.toLowerCase().split(/[^a-z]+/).includes(w));
    const who = person && (!name || shares(person, name)) ? person : name || person;
    if (who) out.push({ name: who, office: [main, sub].filter(Boolean).join(" "), label, report, kind, href, year: labelYear(label) || String(cycle || "") });
  };
  for (const m of String(html || "").matchAll(re)) {
    if (m[3]) { add(m[3], m[4]); continue; }
    if (/<a\b[^>]*href=["'][^"']+\.pdf/i.test(m[2])) { for (const l of m[2].matchAll(link)) add(l[1], l[2]); continue; }
    const tag = m[1].toLowerCase(), t = plain(m[2]);
    if (!t || /:$/.test(t) || t.length > 90) continue;
    if (tag === "h2") { main = ""; sub = ""; person = ""; skip = /non-?\s*disclosure/i.test(t); }
    else if (tag === "h3" || !/[a-z]/.test(t) || MAIN_OFFICE.test(t)) { main = titled(t); sub = ""; person = ""; }
    else if (SUB_OFFICE.test(t)) { sub = t; person = ""; }
    else person = t;
  }
  return out;
}

// ---------- Wilson: an index of accounts, a page for each ----------
export function parseWilsonIndex(html) {
  const out = [], seen = new Set();
  for (const block of String(html || "").split(/<!--\s*:::\s*financial-disclosures-list-item\s*-->/i).slice(1)) {
    const a = block.match(/<a\b[^>]*href=["'](\/financials\/(\d+)\/[^"']*)["']/i), h = block.match(/<h4\b[^>]*>([\s\S]*?)<\/h4>/i);
    if (!a || !h || seen.has(a[2])) continue;
    seen.add(a[2]);
    out.push({ id: a[2], href: a[1], title: plain(h[1]), active: !/data-status=["']Archived/i.test(block) });
  }
  return out;
}
// "Rivers, Dana (County Commission Dist 24-2014)", "Stone, Carla- School Board Zone 5- 2026",
// "Orr, Lee Mt Madeup Commission 2018", "Stand for Madeup 2022" → who, which office, which year
export function parseAccountTitle(title) {
  const t = plain(title), year = labelYear(t), tidy = (s) => s.replace(/\b(?:19|20)\d\d\b/g, " ").replace(/[()]/g, " ").replace(/\s+/g, " ").replace(/^[\s\-,]+|[\s\-,]+$/g, "").trim();
  let name = t, office = "";
  const paren = t.match(/^(.*?)\(([^)]*)\)(.*)$/);
  if (paren) { name = paren[1]; office = `${paren[2]} ${paren[3]}`; }
  else if (t.includes(",")) {
    // the name ends at a dash when one follows it closely; otherwise after the first name (and an initial)
    const dash = t.match(/^(.+?)\s*(?:-{2,}|-\s+|\s+-)\s*(.*)$/), lead = t.match(/^([^,]+,\s*[^\s(-]+(?:\s+[A-Z]\.?(?=[\s-]))?)[\s-]+(.*)$/);
    if (dash && dash[1].includes(",") && dash[1].split(",")[1].trim().split(/\s+/).length <= 3 && tidy(dash[2])) { name = dash[1]; office = dash[2]; } else if (lead) { name = lead[1]; office = lead[2]; }
  }
  name = tidy(name); office = tidy(office);
  const person = name.includes(",");
  return { name, office: person ? office : "", year, person };
}
export function parseWilsonAccount(html) {
  const out = [];
  for (const m of String(html || "").matchAll(/<a\b[^>]*href=["'](\/uploads\/files\.php\?[^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const href = m[1].replace(/&amp;/g, "&"), q = new URLSearchParams(href.split("?")[1] || ""), label = plain(m[2]);
    if (/^\d+$/.test(q.get("uniqueno") || "") && /^\d+$/.test(q.get("serial") || "") && label) out.push({ id: q.get("uniqueno"), serial: q.get("serial"), href, label, kind: siteDocKind(label), date: labelDate(label) });
  }
  return out;
}

// ---------- Blount: the archive's list, and cutting one candidate's file into reports ----------
export function parseArchiveList(json) {
  const d = json?.data || {}, col = (name) => (d.colTypes || []).findIndex((c) => c?.name === name), at = { pages: col("PageCount"), made: col("CreationDate"), changed: col("LastModified") };
  const stamp = (s) => { const m = String(s || "").match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2}):(\d{2})\s*(AM|PM)?/i); if (!m) return ""; const h = (Number(m[4]) % 12) + (/PM/i.test(m[7] || "") ? 12 : 0); return `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}T${String(h).padStart(2, "0")}:${m[5]}:${m[6]}`; };
  return { total: Number(d.totalEntries) || 0, entries: (d.results || []).filter((r) => r && r.type === -2 && r.entryId).map((r) => ({ id: String(r.entryId), name: plain(r.name), pages: Number(r.data?.[at.pages]) || 0, created: stamp(r.data?.[at.made]), modified: stamp(r.data?.[at.changed]) })) };
}
// What one page of a candidate's file is: the cover of a report, a page that belongs to a report (its summary or one
// of its itemized lists), the start of something that is not a report, or a page that says nothing either way.
export function pageRole(text) {
  const t = String(text || ""), head = t.slice(0, 600);
  if (/APPOINTMENT\s+OF\s+(POLITICAL\s+)?TREASURER/i.test(head)) return "treasurer";
  if (/DISCLOS\w*\s+STATE\w*\s+EXEMPT|STATEMENT\s+OF\s+(DISCLOSURE\s+OF\s+)?INTERESTS?|NOMINATING\s+PETITION|NON-?\s*DISCLOSURE/i.test(head)) return "other";
  const list = /SUMMARY\s+PAGE|ITEMIZED\s+STATEMENT|STATEMENT\s+OF\s+LOANS|IN-?KIND\s+CONTRIBUTIONS\s+RECEIVED/i.test(head);
  if (!list && /INTERIM\s+REPORT|REPORT\s+OF\s+INTERIM/i.test(head)) return "interim";
  if (!list && /CAMPA\w*\s+FINAN\w*\s+DISCLOS\w*\s+STATE\w*/i.test(t.slice(0, 1500))) return "cover";
  return pageType(t) === "other" ? "unknown" : "page";
}
export function pageFacts(text, thisYear = new Date().getFullYear()) {
  const t = String(text || ""), years = {};
  for (const m of t.matchAll(/(?<!\d)(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})(?!\d)/g)) { const d = usDay(m[0]), y = d ? Number(d.slice(0, 4)) : 0; if (y >= 1990 && y <= thisYear + 1) years[y] = (years[y] || 0) + 1; }
  const year = Object.keys(years).sort((a, b) => years[b] - years[a] || b - a)[0] || "", per = t.match(/PERIOD\s*FROM:?\s*([\d/.-]{6,10})\s*\|?\s*T[O0]:?\s*([\d/.-]{6,10})/i);
  const from = per ? usDay(per[1]) : null, to = per ? usDay(per[2]) : null, ok = from && to && from <= to && Number(to.slice(0, 4)) <= thisYear + 1;
  return { role: pageRole(t), year: ok ? to.slice(0, 4) : year, from: ok ? from : null, to: ok ? to : null };
}
// The pages of one file, in order, as reports. A report starts at a cover and runs to the page before the next
// cover or before something that is not a report; loose pages after its last recognized page are left off. Pages of
// a report whose cover was not recognized still make a report, marked as having no cover.
export function splitBundle(pages) {
  const segs = [];
  let cur = null, outside = false;
  pages.forEach((p, i) => {
    if (p.role === "cover" || p.role === "interim") { cur = { kind: p.role === "interim" ? "interim" : "cfd", cover: true, at: [i], sure: 1 }; segs.push(cur); outside = false; }
    else if (p.role === "treasurer" || p.role === "other") { cur = null; outside = true; }
    else if (p.role === "page") { if (!cur) { cur = { kind: "cfd", cover: false, at: [], sure: 0 }; segs.push(cur); } cur.at.push(i); cur.sure = cur.at.length; outside = false; }
    else if (cur && !outside) cur.at.push(i);
  });
  return segs.map((s) => {
    const at = s.at.slice(0, s.sure), mine = at.map((i) => pages[i]), withPeriod = mine.find((p) => p.from && p.to), counts = {};
    for (const p of mine) if (p.year) counts[p.year] = (counts[p.year] || 0) + 1;
    return { kind: s.kind, cover: s.cover, at, ids: mine.map((p) => p.id), year: withPeriod ? withPeriod.to.slice(0, 4) : Object.keys(counts).sort((a, b) => counts[b] - counts[a] || b - a)[0] || "", from: withPeriod?.from || null, to: withPeriod?.to || null };
  });
}
// page numbers as the archive wants them: [3,4,5,9] → "3 - 5, 9"
export function pageRange(nums) {
  const out = [];
  for (const n of nums) { const last = out[out.length - 1]; if (last && n === last[1] + 1) last[1] = n; else out.push([n, n]); }
  return out.map(([a, b]) => (a === b ? String(a) : `${a} - ${b}`)).join(", ");
}

// ---------- the archive's own services (Laserfiche WebLink), with the session cookie it hands out ----------
function archive(site, fetcher, waitMs = 2000) {
  const jar = new Map(), json = { "content-type": "application/json", accept: "application/json", "X-Lf-Suppress-Login-Redirect": "1" };
  const take = (res) => { for (const c of res.headers.getSetCookie?.() || []) { const m = c.match(/^([^=;\s]+)=([^;]*)/); if (m) jar.set(m[1], m[2]); } };
  async function ask(url, init = {}, hops = 0) {
    const res = await fetcher(url, { method: init.method || "GET", body: init.body, redirect: "manual", headers: { "user-agent": UA, ...(jar.size ? { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; ") } : {}), ...(init.headers || {}) }, signal: AbortSignal.timeout(init.timeout || 120_000) });
    take(res);
    const to = [301, 302, 303, 307, 308].includes(res.status) ? res.headers.get("location") : null;
    return to && hops < 5 ? ask(new URL(to, url).href, { timeout: init.timeout }, hops + 1) : res;
  }
  const post = async (pathname, body) => {
    if (!jar.size) await ask(site.url);
    let res = await ask(`${site.base}/${pathname}`, { method: "POST", headers: json, body: JSON.stringify(body) });
    if (res.status === 401 || res.status === 403) { jar.clear(); await ask(site.url); res = await ask(`${site.base}/${pathname}`, { method: "POST", headers: json, body: JSON.stringify(body) }); } // the session ran out
    if (!res.ok) throw new Error(`${new URL(site.base).hostname} → HTTP ${res.status}`);
    return res;
  };
  return {
    list: async (start, end, first) => (await post("FolderListingService.aspx/GetFolderListing2", { repoName: site.repo, folderId: site.folder, getNewListing: !!first, start, end, sortColumn: "", sortAscending: true })).json(),
    // the pages of one file, in order: [{ num, id }]
    pages: async (entry) => { const d = (await (await post("DocumentService.aspx/GetBasicDocumentInfo", { repoName: site.repo, entryId: Number(entry) })).json())?.data; if (!d || !Array.isArray(d.pageInfos)) throw new Error("The archive did not describe this file."); return d.pageInfos.filter(Boolean).map((p) => ({ num: Number(p.pageNum), id: String(p.pageId) })).sort((a, b) => a.num - b.num); },
    // some pages of one file as a PDF, written to `file`: asked for, waited on, then fetched
    pdf: async (entry, range, file, { tries = 150 } = {}) => {
      const key = (await (await post(`GeneratePDF10.aspx?key=${encodeURIComponent(entry)}&PageRange=${encodeURIComponent(range)}&Watermark=0&repo=${encodeURIComponent(site.repo)}`, {})).text()).split(/\r?\n/)[0].trim();
      if (!/^[\w-]{8,}$/.test(key)) throw new Error("The archive would not make a PDF of this file.");
      for (let i = 0; ; i++) {
        await sleep(waitMs);
        const p = (await (await post("DocumentService.aspx/PDFTransition", { Key: key })).json())?.data;
        if (p?.finished) { if (!p.success) throw new Error(p.errMsg || "The archive could not make the PDF."); break; }
        if (i >= tries) throw new Error("The archive took too long to make the PDF.");
      }
      const res = await ask(`${site.base}/PDF10/${key}/${encodeURIComponent(entry)}`, { timeout: 600_000 });
      if (!res.ok) throw new Error(`${new URL(site.base).hostname} → HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.subarray(0, 4).toString("latin1") !== "%PDF") throw new Error("The archive did not return a PDF.");
      fs.writeFileSync(file, buf);
      return file;
    },
  };
}

// `texts(file)` and `join(parts, out)` stand in for the PDF tools in a test; `fetcher` for the sites.
export function createCountySites({ db, tx, normName, settingGet, settingSet, keepDir, fetcher = fetch, gapMs = Number(process.env.SITES_GAP_MS || 1500), now = Date.now, texts = pagesAsText, join = joinPages, onNew = () => {}, budget = {}, waitMs = 2000 }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS local_site_doc (doc_id TEXT PRIMARY KEY, sub TEXT NOT NULL, url TEXT, part TEXT, pages TEXT, label TEXT, seen_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS idx_local_site_doc_part ON local_site_doc(sub, part);
    CREATE TABLE IF NOT EXISTS local_site_part (sub TEXT NOT NULL, id TEXT NOT NULL, title TEXT, href TEXT, active INTEGER DEFAULT 1, pages INTEGER, modified TEXT, done_mark TEXT, checked_at INTEGER, error TEXT, docs INTEGER DEFAULT 0, first_seen INTEGER NOT NULL, PRIMARY KEY (sub, id));
    CREATE TABLE IF NOT EXISTS local_site_page (sub TEXT NOT NULL, part TEXT NOT NULL, page_id TEXT NOT NULL, role TEXT NOT NULL, year TEXT, period_start TEXT, period_end TEXT, PRIMARY KEY (sub, part, page_id));`);
  const BUDGET = { accounts: 40, pages: 60, chunk: 20, ...budget }, state = { running: false, at: null, current: null, errors: {} };
  const paused = () => settingGet("countySitesAuto") === "off";
  const get = async (url) => { const r = await fetcher(url, { headers: { "user-agent": UA, accept: "text/html,*/*" }, signal: AbortSignal.timeout(90_000) }); if (!r.ok) throw new Error(`${new URL(url).hostname} → HTTP ${r.status}`); return r.text(); };
  const putFiler = db.prepare(`INSERT INTO local_filer (filer_id, sub, county, first, middle, last, committee, display, office, filer_type, status, norm, first_seen, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)
    ON CONFLICT(filer_id) DO UPDATE SET first = excluded.first, middle = excluded.middle, last = excluded.last, committee = excluded.committee, display = excluded.display, office = excluded.office, norm = excluded.norm, fetched_at = excluded.fetched_at`);
  const putDoc = db.prepare(`INSERT INTO local_doc (doc_id, filer_id, sub, name, doc_type, kind, submitted, efiled, first_seen) VALUES (?, ?, ?, ?, 'Posted on the county’s own site', ?, ?, 0, ?)
    ON CONFLICT(doc_id) DO UPDATE SET filer_id = excluded.filer_id, name = excluded.name, kind = excluded.kind, submitted = COALESCE(excluded.submitted, local_doc.submitted)`);
  const putSiteDoc = db.prepare("INSERT INTO local_site_doc (doc_id, sub, url, part, pages, label, seen_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(doc_id) DO UPDATE SET url = excluded.url, part = excluded.part, pages = excluded.pages, label = excluded.label, seen_at = excluded.seen_at");
  const putPart = db.prepare("INSERT INTO local_site_part (sub, id, title, href, active, pages, modified, first_seen) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(sub, id) DO UPDATE SET title = excluded.title, href = excluded.href, active = excluded.active, pages = excluded.pages, modified = excluded.modified");
  const hasDoc = db.prepare("SELECT 1 FROM local_doc WHERE doc_id = ?");
  const count = (site) => { const n = db.prepare("SELECT (SELECT COUNT(*) FROM local_filer WHERE sub = ?) filers, (SELECT COUNT(*) FROM local_doc WHERE sub = ?) docs").get(site.sub, site.sub); db.prepare("UPDATE local_source SET filers = ?, docs = ?, synced_at = ?, error = NULL WHERE sub = ?").run(n.filers, n.docs, now(), site.sub); };
  // one account: a person (by name and office, so the same seat in two cycles is one account) or a committee
  function filer(site, { name, office = "", person = true, key = null }) {
    const id = `SITE-${site.county.toUpperCase()}-${(key || sha(`${normName(name)}|${normName(office)}`).slice(0, 12)).toUpperCase()}`, p = person ? personParts(name) : { first: "", middle: "", last: "" };
    putFiler.run(id, site.sub, site.county, p.first || null, p.middle || null, p.last || null, person ? null : name, name, office || null, person ? "Candidate" : "Committee", normName(person ? `${p.first} ${p.last}` : name), now(), now());
    return id;
  }
  // one report: true when it was not on file before
  function report(site, { docId, filerId, name, kind, submitted, url = null, part = null, pages = null, label = "" }) {
    const fresh = !hasDoc.get(docId);
    putDoc.run(docId, filerId, site.sub, name, kind, submitted || null, now());
    putSiteDoc.run(docId, site.sub, url, part, pages, label, now());
    return fresh;
  }

  // ---- Sumner ----
  async function syncSumner(site) {
    const origin = new URL(site.url).origin, first = await get(site.url), paths = [...new Set([new URL(site.url).pathname, ...parseSumnerMenu(first)])];
    let added = 0;
    for (const [i, p] of paths.entries()) {
      if (i) await sleep(gapMs);
      const html = i ? await get(origin + p) : first, cycle = (p.match(/(?:19|20)\d\d/g) || []).at(-1) || "", rows = parseSumnerCycle(html, cycle);
      tx(() => {
        for (const r of rows) added += report(site, { docId: `SUMNER-${sha(r.href).slice(0, 16).toUpperCase()}`, filerId: filer(site, { name: r.name, office: r.office, person: !GROUP.test(r.name) }), name: r.label, kind: r.kind, submitted: r.year || null, url: new URL(r.href, origin).href, part: p, label: r.label }) ? 1 : 0;
        putPart.run(site.sub, p, `Election cycle ${cycle || "page"}`, p, 1, null, null, now());
        db.prepare("UPDATE local_site_part SET checked_at = ?, docs = ?, error = NULL WHERE sub = ? AND id = ?").run(now(), rows.length, site.sub, p);
      });
    }
    if (!db.prepare("SELECT 1 FROM local_site_doc WHERE sub = ? LIMIT 1").get(site.sub)) throw new Error("No reports were found on Sumner’s cycle pages; the site may have changed.");
    return added;
  }

  // ---- Wilson ----
  async function syncWilson(site, { force = false } = {}) {
    const origin = new URL(site.url).origin, key = `siteListAt:${site.sub}`;
    if (force || now() - Number(settingGet(key) || 0) > 6.5 * DAY) {
      const list = parseWilsonIndex(await get(site.url));
      if (list.length < 50) throw new Error("Wilson’s index of accounts could not be read.");
      tx(() => { for (const a of list) putPart.run(site.sub, a.id, a.title, a.href, a.active ? 1 : 0, null, null, now()); });
      settingSet(key, String(now()));
    }
    // accounts never opened first (open ones before archived ones, newest first), then open ones not looked at for a week
    const due = db.prepare("SELECT * FROM local_site_part WHERE sub = ? AND (checked_at IS NULL OR (active = 1 AND checked_at < ?)) ORDER BY checked_at IS NOT NULL, active DESC, CAST(id AS INTEGER) DESC LIMIT ?").all(site.sub, now() - 7 * DAY, BUDGET.accounts);
    let added = 0;
    for (const part of due) {
      await sleep(gapMs);
      state.current = `${site.county}: ${part.title}`;
      try {
        const files = parseWilsonAccount(await get(origin + part.href)), who = parseAccountTitle(part.title), mine = files.filter((f) => f.id === part.id && (f.kind === "cfd" || f.kind === "interim"));
        tx(() => {
          const filerId = mine.length ? filer(site, who) : null;
          for (const f of mine) added += report(site, { docId: `WILSON-${f.id}-${f.serial}`, filerId, name: f.label, kind: f.kind, submitted: f.date || who.year || null, url: origin + f.href, part: part.id, label: f.label }) ? 1 : 0;
          db.prepare("UPDATE local_site_part SET checked_at = ?, docs = ?, error = NULL WHERE sub = ? AND id = ?").run(now(), mine.length, site.sub, part.id);
        });
      } catch (e) { db.prepare("UPDATE local_site_part SET checked_at = ?, error = ? WHERE sub = ? AND id = ?").run(now(), String(e.message).slice(0, 200), site.sub, part.id); throw e; }
    }
    return added;
  }

  // ---- Blount ----
  const keptFile = (docId) => path.join(keepDir, `${docId}.pdf`);
  async function syncBlount(site, { force = false } = {}) {
    const wl = archive(site, fetcher, waitMs), key = `siteListAt:${site.sub}`;
    if (force || now() - Number(settingGet(key) || 0) > 6.5 * DAY) {
      const all = [];
      for (let start = 0, total = 1; start < total && start < 5000; start += 40) {
        if (start) await sleep(gapMs);
        const page = parseArchiveList(await wl.list(start, start + 40, start === 0));
        total = page.total; all.push(...page.entries);
        if (!page.entries.length) break;
      }
      if (!all.length) throw new Error("Blount’s archive listed no files.");
      tx(() => { for (const e of all) putPart.run(site.sub, e.id, e.name, null, 1, e.pages, e.modified, now()); });
      settingSet(key, String(now()));
    }
    // files that are new, or have changed since they were last cut into reports; the most recently changed first
    const due = db.prepare("SELECT * FROM local_site_part WHERE sub = ? AND pages > 0 AND (done_mark IS NULL OR done_mark != (pages || '|' || COALESCE(modified, ''))) ORDER BY modified DESC").all(site.sub);
    let added = 0, used = 0;
    for (const part of due) {
      if (used >= BUDGET.pages) break;
      state.current = `${site.county}: ${part.title}`;
      await sleep(gapMs);
      const r = await cut(site, wl, part, BUDGET.pages - used);
      used += r.read; added += r.added;
    }
    return added;
  }
  // One candidate's file: learn what each page not seen before is, then lay the reports out again.
  async function cut(site, wl, part, room) {
    const pages = await wl.pages(part.id), seen = new Map(db.prepare("SELECT page_id, role, year, period_start, period_end FROM local_site_page WHERE sub = ? AND part = ?").all(site.sub, part.id).map((p) => [p.page_id, p]));
    const fresh = pages.filter((p) => !seen.has(p.id)), runs = [], held = new Map(); // held: page id → { file, page } for the PDFs in hand
    for (const p of fresh) { const last = runs[runs.length - 1]; if (last && last.length < BUDGET.chunk && p.num === last[last.length - 1].num + 1) last.push(p); else runs.push([p]); }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "site-"));
    let read = 0, added = 0;
    try {
      const putPage = db.prepare("INSERT OR REPLACE INTO local_site_page (sub, part, page_id, role, year, period_start, period_end) VALUES (?, ?, ?, ?, ?, ?, ?)");
      for (const [i, run] of runs.entries()) {
        if (read >= room && i) break; // the rest of a long file waits for the next run
        if (i) await sleep(gapMs);
        const file = await wl.pdf(part.id, pageRange(run.map((p) => p.num)), path.join(dir, `run-${i}.pdf`)), words = await texts(file);
        if (words.length !== run.length) throw new Error(`The archive returned ${words.length} pages where ${run.length} were asked for.`);
        tx(() => run.forEach((p, k) => { const f = pageFacts(words[k], new Date(now()).getFullYear()); putPage.run(site.sub, part.id, p.id, f.role, f.year || null, f.from, f.to); seen.set(p.id, { page_id: p.id, role: f.role, year: f.year, period_start: f.from, period_end: f.to }); held.set(p.id, { file, page: k + 1 }); }));
        read += run.length;
      }
      if (pages.some((p) => !seen.has(p.id))) return { read, added }; // not every page is known yet
      const segs = splitBundle(pages.map((p) => { const s = seen.get(p.id); return { id: p.id, role: s.role, year: s.year, from: s.period_start, to: s.period_end }; })).filter((s) => s.ids.length);
      const filerId = `SITE-${site.county.toUpperCase()}-${part.id}`, wanted = new Set(), toKeep = [];
      tx(() => {
        if (segs.length) filer(site, { name: part.title, key: part.id });
        for (const s of segs) {
          const docId = `BLOUNT-${part.id}-${s.ids[0]}`, was = db.prepare("SELECT d.extract_status st, s.pages FROM local_doc d LEFT JOIN local_site_doc s ON s.doc_id = d.doc_id WHERE d.doc_id = ?").get(docId), ids = JSON.stringify(s.ids);
          wanted.add(docId);
          const name = `${s.kind === "interim" ? "Interim report" : "Campaign financial disclosure"}${s.from ? `, ${s.from} to ${s.to}` : s.year ? `, ${s.year}` : ""}${s.cover ? "" : " (no cover page found)"}`;
          if (report(site, { docId, filerId, name, kind: s.kind, submitted: s.year || null, part: part.id, pages: ids, label: name })) { added++; if (s.ids.every((id) => held.has(id))) toKeep.push({ docId, parts: s.ids.map((id) => held.get(id)) }); }
          else if (was?.pages && was.pages !== ids && was.st !== "none") { db.prepare("UPDATE local_doc SET extract_status = 'none', error = NULL WHERE doc_id = ? AND extract_status IN ('done','failed')").run(docId); try { fs.rmSync(keptFile(docId), { force: true }); } catch { /* not kept */ } } // the county added to this report: read it again
        }
        // a report whose cover is gone from the file: dropped when nothing was read from it
        for (const d of db.prepare("SELECT doc_id FROM local_site_doc WHERE sub = ? AND part = ?").all(site.sub, part.id)) {
          if (wanted.has(d.doc_id) || db.prepare("SELECT 1 FROM local_item WHERE doc_id = ? LIMIT 1").get(d.doc_id)) continue;
          db.prepare("DELETE FROM local_doc WHERE doc_id = ? AND extract_status IN ('none','failed')").run(d.doc_id);
          if (!hasDoc.get(d.doc_id)) db.prepare("DELETE FROM local_site_doc WHERE doc_id = ?").run(d.doc_id);
        }
        db.prepare("UPDATE local_site_part SET done_mark = ?, checked_at = ?, docs = ?, error = NULL WHERE sub = ? AND id = ?").run(`${part.pages}|${part.modified || ""}`, now(), segs.length, site.sub, part.id);
      });
      // the pages are in hand: keep each new report's own PDF so the reader need not ask the archive for them again
      fs.mkdirSync(keepDir, { recursive: true });
      for (const k of toKeep) { try { await join(k.parts, keptFile(k.docId)); } catch { /* the reader will fetch it */ } }
      return { read, added };
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }

  const SYNC = { cycles: syncSumner, accounts: syncWilson, archive: syncBlount };
  // One pass: each site gets its turn, a bounded amount of work each. `only` names one site; `force` lists it again now.
  async function run({ only = null, force = false } = {}) {
    if (state.running) return { error: "Already running." };
    Object.assign(state, { running: true, at: now(), current: null });
    const out = {};
    try {
      for (const site of SITES) {
        if (only && only !== site.sub) continue;
        // a site that lists everything in a few pages is only asked again after a week
        if (site.kind === "cycles" && !force && now() - Number(settingGet(`siteListAt:${site.sub}`) || 0) < 6.5 * DAY) continue;
        state.current = site.county;
        try {
          out[site.sub] = await SYNC[site.kind](site, { force });
          if (site.kind === "cycles") settingSet(`siteListAt:${site.sub}`, String(now()));
          delete state.errors[site.sub];
          count(site);
        } catch (e) { state.errors[site.sub] = e.message; try { db.prepare("UPDATE local_source SET error = ? WHERE sub = ?").run(String(e.message).slice(0, 300), site.sub); } catch { /* closing */ } console.warn(`[county sites] ${site.county}: ${e.message}`); }
      }
      const added = Object.values(out).reduce((a, n) => a + (n || 0), 0);
      if (added) { console.log(`[county sites] ${added} new report${added === 1 ? "" : "s"}: ${Object.entries(out).filter(([, n]) => n).map(([s, n]) => `${siteOf(s).county} ${n}`).join(", ")}`); onNew(added); }
      return { ok: true, added: out, errors: { ...state.errors } };
    } finally { state.running = false; state.current = null; }
  }
  const tick = () => { if (!paused() && !state.running) run().catch((e) => console.warn("[county sites]", e.message)); };

  // ---- for the reader ----
  const docRow = db.prepare("SELECT * FROM local_site_doc WHERE doc_id = ?");
  const of = (doc) => (siteOf(doc?.sub) ? docRow.get(doc.doc_id) || null : null);
  const kept = (docId) => { const f = keptFile(docId); try { return fs.statSync(f).size > 500 ? f : null; } catch { return null; } };
  // the PDF of one report, from the county's site
  async function pdf(doc) {
    const site = siteOf(doc.sub), row = docRow.get(doc.doc_id);
    if (!site || !row) throw new Error("This report’s place on the county’s site is not on file.");
    if (site.kind !== "archive") {
      const r = await fetcher(row.url, { headers: { "user-agent": UA, accept: "application/pdf,*/*" }, signal: AbortSignal.timeout(180_000) });
      if (!r.ok) throw new Error(`${new URL(row.url).hostname} → HTTP ${r.status}`);
      return Buffer.from(await r.arrayBuffer());
    }
    const wl = archive(site, fetcher, waitMs), where = new Map((await wl.pages(row.part)).map((p) => [p.id, p.num])), nums = JSON.parse(row.pages || "[]").map((id) => where.get(String(id)));
    if (!nums.length || nums.some((n) => !n)) { db.prepare("UPDATE local_site_part SET done_mark = NULL WHERE sub = ? AND id = ?").run(site.sub, row.part); throw new Error("The county changed this file; it will be cut into reports again before this one is read."); }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "site-"));
    try { return fs.readFileSync(await wl.pdf(row.part, pageRange(nums), path.join(dir, "report.pdf"))); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
  // a report that has been read no longer needs its kept copy
  const done = (docId) => { try { fs.rmSync(keptFile(docId), { force: true }); } catch { /* none */ } };
  const linkOf = (sub) => siteOf(sub)?.url || null;

  function status() {
    const parts = Object.fromEntries(db.prepare("SELECT sub, COUNT(*) n, SUM(checked_at IS NOT NULL AND (done_mark IS NOT NULL OR pages IS NULL)) done, SUM(pages) pages, MAX(checked_at) at FROM local_site_part GROUP BY sub").all().map((r) => [r.sub, r]));
    const docs = Object.fromEntries(db.prepare("SELECT sub, COUNT(*) n, SUM(extract_status = 'done') read, SUM(extract_status = 'none') waiting, SUM(extract_status = 'failed') failed FROM local_doc WHERE sub IN (SELECT value FROM json_each(?)) GROUP BY sub").all(JSON.stringify(SITES.map((s) => s.sub))).map((r) => [r.sub, r]));
    return { running: state.running, current: state.current, at: state.at, paused: paused(),
      sites: SITES.map((s) => ({ sub: s.sub, county: s.county, url: s.url, what: s.what, unit: s.kind === "archive" ? "candidate files" : s.kind === "accounts" ? "accounts" : "cycle pages", parts: parts[s.sub]?.n || 0, partsDone: parts[s.sub]?.done || 0, checkedAt: parts[s.sub]?.at || null,
        reports: docs[s.sub]?.n || 0, read: docs[s.sub]?.read || 0, waiting: docs[s.sub]?.waiting || 0, failed: docs[s.sub]?.failed || 0, error: state.errors[s.sub] || null })),
      notRead: NOT_READ };
  }
  return { run, tick, status, of, kept, pdf, done, linkOf, state, setPaused: (off) => settingSet("countySitesAuto", off ? "off" : "on") };
}
