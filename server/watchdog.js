// Local watchdog: what the Tennessee Comptroller of the Treasury has published about each county, beside the
// county's officials and donors already on file here.
//
//   Investigations  the Comptroller's investigative reports (one public page lists them all, 2018 on). Each
//                   report is a PDF; its text is read once and kept, the PDF is not.
//   Audits          the two-page summary the Comptroller posts for each county's yearly audit: how many
//                   findings, and what they were, office by office. The full audit list is only served by a
//                   search service the Comptroller's page loads, which the app does not use; each county has
//                   a link to it.
//
// The site's robots file allows every page. Requests are spaced and few per run, and nothing is asked twice.
//
// A person on file here whose first and last name appear in a report about the same county is listed as
// "possible", with the sentence the name is in. A name is not a person: nothing is scored, and the page says so.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { parseDonorName } from "./identity.js";

const run = promisify(execFile);
const DAY = 86_400_000;
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15";
export const SITE = "https://comptroller.tn.gov";
export const INVESTIGATIONS = `${SITE}/office-functions/investigations/find.html`;
export const AUDITS = `${SITE}/office-functions/la/reports/audit-reports.html`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const strip = (h) => String(h || "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#39;|&rsquo;|&#x27;/g, "’").replace(/&quot;/g, '"').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/\s+/g, " ").trim();
const MONTH = { january: 1, february: 2, march: 3, april: 4, may: 5, june: 6, july: 7, august: 8, september: 9, october: 10, november: 11, december: 12 };
// "December 2, 2026" as 2026-12-02
export const dayOf = (s) => { const m = String(s || "").match(/([A-Z][a-z]+)\.?\s+(\d{1,2}),?\s+(\d{4})/); const mo = m && MONTH[m[1].toLowerCase()]; return mo ? `${m[3]}-${String(mo).padStart(2, "0")}-${m[2].padStart(2, "0")}` : ""; };
const squash = (s) => String(s || "").toLowerCase().replace(/[^a-z]/g, "");

// the investigations page: one table row per report → [{ url, title, date, year, kind, exhibit }]
export function parseInvestigations(html) {
  const out = [], seen = new Set();
  for (const row of String(html || "").matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const links = [...row[1].matchAll(/<a[^>]+href="([^"]+\.pdf)"[^>]*>([\s\S]*?)<\/a>/gi)].map((m) => ({ href: m[1].replace(/&amp;/g, "&"), text: strip(m[2]) }));
    const main = links.find((l) => !/exhibit/i.test(l.text)) || links[0];
    if (!main || !/\/cot\/ia\//i.test(main.href) || seen.has(main.href)) continue;
    seen.add(main.href);
    const cells = [...row[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((c) => strip(c[1])), date = dayOf(cells[cells.length - 1] || ""), place = main.href.match(/advanced-search\/(\d{4})\/([^/]+)\//);
    const exhibit = links.find((l) => l !== main && /exhibit/i.test(l.text));
    out.push({ url: new URL(main.href, SITE).href, title: main.text.replace(/\s+report$/i, "").trim(), date, year: date.slice(0, 4) || place?.[1] || "", kind: (place?.[2] || "").replace(/-+/g, " ").trim(), exhibit: exhibit ? new URL(exhibit.href, SITE).href : "" });
  }
  return out;
}
// the county audit page: every county with the Comptroller's own link to its audits, and a star where the
// newest year's report is out → { year, counties: [{ county, ready, link }] }
export function parseAuditCounties(html, counties) {
  const by = new Map(counties.map((c) => [squash(c), c])), out = new Map(), text = String(html || "");
  for (const m of text.matchAll(/<a[^>]+href="([^"]*advanced-search[^"]*)"[^>]*>([\s\S]*?)<\/a>(?=([\s\S]{0,60}))/gi)) {
    const county = by.get(squash(strip(m[2]))) || by.get(squash(strip(m[2]) + (m[3].match(/^[a-z]+/i)?.[0] || ""))); // the page writes one county with its last letter outside the link
    if (!county || out.has(county)) continue;
    const href = m[1].replace(/&#61;/g, "=").replace(/&amp;/g, "&").replace(/ /g, "%20");
    out.set(county, { county, ready: /^[a-z]*\s*\*/i.test(strip(m[3].split(/<a\b/i)[0])), link: new URL(href, SITE).href });
  }
  return { year: (strip(text).match(/Fiscal Year Ended June 30, (\d{4})/i) || [])[1] || "", counties: [...out.values()] };
}
// where a county's audit summary is posted: .../2026/county/FY26VanBurenHotSheet.pdf
export const summaryUrl = (county, year) => `${SITE}/content/dam/cot/la/advanced-search/${year}/county/FY${String(year).slice(2)}${String(county).replace(/[^A-Za-z]/g, "")}HotSheet.pdf`;
const COUNT = { no: 0, zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20 };
// an audit summary's text → { county, year, findings, opinion, offices: [{ office, items }] }
export function parseSummary(text) {
  const t = String(text || ""), flat = t.replace(/\s+/g, " ");
  const said = flat.match(/resulted in (\w+) findings?\b/i), none = /did not result in any findings|resulted in no findings|no findings/i.test(flat);
  const n = said ? (COUNT[said[1].toLowerCase()] ?? (Number(said[1]) || null)) : none ? 0 : null;
  const offices = [], body = t.split(/FINDINGS BY OFFICE/i)[1] || "";
  let cur = null, item = null;
  for (const raw of body.split(/CORDELL HULL BUILDING|DATA SNAPSHOT/i)[0].split("\n")) {
    const l = raw.replace(/\s+/g, " ").trim();
    if (!l || /^The following are summaries/i.test(l)) continue;
    if (/^[•●▪■\-*]\s*/.test(l)) { item = l.replace(/^[•●▪■\-*]\s*/, ""); if (!cur) offices.push(cur = { office: "", items: [] }); cur.items.push(item); }
    else if (item != null && !/[.!?]$/.test(item) && !/^Offices? of\b/i.test(l)) { item = `${item} ${l}`; cur.items[cur.items.length - 1] = item; }
    else { offices.push(cur = { office: l, items: [] }); item = null; }
  }
  return { county: (flat.match(/((?:[A-Z][a-z]+[A-Z]?[a-z]*)(?: [A-Z][a-z]+)?) County, Tennessee/) || [])[1] || "", year: (flat.match(/YEAR ENDED\s+JUNE 30, (\d{4})/i) || [])[1] || "",
    findings: n ?? (offices.length ? offices.reduce((a, o) => a + o.items.length, 0) : null), opinion: (flat.match(/financial statements (?:is|are) (\w+)/i) || [])[1]?.toLowerCase() || "", offices: offices.filter((o) => o.items.length) };
}
// which county a report is about: its title if it names one, else the county its opening pages name most
export function countyOf(title, text, counties) {
  const pick = (s) => { let best = null; for (const c of counties) { const n = (String(s).match(new RegExp(`\\b${c.replace(/ /g, "\\s+")}\\s+County\\b`, "gi")) || []).length; if (n && (!best || n > best.n)) best = { county: c, n }; } return best; };
  const a = pick(title);
  if (a) return { county: a.county, how: "title" };
  const b = pick(String(text || "").slice(0, 9000));
  return b ? { county: b.county, how: "text" } : { county: "", how: "" };
}
// Every report carries the Comptroller's own name on its letter and says it was sent to the Governor. Those
// two names are on every report whatever it is about, so they are taken out before names are looked for.
export const withoutLetter = (text) => String(text || "").replace(/[A-Z][a-z]+\s+(?:[A-Z]\.\s+)?[A-Z][A-Za-z]+,?\s+(?=Comptroller of the Treasury)/g, " ").replace(/\bGovernor\s+[A-Z][a-z]+\s+(?:[A-Z]\.\s+)?[A-Z][a-z]+/g, "the Governor");
const STOP = "AND|THE|FOR|WITH|FROM|THAT|WHO|WAS|HAD|HIS|HER";
const esc = (s) => String(s || "").toUpperCase().replace(/[^A-Z' -]/g, "").trim().replace(/[-' ]+/g, "[-’' ]?");
// is this first and last name in the text, together? → the sentence it is in, or null
export function nameIn(text, first, last) {
  const f = esc(String(first).split(/\s+/)[0]), l = esc(last);
  if (f.replace(/\W/g, "").length < 2 || l.replace(/\W/g, "").length < 2) return null;
  const up = String(text || "").toUpperCase();
  const m = new RegExp(`(?<![A-Z])${f}(?:\\s+[A-Z]\\.?|\\s+(?!(?:${STOP})\\b)[A-Z]{3,})?\\s+${l}(?![A-Z])|(?<![A-Z])${l},\\s*${f}(?![A-Z])`).exec(up);
  if (!m) return null;
  const src = String(text), a = Math.max(0, src.lastIndexOf(". ", m.index - 1) + 1, src.lastIndexOf("\n\n", m.index - 1) + 2, m.index - 260), z = src.indexOf(".", m.index + m[0].length), end = Math.min(src.length, z < 0 ? m.index + 260 : z + 1, m.index + 320);
  return src.slice(a, end).replace(/\s+/g, " ").trim();
}

export function registerWatchdog(app, { db, settingGet, settingSet, counties = {}, fetcher = fetch, toText = null, gapMs = Number(process.env.WATCHDOG_GAP_MS || 2000), background = true, now = Date.now }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS tn_investigation (url TEXT PRIMARY KEY, title TEXT NOT NULL, date TEXT, year TEXT, kind TEXT, exhibit TEXT, county TEXT, county_how TEXT, text TEXT, first_seen INTEGER NOT NULL, read_at INTEGER, error TEXT);
    CREATE INDEX IF NOT EXISTS idx_tn_investigation_county ON tn_investigation(county);
    CREATE TABLE IF NOT EXISTS tn_audit (county TEXT NOT NULL, year TEXT NOT NULL, url TEXT NOT NULL, findings INTEGER, offices TEXT, opinion TEXT, checked_at INTEGER NOT NULL, error TEXT, PRIMARY KEY (county, year));`);
  const NAMES = Object.values(counties).sort((a, b) => b.length - a.length);
  const fail = (res, code, message) => res.status(code).json({ error: { message } }), qstr = (v) => (typeof v === "string" ? v.trim() : "");
  const has = (t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
  const get = (k, d) => { try { const v = JSON.parse(settingGet(k) || "null"); return v ?? d; } catch { return d; } }, put = (k, v) => settingSet(k, JSON.stringify(v));
  const state = { running: false, what: "", errors: [], finishedAt: null };
  const gap = () => (gapMs > 0 ? sleep(gapMs) : null);
  async function page(url, { binary = false } = {}) {
    const r = await fetcher(url, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(90_000) });
    if (!r.ok) throw Object.assign(new Error(`${new URL(url).host} → HTTP ${r.status}`), { status: r.status });
    return binary ? Buffer.from(await r.arrayBuffer()) : r.text();
  }
  const pdfText = toText || (async (buf) => {
    const file = path.join(os.tmpdir(), `fec-watchdog-${process.pid}-${Math.round(now())}.pdf`);
    fs.writeFileSync(file, buf);
    try { return (await run("pdftotext", ["-layout", file, "-"], { timeout: 120_000, maxBuffer: 64 * 1024 * 1024 })).stdout; } finally { try { fs.unlinkSync(file); } catch { /* gone */ } }
  });

  // ---- the two lists, looked at once a week ----
  async function syncLists({ force = false } = {}) {
    const did = { investigations: 0, audits: 0 };
    if (force || now() - (Number(get("watchdogListAt", 0)) || 0) > 7 * DAY) {
      const list = parseInvestigations(await page(INVESTIGATIONS));
      if (list.length < 50) throw new Error(`The Comptroller's investigations page listed ${list.length} reports, far fewer than it holds, so it was not taken.`);
      const ins = db.prepare("INSERT OR IGNORE INTO tn_investigation (url, title, date, year, kind, exhibit, county, county_how, first_seen) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
      db.exec("BEGIN");
      try { for (const r of list) { const c = countyOf(r.title, "", NAMES); did.investigations += Number(ins.run(r.url, r.title, r.date, r.year, r.kind, r.exhibit, c.county, c.how, now()).changes); db.prepare("UPDATE tn_investigation SET exhibit = ?, date = ? WHERE url = ?").run(r.exhibit, r.date, r.url); } db.exec("COMMIT"); }
      catch (e) { try { db.exec("ROLLBACK"); } catch { /* closed */ } throw e; }
      put("watchdogListAt", now());
      await gap();
    }
    if (force || now() - (Number(get("watchdogAuditAt", 0)) || 0) > 7 * DAY) {
      const a = parseAuditCounties(await page(AUDITS), NAMES);
      if (a.counties.length < Math.min(80, NAMES.length * 0.8)) throw new Error(`The Comptroller's county audit page named ${a.counties.length} counties, so it was not taken.`);
      put("watchdogAudit", a); put("watchdogAuditAt", now()); did.audits = a.counties.filter((c) => c.ready).length;
      await gap();
    }
    return did;
  }
  // ---- investigations: each report's text, read once, newest first ----
  async function readSome({ budget = 6 } = {}) {
    const rows = db.prepare("SELECT url, title, county FROM tn_investigation WHERE read_at IS NULL OR (error IS NOT NULL AND read_at < ?) ORDER BY date DESC LIMIT ?").all(now() - 7 * DAY, budget);
    let read = 0;
    for (const r of rows) {
      try {
        const buf = await page(r.url, { binary: true });
        if (buf.length > 60e6) throw new Error("the report is too large to read here");
        const text = String(await pdfText(buf)).replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").slice(0, 400_000), c = r.county ? { county: r.county, how: "title" } : countyOf(r.title, text, NAMES);
        db.prepare("UPDATE tn_investigation SET text = ?, county = ?, county_how = ?, read_at = ?, error = NULL WHERE url = ?").run(text, c.county, c.how, now(), r.url);
        read++; memo.clear();
      } catch (e) { db.prepare("UPDATE tn_investigation SET read_at = ?, error = ? WHERE url = ?").run(now(), String(e.message).slice(0, 200), r.url); state.errors.push(`${r.title}: ${e.message}`); }
      await gap();
    }
    return { read, left: db.prepare("SELECT COUNT(*) n FROM tn_investigation WHERE read_at IS NULL").get().n };
  }
  // ---- audit summaries: the newest year where the page says it is out, and the year before for every county ----
  async function summaries({ budget = 6 } = {}) {
    const a = get("watchdogAudit", null), year = Number(a?.year) || 0;
    if (!year) return { read: 0, left: 0 };
    const have = new Map(db.prepare("SELECT county, year, error, checked_at at FROM tn_audit").all().map((r) => [`${r.county}|${r.year}`, r]));
    const due = (c, y, wait) => { const h = have.get(`${c}|${y}`); return !h || (h.error && now() - h.at > wait); };
    const want = [...a.counties.filter((c) => c.ready && due(c.county, year, 7 * DAY)).map((c) => [c.county, year]), ...a.counties.filter((c) => due(c.county, year - 1, 60 * DAY)).map((c) => [c.county, year - 1])];
    let read = 0;
    for (const [county, y] of want.slice(0, budget)) {
      const url = summaryUrl(county, y), save = db.prepare("INSERT OR REPLACE INTO tn_audit (county, year, url, findings, offices, opinion, checked_at, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
      try {
        const s = parseSummary(await pdfText(await page(url, { binary: true })));
        if (s.findings == null) throw new Error("the summary could not be read");
        save.run(county, String(y), url, s.findings, JSON.stringify(s.offices), s.opinion, now(), null); read++;
      } catch (e) { save.run(county, String(y), url, null, null, null, now(), e.status === 404 ? "no summary is posted at the usual address" : String(e.message).slice(0, 200)); if (e.status !== 404) state.errors.push(`${county} ${y}: ${e.message}`); }
      await gap();
    }
    return { read, left: Math.max(0, want.length - budget) };
  }
  async function runAll({ force = false, budget = 6 } = {}) {
    if (state.running) return null;
    Object.assign(state, { running: true, what: "the Comptroller's lists", errors: [] });
    const did = {};
    try {
      try { did.lists = await syncLists({ force }); } catch (e) { state.errors.push(e.message); }
      state.what = "investigation reports"; did.reports = await readSome({ budget });
      state.what = "audit summaries"; did.summaries = await summaries({ budget });
      return did;
    } finally { Object.assign(state, { running: false, what: "", finishedAt: now() }); put("watchdogAt", now()); }
  }

  // ---- the county's people on file here ----
  const COUNTED = "('ok','approved','edited')";
  function people(county) {
    const out = [];
    if (has("tn_interest")) for (const r of db.prepare("SELECT name, last, position, MAX(year) year, fid FROM tn_interest WHERE county = ? GROUP BY name, position").all(county)) {
      const last = String(r.last || "").trim(), first = String(r.name || "").replace(new RegExp(`\\s*${last.replace(/[^A-Za-z' -]/g, "")}.*$`, "i"), "").trim().split(/\s+/)[0] || "";
      if (first && last) out.push({ first, last, name: r.name, as: `official: ${r.position || "office not stated"} (${r.year} statement of interests)`, kind: "official", fid: r.fid });
    }
    if (has("local_filer")) for (const r of db.prepare("SELECT filer_id id, display, first, last, office FROM local_filer WHERE county = ? AND COALESCE(first, '') != '' AND COALESCE(last, '') != ''").all(county))
      out.push({ first: r.first, last: r.last, name: r.display || `${r.first} ${r.last}`, as: `candidate or officeholder with a campaign account${r.office ? `: ${r.office}` : ""}`, kind: "filer", filerId: r.id });
    if (has("local_item") && has("local_filer")) for (const r of db.prepare(`SELECT MAX(i.name) name, SUM(i.amount) total FROM local_item i JOIN local_filer f ON f.filer_id = i.filer_id WHERE f.county = ? AND i.kind IN ('contribution','inkind') AND i.review IN ${COUNTED} GROUP BY i.norm ORDER BY total DESC LIMIT 4000`).all(county)) {
      const p = parseDonorName(r.name);
      if (p.person && p.last && p.given) out.push({ first: p.given, last: p.last, name: r.name, as: `donor to county campaign accounts ($${Math.round(r.total).toLocaleString("en-US")} on file)`, kind: "donor", total: r.total });
    }
    return out;
  }
  const memo = new Map();
  // names on file for the county that also appear in a report about the county: possible, never more
  function possible(county) {
    const reports = db.prepare("SELECT url, title, date, text FROM tn_investigation WHERE county = ? AND text IS NOT NULL").all(county), who = people(county), tag = `${reports.length}|${who.length}`;
    if (memo.get(county)?.tag === tag) return memo.get(county).rows;
    const rows = [], seen = new Set();
    for (const r of reports) {
      r.text = withoutLetter(r.text);
      const words = new Set(r.text.toUpperCase().split(/[^A-Z'’-]+/));
      for (const p of who) {
        const f = String(p.first).toUpperCase().split(/\s+/)[0], l = String(p.last).toUpperCase(), k = `${r.url}|${f}|${l}|${p.kind}`;
        if (seen.has(k) || !words.has(f) || !l.split(/\s+/).every((w) => words.has(w))) continue;
        const quote = nameIn(r.text, p.first, p.last);
        if (quote) { seen.add(k); rows.push({ name: p.name, as: p.as, kind: p.kind, fid: p.fid || null, filerId: p.filerId || null, report: { title: r.title, date: r.date, url: r.url }, quote }); }
      }
    }
    rows.sort((a, b) => (b.report.date || "").localeCompare(a.report.date || "") || a.name.localeCompare(b.name));
    memo.set(county, { tag, rows });
    return rows;
  }

  function status() {
    const n = db.prepare("SELECT COUNT(*) n, SUM(read_at IS NOT NULL AND error IS NULL) read, SUM(error IS NOT NULL) failed, SUM(COALESCE(county, '') = '' AND read_at IS NOT NULL) nowhere, MIN(date) first, MAX(date) newest FROM tn_investigation").get(), a = get("watchdogAudit", null);
    return { on: settingGet("watchdogAuto") !== "off", running: state.running, what: state.what, errors: state.errors.slice(-4), lastAt: Number(get("watchdogAt", 0)) || null, listAt: Number(get("watchdogListAt", 0)) || null,
      investigations: { listed: n.n, read: n.read || 0, failed: n.failed || 0, nowhere: n.nowhere || 0, first: n.first, newest: n.newest },
      audits: { year: a?.year || "", ready: a ? a.counties.filter((c) => c.ready).length : 0, summaries: db.prepare("SELECT COUNT(*) n FROM tn_audit WHERE error IS NULL").get().n, missing: db.prepare("SELECT COUNT(*) n FROM tn_audit WHERE error IS NOT NULL").get().n },
      source: { investigations: INVESTIGATIONS, audits: AUDITS } };
  }
  app.get("/api/tn/watchdog/status", (_req, res) => res.json(status()));
  app.get("/api/tn/watchdog", (_req, res) => {
    const inv = new Map(db.prepare("SELECT county, COUNT(*) n, MAX(date) newest, SUM(read_at IS NOT NULL AND error IS NULL) read FROM tn_investigation WHERE COALESCE(county, '') != '' GROUP BY county").all().map((r) => [r.county, r]));
    const aud = new Map();
    for (const r of db.prepare("SELECT county, year, findings FROM tn_audit WHERE error IS NULL ORDER BY year").all()) aud.set(r.county, r);
    const officials = has("tn_interest") ? new Map(db.prepare("SELECT county, COUNT(DISTINCT name) n FROM tn_interest GROUP BY county").all().map((r) => [r.county, r.n])) : new Map();
    const filers = has("local_filer") ? new Map(db.prepare("SELECT county, COUNT(*) n FROM local_filer GROUP BY county").all().map((r) => [r.county, r.n])) : new Map();
    res.json({ status: status(), counties: [...NAMES].sort().map((c) => ({ county: c, investigations: inv.get(c)?.n || 0, read: inv.get(c)?.read || 0, newest: inv.get(c)?.newest || "", audit: aud.get(c) ? { year: aud.get(c).year, findings: aud.get(c).findings } : null, officials: officials.get(c) || 0, accounts: filers.get(c) || 0 })),
      elsewhere: db.prepare("SELECT url, title, date, kind, exhibit FROM tn_investigation WHERE COALESCE(county, '') = '' AND read_at IS NOT NULL ORDER BY date DESC LIMIT 200").all() });
  });
  app.get("/api/tn/watchdog/county", (req, res) => {
    const county = NAMES.find((c) => c.toLowerCase() === qstr(req.query.county).toLowerCase());
    if (!county) return fail(res, 404, "No such county.");
    const a = get("watchdogAudit", null), who = people(county), by = (k) => who.filter((p) => p.kind === k);
    const positions = new Map();
    for (const p of by("official")) { const k = p.as.replace(/^official: | \(\d{4} statement of interests\)$/g, ""); positions.set(k, (positions.get(k) || 0) + 1); }
    return res.json({ county, auditLink: a?.counties.find((c) => c.county === county)?.link || AUDITS, auditYear: a?.year || "",
      audits: db.prepare("SELECT year, url, findings, offices, opinion, error FROM tn_audit WHERE county = ? ORDER BY year DESC").all(county).map((r) => ({ ...r, offices: r.offices ? JSON.parse(r.offices) : [] })),
      investigations: db.prepare("SELECT url, title, date, kind, exhibit, county_how how, read_at IS NOT NULL AND error IS NULL read, error FROM tn_investigation WHERE county = ? ORDER BY date DESC").all(county).map((r) => ({ ...r, read: !!r.read })),
      officials: { n: by("official").length, positions: [...positions].sort((x, y) => y[1] - x[1]).map(([position, n]) => ({ position, n })) },
      accounts: by("filer").slice(0, 200).map((p) => ({ name: p.name, office: p.as.split(": ")[1] || "", filerId: p.filerId })), accountCount: by("filer").length,
      donors: by("donor").slice(0, 15).map((p) => ({ name: p.name, total: p.total })), donorCount: by("donor").length,
      possible: possible(county).slice(0, 120) });
  });
  app.post("/api/tn/watchdog/sync", (req, res) => { if (state.running) return res.json(status()); runAll({ force: req.body?.lists === true, budget: 6 }).catch((e) => state.errors.push(e.message)); return res.json({ ...status(), running: true }); });
  app.post("/api/tn/watchdog/auto", (req, res) => { settingSet("watchdogAuto", req.body?.on === false ? "off" : "on"); res.json(status()); });

  const tick = () => { if (settingGet("watchdogAuto") === "off" || state.running) return; runAll().then((d) => { if (d && (d.reports?.read || d.summaries?.read || d.lists?.investigations)) console.log(`[watchdog] ${d.lists?.investigations || 0} new reports listed, ${d.reports?.read || 0} read (${d.reports?.left || 0} left), ${d.summaries?.read || 0} audit summaries`); }).catch((e) => console.warn("[watchdog]", e.message)); };
  if (background) { setTimeout(tick, Number(process.env.WATCHDOG_CHECK_MS || 660_000)).unref(); setInterval(tick, 30 * 60_000).unref(); }
  return { runAll, syncLists, readSome, summaries, status, possible, people, tick,
    // for questions and the brief: what the Comptroller has on a county, and reports first listed since a time
    county: (c) => ({ audits: db.prepare("SELECT year, url, findings FROM tn_audit WHERE county = ? AND error IS NULL ORDER BY year DESC").all(c), investigations: db.prepare("SELECT url, title, date FROM tn_investigation WHERE county = ? ORDER BY date DESC LIMIT 25").all(c) }),
    since: (t) => db.prepare("SELECT url, title, date, county FROM tn_investigation WHERE date >= ? ORDER BY date DESC LIMIT 40").all(new Date(Number(t) || 0).toISOString().slice(0, 10)) };
}
