// One county, everything on file.
//   GET /api/tn/county/map           every county in one answer: the figures the county map colours by
//   GET /api/tn/county/file?county=  one county: short sections, each naming the page that holds the rest
// Every figure is read from this app's own database, so the map and a click on it ask nothing of the web.
// The money here is either what the county's own candidates reported, or the state's grants to projects in
// the county. A statewide or whole-race total is never given as a county figure.

// Where a county's campaign reports stand, from least to most on file. `r` is the county's line on the
// Records requests page (server/records.js), so both pages say the same thing about a county.
//   3  read online and current     2  on file, but nothing recent (or only what the reader uploaded)
//   1  nothing on file, a records request under way     0  nothing on file
export function reportsStanding(r) {
  const p = r?.portal || null, online = p?.reports || 0, uploaded = r?.uploaded || 0;
  if (p?.current) return { level: 3, how: p.site ? "site" : "portal" };
  if (online > 0) return { level: 2, how: "old" };
  if (uploaded > 0) return { level: 2, how: "uploaded" };
  if (r?.status) return { level: 1, how: r.status };
  if (r?.decision === "generate") return { level: 1, how: "tosend" };
  return { level: 0, how: r?.decision === "ignore" ? "ignored" : p ? "empty" : "none" };
}

export function registerCountyFile(app, { db, counties = {}, rollup = null, records = null, stateLate = "statelate", uploads = "uploads",
  isCycle = () => false, periodOf = () => ({ cycle: "", label: "All years on file" }) }) {
  const NAMES = Object.values(counties).sort(), FIPS = new Map(Object.entries(counties).map(([f, n]) => [n, f]));
  const has = (t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
  const all = (sql, ...a) => db.prepare(sql).all(...a), one = (sql, ...a) => db.prepare(sql).get(...a);
  const by = (rows) => new Map(rows.map((r) => [r.county, r]));
  const countyOf = (s) => { const w = String(s || "").trim().replace(/ county$/i, "").toLowerCase(); return NAMES.find((c) => c.toLowerCase() === w) || ""; };
  const requests = () => { try { return new Map((records?.list() || []).map((r) => [r.county, r])); } catch { return new Map(); } };
  // the two report years of the app's period, or none for every year on file
  const yearsOf = (cycle) => (isCycle(cycle) ? [String(Number(cycle) - 1), String(cycle)] : null);
  const latestAudits = () => (has("tn_audit") ? by(all("SELECT a.county, a.year, a.findings FROM tn_audit a WHERE a.error IS NULL AND a.year = (SELECT MAX(b.year) FROM tn_audit b WHERE b.county = a.county AND b.error IS NULL)")) : new Map());

  // ---- the whole state, for the map ----
  function map() {
    const req = requests(), audits = latestAudits();
    const accounts = has("local_filer") ? by(all("SELECT county, COUNT(*) n FROM local_filer GROUP BY county")) : new Map();
    const inv = has("tn_investigation") ? by(all("SELECT county, COUNT(*) n, MAX(date) newest FROM tn_investigation WHERE COALESCE(county, '') != '' GROUP BY county")) : new Map();
    const grants = has("tn_incentive") ? by(all("SELECT county, COUNT(*) n, COALESCE(SUM(total), 0) total FROM tn_incentive WHERE county != '' GROUP BY county")) : new Map();
    const interests = has("tn_interest") ? by(all("SELECT county, COUNT(*) n, COUNT(DISTINCT name) officials FROM tn_interest GROUP BY county")) : new Map();
    const span = has("tn_incentive") ? one("SELECT MIN(substr(landed, 1, 4)) a, MAX(substr(landed, 1, 4)) b FROM tn_incentive WHERE landed GLOB '[12][0-9][0-9][0-9]*'") : null;
    return {
      counties: NAMES.map((c) => {
        const r = req.get(c) || null, a = audits.get(c) || null, g = grants.get(c) || null;
        return { county: c, fips: FIPS.get(c),
          reports: { ...reportsStanding(r), n: (r?.portal?.reports || 0) + (r?.uploaded || 0), newest: r?.portal?.newest || "", status: r?.status || "", decision: r?.decision || "" },
          accounts: accounts.get(c)?.n || 0,
          audit: a ? { year: a.year, findings: a.findings || 0 } : null,
          investigations: inv.get(c)?.n || 0, newestInvestigation: inv.get(c)?.newest || "",
          grants: { n: g?.n || 0, total: Math.round(g?.total || 0) },
          statements: interests.get(c)?.n || 0, officials: interests.get(c)?.officials || 0 };
      }),
      grantsFrom: span?.a || "", grantsTo: span?.b || "",
    };
  }

  // ---- one county ----
  function file(county, cycle = "") {
    const years = yearsOf(cycle), yearSql = (col) => (years ? ` AND ${col} IN (?, ?)` : ""), yearArgs = years || [];
    const r = requests().get(county) || null, standing = reportsStanding(r);

    // county and city campaigns: the accounts, their reports, and who listed the most gifts by name
    const subs = has("local_source") ? all("SELECT sub FROM local_source WHERE county = ? AND sub != ?", county, stateLate).map((s) => s.sub) : [];
    const filers = has("local_filer") ? all("SELECT filer_id id, display name, office FROM local_filer WHERE county = ?", county) : [];
    const mine = `(d.sub IN (SELECT value FROM json_each(?)) OR (d.sub = ? AND d.filer_id IN (SELECT filer_id FROM local_filer WHERE county = ?)))`, mineArgs = [JSON.stringify(subs), uploads, county];
    const docs = has("local_doc") ? one(`SELECT COALESCE(SUM(d.kind IN ('cfd','interim')), 0) reports, COALESCE(SUM(d.kind IN ('cfd','interim') AND d.efiled = 0), 0) paper,
        COALESCE(SUM(d.kind IN ('cfd','interim') AND d.efiled = 0 AND d.extract_status = 'done'), 0) paperRead FROM local_doc d WHERE ${mine}`, ...mineArgs) : { reports: 0, paper: 0, paperRead: 0 };
    const held = has("local_item") && filers.length ? one("SELECT COUNT(*) n FROM local_item i WHERE i.review = 'pending' AND i.filer_id IN (SELECT filer_id FROM local_filer WHERE county = ?)", county).n : 0;
    let top = null, building = false;
    if (filers.length) {
      const rolls = rollup?.many("local", filers.map((f) => f.id), cycle) || null;
      if (rolls) top = filers.map((f) => ({ ...f, listed: Math.round(rolls.get(f.id)?.itemizedIn || 0), reports: rolls.get(f.id)?.reports || 0 })).filter((f) => f.listed > 0).sort((a, b) => b.listed - a.listed || a.name.localeCompare(b.name)).slice(0, 5);
      else building = true; // the stored figures are being added up again, as after a restart
    }
    const late = has("local_doc") && subs.length ? one(`SELECT COUNT(*) n, MAX(d.submitted) newest FROM local_doc d WHERE d.kind = 'interim' AND d.sub IN (SELECT value FROM json_each(?))${yearSql("substr(d.submitted, 1, 4)")}`, JSON.stringify(subs), ...yearArgs) : { n: 0, newest: null };

    // officials' statements of interests
    const st = has("tn_interest") ? one(`SELECT COUNT(*) n, COUNT(DISTINCT name) officials, COALESCE(SUM(read_at IS NOT NULL), 0) read FROM tn_interest WHERE county = ?${yearSql("year")}`, county, ...yearArgs) : { n: 0, officials: 0, read: 0 };
    const positions = has("tn_interest") ? all(`SELECT position, COUNT(DISTINCT name) n FROM tn_interest WHERE county = ? AND COALESCE(position, '') != ''${yearSql("year")} GROUP BY position ORDER BY n DESC, position LIMIT 4`, county, ...yearArgs) : [];
    const everyYear = has("tn_interest") ? one("SELECT COUNT(*) n FROM tn_interest WHERE county = ?", county).n : 0;

    // the Comptroller: the newest audit summary that could be read, and the investigation reports that name the county
    const auditRows = has("tn_audit") ? all("SELECT year, url, findings, opinion, error FROM tn_audit WHERE county = ? ORDER BY year DESC", county) : [];
    const audit = auditRows.find((a) => !a.error) || null, missing = auditRows.find((a) => a.error && (!audit || a.year > audit.year)) || null;
    const invN = has("tn_investigation") ? one("SELECT COUNT(*) n FROM tn_investigation WHERE county = ?", county).n : 0;
    const invList = invN ? all("SELECT url, title, date, kind FROM tn_investigation WHERE county = ? ORDER BY date DESC LIMIT 3", county) : [];

    // the state's economic-development grants to projects in the county
    const g = has("tn_incentive") ? one("SELECT COUNT(*) n, COALESCE(SUM(total), 0) total, COALESCE(SUM(capital), 0) capital, COALESCE(SUM(jobs_new), 0) jobs, MIN(substr(landed, 1, 4)) a, MAX(substr(landed, 1, 4)) b FROM tn_incentive WHERE county = ?", county) : { n: 0 };
    const gTop = g.n ? all("SELECT company, total, substr(landed, 1, 4) year, type FROM tn_incentive WHERE county = ? ORDER BY total DESC, company LIMIT 3", county) : [];

    return {
      county, fips: FIPS.get(county), period: periodOf(cycle),
      campaigns: { ...standing, online: r?.portal ? { url: r.portal.url, reports: r.portal.reports, newest: r.portal.newest, current: !!r.portal.current, site: !!r.portal.site } : null,
        source: subs[0] || "", accounts: filers.length, reports: docs.reports, paper: docs.paper, paperRead: docs.paperRead, uploaded: r?.uploaded || 0, held, top, building,
        late: { n: late.n || 0, newest: late.newest || "" },
        request: r ? { need: r.need, decision: r.decision || "", status: r.status || "", sentAt: r.sentAt || "", answeredAt: r.answeredAt || "", receivedAt: r.receivedAt || "" } : null },
      interests: { statements: st.n || 0, officials: st.officials || 0, read: st.read || 0, everyYear, positions: positions.map((x) => ({ ...x })) },
      audit: audit ? { year: audit.year, findings: audit.findings || 0, opinion: audit.opinion || "", url: audit.url || "" } : null,
      auditMissing: missing ? { year: missing.year, why: missing.error } : null,
      investigations: { n: invN, newest: invList.map((x) => ({ ...x })) },
      grants: { n: g.n || 0, total: Math.round(g.total || 0), capital: Math.round(g.capital || 0), jobs: g.jobs || 0, from: g.a || "", to: g.b || "", top: gTop.map((x) => ({ ...x, total: Math.round(x.total || 0) })) },
    };
  }

  app.get("/api/tn/county/map", (_req, res) => res.json(map()));
  app.get("/api/tn/county/file", (req, res) => {
    const county = countyOf(req.query.county), cycle = isCycle(String(req.query.cycle || "")) ? String(req.query.cycle) : "";
    if (!county) return res.status(404).json({ error: { message: "That is not a Tennessee county." } });
    return res.json(file(county, cycle));
  });
  return { map, file, countyOf };
}
