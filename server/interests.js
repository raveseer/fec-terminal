// Local officials' Statements of Disclosure of Interests, for all 95 counties.
//
// Mayors, commissioners, judges, clerks and candidates for those offices file a statement with the Tennessee
// Ethics Commission each year naming where their income comes from, what they are invested in, who they owe
// and whom they lobby for. The statements name sources, never amounts.
//
// The Commission's site (conflict.app.tn.gov) has no file to download, so the app asks it the way a person
// would: one county and one report year at a time for the list, then one statement at a time, with a pause
// between requests and a small allowance per run. Lists are checked again each week. A filer's home address
// is on the statement; it is not kept here.
import { orgKey, tidy } from "./paid.js";
import { countiesOf, IN_COUNTIES } from "./place.js";

export const CONFLICT = "https://conflict.app.tn.gov/conflict";
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15";
const strip = (s) => String(s || "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#0?39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ").trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// one page of search results: { rows: [{ fid, pid, form, name, last, position, county }], total, pageParam }
export function parseInterestList(html) {
  const rows = [];
  for (const m of String(html || "").matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const link = m[1].match(/href="view_form_(8004|8005)\.htm\?([^"]+)"/i);
    if (!link) continue;
    const cells = [...m[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((c) => strip(c[1])), p = new URLSearchParams(link[2].replace(/&amp;/g, "&"));
    const fid = (p.get("f") || "").replace(/\D/g, ""), pid = (p.get("id") || "").replace(/\D/g, "");
    if (fid && pid) rows.push({ fid, pid, form: link[1], name: cells[0] || "", last: (p.get("name") || "").slice(0, 40), position: cells[1] || "", county: cells[2] || "" });
  }
  const found = String(html || "").match(/([\d,]+)\s+users? found/i), one = /\bone user found/i.test(String(html || ""));
  return { rows, total: found ? Number(found[1].replace(/,/g, "")) : one ? 1 : rows.length, pageParam: String(html || "").match(/(d-\d+-p)=\d+/)?.[1] || "" };
}
// one statement: { year, filed, name, status, office, place, sections: [{ title, items: [{ name, detail }] }] }
export function parseInterestStatement(html) {
  const text = String(html || ""), parts = text.slice(Math.max(0, text.indexOf('id="content"'))).split(/<h2[^>]*>/i).slice(1), out = { year: "", filed: "", name: "", status: "", office: "", place: "", sections: [] };
  for (const part of parts) {
    const [head, ...after] = part.split(/<\/h2>/i), title = strip(head), rest = after.join(" ");
    const lines = rest.replace(/<(?:\/p|\/li|\/div|br\s*\/?|\/legend|\/tr)>/gi, "\n").split("\n").map(strip).filter(Boolean);
    if (/^Report Year/i.test(title)) { out.year = (lines[0] || "").match(/\d{4}/)?.[0] || ""; continue; }
    if (/^Date of Filing/i.test(title)) { out.filed = (lines[0] || "").match(/\d{4}-\d\d-\d\d/)?.[0] || lines[0] || ""; continue; }
    if (/^Filer Contact/i.test(title)) { out.name = strip(rest.match(/<strong[^>]*>([\s\S]*?)<\/strong>/i)?.[1] || "") || (lines[0] || "").replace(/\s*View all statements\s*$/i, ""); continue; } // the home address below the name is left behind
    if (/^Office Held/i.test(title)) { [out.status = "", out.office = "", out.place = ""] = lines; continue; }
    if (/^Certification/i.test(title)) break;
    if (!title) continue;
    // each entry is its own paragraph: "NAME: Income received by Filer"
    const items = rest.split(/<\/?p[^>]*>/i).map(strip).filter((t) => t && !/^(none|part [ab])$/i.test(t) && !/^(View all statements|Back to Search Results|Help and FAQs|Search Statements)/i.test(t))
      .map((t) => { const at = t.search(/:\s|:$/); return at > 0 ? { name: t.slice(0, at).trim(), detail: t.slice(at + 1).trim() } : { name: t, detail: "" }; }).slice(0, 120);
    out.sections.push({ title, items });
  }
  if (!out.year && !out.sections.length) throw new Error("The statement page could not be read.");
  return out;
}
// the report years worth keeping current: last year, this year and the next (statements for a year start arriving the December before)
export const interestYears = (now = Date.now()) => { const y = new Date(now).getFullYear(); return [String(y + 1), String(y), String(y - 1)]; };

export function registerInterests(app, { db, settingGet, settingSet, counties = {}, fetcher = fetch, gapMs = Number(process.env.INTEREST_GAP_MS || 1500), background = true, now = Date.now }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS tn_interest (fid TEXT PRIMARY KEY, pid TEXT, form TEXT, name TEXT NOT NULL, last TEXT, position TEXT, county TEXT, year TEXT, filed TEXT, status TEXT, office TEXT, place TEXT, sections TEXT, items INTEGER, listed_at INTEGER NOT NULL, read_at INTEGER, error TEXT);
    CREATE INDEX IF NOT EXISTS idx_interest_county ON tn_interest(county, year);
    CREATE INDEX IF NOT EXISTS idx_interest_pid ON tn_interest(pid);
    CREATE TABLE IF NOT EXISTS tn_interest_item (fid TEXT NOT NULL, section TEXT NOT NULL, name TEXT NOT NULL, okey TEXT, detail TEXT);
    CREATE INDEX IF NOT EXISTS idx_interest_item_fid ON tn_interest_item(fid);
    CREATE INDEX IF NOT EXISTS idx_interest_item_okey ON tn_interest_item(okey);
    CREATE TABLE IF NOT EXISTS tn_interest_list (county TEXT NOT NULL, year TEXT NOT NULL, listed_at INTEGER, count INTEGER, error TEXT, PRIMARY KEY (county, year));`);
  const fail = (res, code, message) => res.status(code).json({ error: { message } }), qstr = (v) => (typeof v === "string" ? v.trim() : "");
  const COUNTIES = [...new Set(Object.values(counties))].sort(); // the 95, by name, as the Commission's form lists them
  const tx = (fn) => { db.exec("BEGIN"); try { const r = fn(); db.exec("COMMIT"); return r; } catch (e) { try { db.exec("ROLLBACK"); } catch { /* closed */ } throw e; } };
  const state = { running: false, what: "", startedAt: null, finishedAt: null, lists: 0, statements: 0, errors: [], stop: false };
  const years = () => { try { const v = JSON.parse(settingGet("interestYears") || "null"); if (Array.isArray(v) && v.length) return v.map(String).filter((y) => /^\d{4}$/.test(y)); } catch { /* default */ } return interestYears(now()); };

  // ---- asking the Commission's site ----
  const cookieOf = (r, was = "") => { const next = new Map(was.split("; ").filter(Boolean).map((c) => [c.split("=")[0], c])); for (const c of r.headers.getSetCookie?.() || []) { const kv = c.split(";")[0]; next.set(kv.split("=")[0], kv); } return [...next.values()].join("; "); };
  const http = (url, { cookie = "", form = null } = {}) => fetcher(url, { method: form ? "POST" : "GET", redirect: "manual", signal: AbortSignal.timeout(45_000),
    headers: { "user-agent": UA, ...(cookie ? { cookie } : {}), ...(form ? { "content-type": "application/x-www-form-urlencoded", referer: `${CONFLICT}/search.htm` } : {}) }, ...(form ? { body: new URLSearchParams(form) } : {}) });
  const gap = () => (gapMs > 0 ? sleep(gapMs) : null);
  async function page(url, cookie) { const r = await http(url, { cookie }); if (!r.ok) throw new Error(`Ethics Commission site → HTTP ${r.status}`); return r.text(); }
  // every statement listed for one county and report year
  async function listCounty(county, year) {
    const open = await http(`${CONFLICT}/search.htm`);
    if (!open.ok) throw new Error(`Ethics Commission site → HTTP ${open.status}`); // down or refusing: ask nothing more of it
    let cookie = cookieOf(open);
    await open.text(); await gap();
    const post = await http(`${CONFLICT}/search.htm`, { cookie, form: { localFirstName: "", localLastName: "", localPosition: "", county, localYear: year, _localCanOnly: "on", localSearch: "Search" } });
    cookie = cookieOf(post, cookie);
    let html;
    if (post.status >= 300 && post.status < 400) { await post.text().catch(() => ""); await gap(); html = await page(new URL(post.headers.get("location") || "results.htm", `${CONFLICT}/`).href, cookie); }
    else if (post.ok) html = await post.text();
    else throw new Error(`Ethics Commission search → HTTP ${post.status}`);
    const first = parseInterestList(html), rows = [...first.rows];
    for (let p = 2; rows.length < first.total && first.pageParam && p <= 120; p++) {
      await gap();
      const more = parseInterestList(await page(`${CONFLICT}/results.htm?${first.pageParam}=${p}`, cookie));
      if (!more.rows.length) break;
      rows.push(...more.rows);
    }
    return { rows, total: first.total };
  }
  const putRow = db.prepare(`INSERT INTO tn_interest (fid, pid, form, name, last, position, county, year, listed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(fid) DO UPDATE SET pid = excluded.pid, form = excluded.form, name = excluded.name, last = excluded.last, position = excluded.position, county = excluded.county, year = excluded.year`);
  async function syncList(county, year) {
    try {
      const { rows, total } = await listCounty(county, year), had = db.prepare("SELECT COUNT(*) n FROM tn_interest WHERE county = ? AND year = ?").get(county, year).n;
      tx(() => { for (const r of rows) putRow.run(r.fid, r.pid, r.form, r.name, r.last, r.position, r.county || county, year, now()); db.prepare("INSERT OR REPLACE INTO tn_interest_list VALUES (?, ?, ?, ?, NULL)").run(county, year, now(), rows.length); });
      state.lists++;
      return { county, year, listed: rows.length, total, added: db.prepare("SELECT COUNT(*) n FROM tn_interest WHERE county = ? AND year = ?").get(county, year).n - had };
    } catch (e) {
      db.prepare("INSERT INTO tn_interest_list (county, year, listed_at, count, error) VALUES (?, ?, NULL, NULL, ?) ON CONFLICT(county, year) DO UPDATE SET error = excluded.error").run(county, year, e.message);
      throw e;
    }
  }
  // read one statement and keep what it names
  async function readStatement(row) {
    const url = `${CONFLICT}/view_form_${row.form === "8004" ? "8004" : "8005"}.htm?${new URLSearchParams({ name: row.last || "", id: row.pid, f: row.fid, v: "1" })}`;
    try {
      const s = parseInterestStatement(await page(url, "")), items = s.sections.flatMap((x) => x.items.map((i) => ({ section: x.title, ...i })));
      tx(() => {
        db.prepare("UPDATE tn_interest SET filed = ?, status = ?, office = ?, place = ?, sections = ?, items = ?, read_at = ?, error = NULL, name = CASE WHEN ? != '' THEN ? ELSE name END WHERE fid = ?").run(s.filed, s.status, s.office, s.place, JSON.stringify(s.sections), items.length, now(), s.name, s.name, row.fid);
        db.prepare("DELETE FROM tn_interest_item WHERE fid = ?").run(row.fid);
        const put = db.prepare("INSERT INTO tn_interest_item VALUES (?, ?, ?, ?, ?)");
        // several names typed into one box ("A BANK; B COMPANY") are filed one by one, so each can be found
        for (const i of items) for (const name of i.name.split(/\s*;\s*/).map((x) => x.trim()).filter(Boolean)) put.run(row.fid, i.section, tidy(name).slice(0, 200), orgKey(name) || null, i.detail.slice(0, 200));
      });
      state.statements++;
      return true;
    } catch (e) { db.prepare("UPDATE tn_interest SET error = ? WHERE fid = ?").run(e.message.slice(0, 200), row.fid); throw e; }
  }

  // ---- what is due ----
  const WEEK = 7 * 86_400_000;
  function dueLists(limit = 1000) {
    const seen = new Map(db.prepare("SELECT county, year, listed_at at FROM tn_interest_list").all().map((r) => [`${r.county}|${r.year}`, r.at || 0])), ys = years(), fresh = new Set(interestYears(now()));
    const out = [];
    // a year still being filed is listed again each week; an older year once
    for (const year of ys) for (const county of COUNTIES) { const at = seen.get(`${county}|${year}`); if (at == null || at === 0 || (fresh.has(year) && now() - at > WEEK)) out.push({ county, year, at: at || 0 }); }
    // never asked before the ones asked longest ago; among those, this year's statements first, then next year's, then last year's
    const y = String(new Date(now()).getFullYear()), rank = (year) => (year === y ? 0 : Number(year) > Number(y) ? 1 : 2 + Number(y) - Number(year));
    return out.sort((a, b) => a.at - b.at || rank(a.year) - rank(b.year) || a.county.localeCompare(b.county)).slice(0, limit);
  }
  const unread = (limit) => db.prepare("SELECT fid, pid, form, last FROM tn_interest WHERE read_at IS NULL AND (error IS NULL OR listed_at > ?) ORDER BY year DESC, listed_at LIMIT ?").all(now() - 30 * 86_400_000, limit);
  // one run: some lists, then some statements, with a pause between requests; three failures in a row end it (the site is down or refusing)
  async function run({ lists = 12, statements = 300, only = null } = {}) {
    if (state.running) return { running: true };
    Object.assign(state, { running: true, startedAt: now(), finishedAt: null, lists: 0, statements: 0, errors: [], stop: false, what: "" });
    let fails = 0;
    const tried = async (label, fn) => { state.what = label; try { await fn(); fails = 0; } catch (e) { fails++; state.errors.push(`${label}: ${e.message}`.slice(0, 200)); } await gap(); return fails < 3 && !state.stop; };
    try {
      for (const l of only || dueLists(lists)) if (!(await tried(`${l.county} County, ${l.year}`, () => syncList(l.county, l.year)))) break;
      if (fails < 3 && !state.stop) for (const r of unread(statements)) if (!(await tried(`statement ${r.fid}`, () => readStatement(r)))) break;
    } finally { Object.assign(state, { running: false, finishedAt: now(), what: "" }); settingSet("interestRunAt", String(now())); }
    return { lists: state.lists, statements: state.statements, errors: state.errors.slice(0, 5) };
  }
  function status() {
    const ys = years(), listed = db.prepare(`SELECT COUNT(*) n FROM tn_interest_list WHERE listed_at IS NOT NULL AND year IN (${ys.map(() => "?").join(",")})`).get(...ys).n;
    const t = db.prepare("SELECT COUNT(*) statements, SUM(read_at IS NOT NULL) read, SUM(read_at IS NULL AND error IS NOT NULL) failed, COUNT(DISTINCT county) counties, COUNT(DISTINCT pid) officials FROM tn_interest").get();
    return { running: state.running, what: state.what, years: ys, counties: COUNTIES.length, lists: { wanted: COUNTIES.length * ys.length, done: listed, due: dueLists().length }, statements: t.statements, read: t.read || 0, failed: t.failed || 0, waiting: t.statements - (t.read || 0) - (t.failed || 0),
      countiesWithAny: t.counties, officials: t.officials, lastRunAt: Number(settingGet("interestRunAt") || 0) || null, errors: state.errors.slice(0, 5), on: settingGet("interestAuto") !== "off" };
  }

  // ---- pages ----
  const shape = (r) => ({ fid: r.fid, pid: r.pid, form: r.form, name: r.name, position: r.position, county: r.county, year: r.year, filed: r.filed || "", status: r.status || "", office: r.office || "", read: !!r.read_at, items: r.items ?? null, error: r.error || null,
    url: `${CONFLICT}/view_form_${r.form === "8004" ? "8004" : "8005"}.htm?${new URLSearchParams({ name: r.last || "", id: r.pid, f: r.fid, v: "1" })}` });
  // the statements on file: by county, report year, office and name, or by what they name ("who lists this bank?")
  app.get("/api/tn/interests/local", (req, res) => {
    const county = qstr(req.query.county), year = /^\d{4}$/.test(qstr(req.query.year)) ? qstr(req.query.year) : "", position = qstr(req.query.position), names = qstr(req.query.q).toUpperCase().split(/\s+/).filter(Boolean).slice(0, 4), lists = qstr(req.query.names).toUpperCase().replace(/['’.]/g, "").split(/\s+/).filter((w) => w.length > 1).slice(0, 4);
    const PLAIN = "REPLACE(REPLACE(REPLACE(UPPER(name), '''', ''), '’', ''), '.', '')"; // "PEOPLE'S BANK" is found by "peoples bank"
    const where = ["1 = 1"], args = [];
    const several = county ? [] : countiesOf(req.query.counties); // the counties picked on the map, when it is more than one
    if (county) { where.push("t.county = ?"); args.push(county); }
    else if (several.length) { where.push(IN_COUNTIES("t.county")); args.push(JSON.stringify(several)); }
    if (year) { where.push("t.year = ?"); args.push(year); }
    // the app's period: the two report years of the cycle
    const cycle = /^(19|20)\d\d$/.test(qstr(req.query.cycle)) && Number(req.query.cycle) % 2 === 0 ? qstr(req.query.cycle) : "";
    if (cycle && !year) { where.push("t.year IN (?, ?)"); args.push(String(Number(cycle) - 1), cycle); }
    if (position) { where.push("t.position = ?"); args.push(position); }
    for (const w of names) { where.push("UPPER(t.name) LIKE ?"); args.push(`%${w}%`); }
    if (lists.length) { where.push(`t.fid IN (SELECT fid FROM tn_interest_item WHERE ${lists.map(() => `${PLAIN} LIKE ?`).join(" AND ")})`); args.push(...lists.map((w) => `%${w}%`)); }
    if (req.query.has === "1") where.push("t.items > 0");
    const w = where.join(" AND "), at = Math.max(0, Number(req.query.offset) || 0);
    const rows = db.prepare(`SELECT t.* FROM tn_interest t WHERE ${w} ORDER BY t.county, t.name, t.year DESC LIMIT 200 OFFSET ?`).all(...args, at).map(shape);
    const hit = lists.length && rows.length ? new Map(db.prepare(`SELECT fid, GROUP_CONCAT(section || ': ' || name, ' · ') what FROM tn_interest_item WHERE fid IN (SELECT value FROM json_each(?)) AND ${lists.map(() => `${PLAIN} LIKE ?`).join(" AND ")} GROUP BY fid`).all(JSON.stringify(rows.map((r) => r.fid)), ...lists.map((x) => `%${x}%`)).map((r) => [r.fid, r.what])) : null;
    res.json({ cycle, rows: rows.map((r) => ({ ...r, named: hit?.get(r.fid) || null })), total: db.prepare(`SELECT COUNT(*) n FROM tn_interest t WHERE ${w}`).get(...args).n, offset: at,
      counties: db.prepare("SELECT county, COUNT(*) n, SUM(read_at IS NOT NULL) read FROM tn_interest GROUP BY county ORDER BY county").all(), allCounties: COUNTIES,
      years: db.prepare("SELECT year, COUNT(*) n FROM tn_interest GROUP BY year ORDER BY year DESC").all(), positions: db.prepare(`SELECT position, COUNT(*) n FROM tn_interest ${county ? "WHERE county = ?" : several.length ? `WHERE ${IN_COUNTIES("county")}` : ""} GROUP BY position ORDER BY n DESC LIMIT 60`).all(...(county ? [county] : several.length ? [JSON.stringify(several)] : [])), status: status() });
  });
  // one statement, read now if it has not been yet
  app.get("/api/tn/interests/local/statement", async (req, res) => {
    const row = db.prepare("SELECT * FROM tn_interest WHERE fid = ?").get(qstr(req.query.fid).replace(/\D/g, ""));
    if (!row) return fail(res, 404, "That statement is not on file.");
    let r = row;
    if (!row.read_at) { try { await readStatement(row); r = db.prepare("SELECT * FROM tn_interest WHERE fid = ?").get(row.fid); } catch (e) { return fail(res, 502, `The Ethics Commission site did not answer: ${e.message}`); } }
    res.json({ ...shape(r), sections: JSON.parse(r.sections || "[]"), others: db.prepare("SELECT fid, year, position, county, read_at FROM tn_interest WHERE pid = ? AND fid != ? ORDER BY year DESC").all(r.pid, r.fid).map((o) => ({ fid: o.fid, year: o.year, position: o.position, county: o.county, read: !!o.read_at })) });
  });
  app.get("/api/tn/interests/local/status", (_req, res) => res.json(status()));
  // check now: one county (every wanted year), or whatever is due
  app.post("/api/tn/interests/local/sync", (req, res) => {
    if (state.running) return res.json({ running: true, ...status() });
    const county = qstr(req.body?.county), only = county && COUNTIES.includes(county) ? years().map((year) => ({ county, year })) : null;
    if (county && !only) return fail(res, 400, "That is not a Tennessee county.");
    run({ only, lists: 20, statements: Math.min(600, Math.max(0, Number(req.body?.statements) || 300)) }).catch((e) => console.warn("[interests]", e.message));
    res.json({ started: true });
  });
  app.post("/api/tn/interests/local/auto", (req, res) => { settingSet("interestAuto", req.body?.on === false ? "off" : "on"); res.json(status()); });
  app.post("/api/tn/interests/local/stop", (_req, res) => { state.stop = true; res.json({ ok: true }); });

  // Every twenty minutes a few minutes of asking: lists that are due first, then statements not read yet.
  const tick = () => { if (settingGet("interestAuto") === "off" || state.running) return; if (!dueLists(1).length && !unread(1).length) return; run({ lists: 24, statements: 300 }).then((r) => { if (r.lists || r.statements) console.log(`[interests] ${r.lists} county lists, ${r.statements} statements read${r.errors?.length ? `, ${r.errors.length} not answered` : ""}`); }).catch((e) => console.warn("[interests]", e.message)); };
  if (background) { setTimeout(tick, Number(process.env.INTEREST_CHECK_MS || 300_000)).unref(); setInterval(tick, 20 * 60_000).unref(); }
  return { run, status, syncList, readStatement, dueLists, listCounty };
}
