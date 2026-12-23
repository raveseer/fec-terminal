// One stored figure per account and two-year cycle. Every page that shows what an account raised or
// spent reads this table, so the same account and period give the same figure wherever they appear.
//
// buildRollup() runs in the name index's own process (server/names-build.js). Two measures, kept apart
// and never added together:
//   reported   what the account's own reports state (receipts, disbursements, closing balance)
//   itemized   the gifts and payments listed by name that are on file here
// A cycle is the two years ending in an even year, named by that year, as the FEC names them.
// Accounts: "fec" a committee (itemized) or a candidate (reported), "tn" a state account, "local" a
// county or city account.
import { cycleOf } from "./flows.js";
import { allCopies } from "./twice.js";

const DAY = /^(19|20)\d\d-\d\d-\d\d$/, DAY_GLOB = "[12][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]", DAYISH = /^[12]\d{3}-\d\d-\d\d$/; // DAYISH is DAY_GLOB as a pattern
const round = (v) => Math.round((Number(v) || 0) * 100) / 100;
export const isCycle = (c) => /^(19|20)\d\d$/.test(String(c ?? "")) && Number(c) % 2 === 0;
// the two calendar years a cycle covers; no cycle = every year on file
export function periodOf(cycle) {
  if (!isCycle(cycle)) return { cycle: "", label: "All years on file", from: "", to: "" };
  const y = Number(cycle);
  return { cycle: String(y), label: `${y - 1}–${y}`, from: `${y - 1}-01-01`, to: `${y}-12-31` };
}

// ---- state reports: which ones count, and for which year ----
const submittedKey = (s) => { const m = String(s || "").match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/); return m ? `${m[3]}${m[1].padStart(2, "0")}${m[2].padStart(2, "0")}` : String(s || ""); };
const isAmended = (r) => String(r.amended || "").trim() === "Y";
// An amended report replaces the one it amends: one report per election and report name, the amended one
// first, then the one sent in last. (A PAC's reports have no election; their names carry the year.)
export function latestVersions(reports) {
  const groups = new Map(), loose = [];
  for (const r of reports) {
    const name = String(r.report_name || "").trim();
    if (!name) { loose.push(r); continue; }
    const k = `${String(r.election || "").trim()}|${name}`, cur = groups.get(k);
    if (!cur || (isAmended(r) !== isAmended(cur) ? isAmended(r) : submittedKey(r.submitted) > submittedKey(cur.submitted))) groups.set(k, r);
  }
  return [...loose, ...groups.values()];
}
// the year a state report covers: the year in its name, else its election, else the year it was sent in
export function reportYear(r) {
  const y = String(r.report_name || "").match(/\b(?:19|20)\d\d\b/)?.[0] || String(r.election || "").match(/^(?:19|20)\d\d$/)?.[0] || submittedKey(r.submitted).slice(0, 4);
  return /^(19|20)\d\d$/.test(y) ? y : "";
}
// where a report falls within its year, so the closing balance is taken from the last one
const ORDER = [[/1st quarter/i, 1], [/mid year/i, 2], [/2nd quarter/i, 3], [/pre-?primary/i, 4], [/3rd quarter/i, 5], [/pre-?general/i, 6], [/4th quarter/i, 7], [/year end/i, 8]];
const reportOrder = (r) => `${reportYear(r)}${ORDER.find(([re]) => re.test(r.report_name || ""))?.[1] ?? 4}${submittedKey(r.submitted)}`;
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
// The cycle of a county or city row, as SQL, for pages that list the rows themselves: the row's own date,
// else the dates of the report it is in. buildRollup() applies the same rule row by row; a test holds the two together.
export function localCycleSql(i = "i", d = "d") {
  const top = new Date().getFullYear() + 1, isDay = (x) => `${x} GLOB '${DAY_GLOB}'`;
  const own = `(${isDay(`${i}.date`)} AND CAST(substr(${i}.date, 1, 4) AS INTEGER) BETWEEN 1990 AND ${top})`;
  const year = `CAST(substr(CASE WHEN ${own} THEN ${i}.date WHEN ${isDay(`${d}.period_end`)} THEN ${d}.period_end WHEN ${isDay(`${d}.period_start`)} THEN ${d}.period_start WHEN ${isDay(`substr(${d}.submitted, 1, 10)`)} THEN substr(${d}.submitted, 1, 10) WHEN ${d}.submitted GLOB '[12][0-9][0-9][0-9]' THEN ${d}.submitted ELSE '0000' END, 1, 4) AS INTEGER)`;
  return `(CASE WHEN ${year} BETWEEN 1990 AND ${top} THEN CAST(${year} + (${year} % 2) AS TEXT) ELSE '' END)`;
}

// The cycle of a stored federal or state row (the contributions table), as SQL: a federal row by the two-year
// period the FEC filed it under, a state row by its date, each falling back on the other. The same rule as above.
export function giftCycleSql(t = "") {
  const c = t ? `${t}.` : "", top = new Date().getFullYear() + 1, even = (x) => `CAST(${x} + (${x} % 2) AS TEXT)`;
  const dateY = `CAST(substr(COALESCE(${c}date, ''), 1, 4) AS INTEGER)`, cycY = `CAST(COALESCE(${c}cycle, '') AS INTEGER)`, byDate = `(${dateY} BETWEEN 1990 AND ${top})`, byCycle = `(${cycY} BETWEEN 1990 AND 2099)`;
  return `(CASE WHEN ${c}source = 'fec' THEN CASE WHEN ${byCycle} THEN ${even(cycY)} WHEN ${byDate} THEN ${even(dateY)} ELSE '' END ELSE CASE WHEN ${byDate} THEN ${even(dateY)} WHEN ${byCycle} THEN ${even(cycY)} ELSE '' END END)`;
}
// the cycle of one county or city row: its own date, else the dates of the report it is in
// (a report from a county's own site may be known only by the year it was filed in: "2022")
export const localCycleOf = (date, periodEnd, periodStart, submitted) => cycleOf(DAYISH.test(date || "") && cycleOf(date) ? date : [periodEnd, periodStart, String(submitted || "").slice(0, 10)].find((d) => DAYISH.test(d || "")) || (/^[12]\d\d\d$/.test(String(submitted || "")) ? `${submitted}-01-01` : ""));

export function buildRollup(src, out, has) {
  out.exec(`CREATE TABLE roll (src TEXT NOT NULL, id TEXT NOT NULL, cyc TEXT NOT NULL,
    in_item REAL, n_in INTEGER, out_item REAL, n_out INTEGER, in_filed REAL, out_filed REAL, cash REAL, loans REAL, inkind REAL,
    reports INTEGER, listed INTEGER, wait_in REAL, wait_out REAL, n_wait INTEGER, first TEXT, last TEXT, PRIMARY KEY (src, id, cyc)) WITHOUT ROWID`);
  const rows = new Map();
  const at = (s, id, cyc) => {
    const k = `${s}|${id}|${cyc}`;
    let r = rows.get(k);
    if (!r) rows.set(k, r = { src: s, id: String(id), cyc: cyc || "", in_item: 0, n_in: 0, out_item: 0, n_out: 0, in_filed: null, out_filed: null, cash: null, cashAt: "", loans: 0, inkind: 0, reports: 0, listed: 0, wait_in: 0, wait_out: 0, n_wait: 0, first: "", last: "" });
    return r;
  };
  const span = (r, first, last = first) => { if (DAY.test(first || "") && (!r.first || first < r.first)) r.first = first; if (DAY.test(last || "") && last > r.last) r.last = last; };
  const filed = (r, receipts, spent, cash, order) => {
    r.reports++;
    if (receipts != null) r.in_filed = (r.in_filed || 0) + receipts;
    if (spent != null) r.out_filed = (r.out_filed || 0) + spent;
    if (cash != null && order >= r.cashAt) { r.cash = cash; r.cashAt = order; }
  };

  // ---- itemized: gifts and payments listed by name ----
  // the FEC's own file of payments is fuller than what was pulled row by row, so where it has a committee's
  // cycle it is the one used
  const spendOnFile = new Set();
  if (has.has("fec_spend")) for (const g of src.prepare(`SELECT cmte_id id, cycle, SUM(amount) total, COUNT(*) n, MIN(CASE WHEN date GLOB '${DAY_GLOB}' THEN date END) first, MAX(CASE WHEN date GLOB '${DAY_GLOB}' THEN date END) last FROM fec_spend WHERE memo = 0 GROUP BY 1, 2`).iterate()) {
    const cyc = cycleOf("", g.cycle), r = at("fec", g.id, cyc);
    r.out_item += g.total || 0; r.n_out += g.n; span(r, g.first, g.last); spendOnFile.add(`${g.id}|${cyc}`);
  }
  if (has.has("contributions")) for (const g of src.prepare(`SELECT source s, recipient_id id, kind, COALESCE(cycle, '') cycle, substr(COALESCE(date, ''), 1, 4) y, SUM(amount) total, COUNT(*) n,
      MIN(CASE WHEN date GLOB '${DAY_GLOB}' THEN date END) first, MAX(CASE WHEN date GLOB '${DAY_GLOB}' THEN date END) last
      FROM contributions WHERE memo = 0 AND recipient_id IS NOT NULL AND recipient_id != '' AND kind IN ('contribution', 'disbursement') AND source IN ('fec', 'tn') GROUP BY 1, 2, 3, 4, 5`).iterate()) {
    // a federal row belongs to the two-year period the FEC filed it under; a state row to the cycle of its date
    const cyc = g.s === "fec" ? cycleOf("", g.cycle) || cycleOf(g.y) : cycleOf(g.y, g.cycle);
    if (g.kind === "disbursement" && g.s === "fec" && spendOnFile.has(`${g.id}|${cyc}`)) continue;
    const r = at(g.s, g.id, cyc);
    if (g.kind === "contribution") { r.in_item += g.total || 0; r.n_in += g.n; } else { r.out_item += g.total || 0; r.n_out += g.n; }
    span(r, g.first, g.last);
  }
  // a gift from a committee that the campaign's own report lists is counted from that report: the giver's
  // copy of it comes back off (server/twice.js)
  if (has.has("contributions")) for (const c of allCopies(src)) {
    const r = rows.get(`fec|${c.committee}|${cycleOf("", c.cycle) || cycleOf(c.year)}`);
    if (r) { r.in_item -= c.amount; r.n_in -= 1; }
  }

  // ---- reported, federal: the newest totals the FEC gave for a candidate's cycle ----
  if (has.has("candidate_totals")) for (const t of src.prepare("SELECT cand_id id, cycle, coverage_end, receipts, disbursements, cash_on_hand cash FROM candidate_totals ORDER BY cand_id, cycle, coverage_end").iterate()) {
    const r = at("fec", t.id, cycleOf("", t.cycle));
    Object.assign(r, { reports: 0, in_filed: null, out_filed: null, cash: null, cashAt: "" }); // each later row restates the cycle so far
    filed(r, num(t.receipts), num(t.disbursements), num(t.cash), t.coverage_end || "");
    r.listed = 1; span(r, t.coverage_end);
  }

  // ---- reported, state: each report's own totals, amended reports counted once ----
  if (has.has("tn_report_list")) {
    const byAccount = new Map();
    for (const l of src.prepare(`SELECT l.tn_id id, l.report_id, l.election, l.report_name, l.amended, l.submitted, d.totals_json t FROM tn_report_list l LEFT JOIN tn_report_detail d ON d.report_id = l.report_id`).iterate()) (byAccount.get(l.id) || byAccount.set(l.id, []).get(l.id)).push(l);
    for (const [id, list] of byAccount) for (const l of latestVersions(list)) {
      const y = reportYear(l), r = at("tn", id, cycleOf(y));
      r.listed++;
      let t = null;
      try { t = l.t ? JSON.parse(l.t) : null; } catch { t = null; }
      if (!t || (num(t.receipts) == null && num(t.expenditures) == null && num(t.closing) == null)) continue;
      filed(r, num(t.receipts), num(t.expenditures), num(t.closing), reportOrder(l));
      r.loans += num(t["Loans Received"]) || 0; r.inkind += num(t["TOTAL IN-KIND CONTRIBUTIONS"]) || 0;
    }
  }

  // ---- county and city accounts: rows that count, rows still waiting for review, and each report's own totals ----
  if (has.has("local_item") && has.has("local_doc")) {
    const dayOf = (...list) => list.find((d) => DAYISH.test(d || "")) || "";
    for (const i of src.prepare(`SELECT i.filer_id id, i.kind, i.review, i.date, i.amount, d.period_end pe, d.period_start ps, d.submitted sub FROM local_item i LEFT JOIN local_doc d ON d.doc_id = i.doc_id
        WHERE i.filer_id IS NOT NULL AND i.filer_id != '' AND i.review IN ('ok', 'approved', 'edited', 'pending')`).iterate()) {
      const day = DAYISH.test(i.date || "") && cycleOf(i.date) ? i.date : "", r = at("local", i.id, localCycleOf(i.date, i.pe, i.ps, i.sub)), amount = Number(i.amount) || 0;
      if (i.review === "pending") { if (i.kind === "expenditure") r.wait_out += amount; else if (i.kind !== "loan") r.wait_in += amount; r.n_wait++; continue; }
      if (i.kind === "contribution" || i.kind === "inkind") { r.in_item += amount; r.n_in++; if (i.kind === "inkind") r.inkind += amount; }
      else if (i.kind === "expenditure") { r.out_item += amount; r.n_out++; }
      else if (i.kind === "loan") r.loans += amount;
      span(r, day);
    }
    // one report per account and period: a report sent in again replaces the earlier one
    const docs = new Map();
    for (const d of src.prepare("SELECT doc_id, filer_id id, period_start ps, period_end pe, submitted sub, totals t FROM local_doc WHERE filer_id IS NOT NULL AND filer_id != '' AND kind = 'cfd'").iterate()) {
      const k = DAYISH.test(d.pe || "") ? `${d.id}|${d.ps || ""}|${d.pe}` : `${d.id}|${d.doc_id}`, cur = docs.get(k);
      if (!cur || String(d.sub || "") > String(cur.sub || "")) docs.set(k, d);
    }
    for (const d of docs.values()) {
      const day = dayOf(d.pe, d.ps, String(d.sub || "").slice(0, 10)) || (/^[12]\d\d\d$/.test(String(d.sub || "")) ? `${d.sub}-01-01` : ""), r = at("local", d.id, cycleOf(day)); // (a county-site report may be known only by its year)
      r.listed++;
      let t = null;
      try { t = d.t ? JSON.parse(d.t) : null; } catch { t = null; }
      if (!t || (num(t.receipts) == null && num(t.disbursements) == null)) continue;
      filed(r, num(t.receipts), num(t.disbursements), num(t.balance), day);
    }
  }

  const put = out.prepare("INSERT INTO roll VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  for (const r of rows.values()) put.run(r.src, r.id, r.cyc, round(r.in_item), r.n_in, round(r.out_item), r.n_out, r.in_filed == null ? null : round(r.in_filed), r.out_filed == null ? null : round(r.out_filed),
    r.cash == null ? null : round(r.cash), round(r.loans), round(r.inkind), r.reports, r.listed, round(r.wait_in), round(r.wait_out), r.n_wait, r.first, r.last);
  return rows.size;
}

// =====================================================================================
//  Reading it
// =====================================================================================
const SRC = new Set(["fec", "tn", "local"]);
// what a page gets: the two measures by name, with how much of the account's paperwork they rest on
const shape = (r) => ({ cycle: r.cyc, itemizedIn: r.in_item, gifts: r.n_in, itemizedOut: r.out_item, payments: r.n_out, reportedIn: r.in_filed, reportedOut: r.out_filed, cash: r.cash, loans: r.loans, inkind: r.inkind,
  reports: r.reports, listed: r.listed, waitingIn: r.wait_in, waitingOut: r.wait_out, waiting: r.n_wait, first: r.first, last: r.last });
// several cycles (or several accounts) as one line; the closing balance is the newest one's
export function addRolls(list, cycle = "") {
  const out = { cycle, itemizedIn: 0, gifts: 0, itemizedOut: 0, payments: 0, reportedIn: null, reportedOut: null, cash: null, loans: 0, inkind: 0, reports: 0, listed: 0, waitingIn: 0, waitingOut: 0, waiting: 0, first: "", last: "" };
  let newest = "";
  for (const r of list) {
    for (const k of ["itemizedIn", "gifts", "itemizedOut", "payments", "loans", "inkind", "reports", "listed", "waitingIn", "waitingOut", "waiting"]) out[k] += r[k] || 0;
    for (const k of ["reportedIn", "reportedOut"]) if (r[k] != null) out[k] = (out[k] || 0) + r[k];
    if (r.cash != null && String(r.cycle) >= newest) { out.cash = r.cash; newest = String(r.cycle); }
    if (r.first && (!out.first || r.first < out.first)) out.first = r.first;
    if (r.last && r.last > out.last) out.last = r.last;
  }
  for (const k of ["itemizedIn", "itemizedOut", "reportedIn", "reportedOut", "loans", "inkind", "waitingIn", "waitingOut"]) if (out[k] != null) out[k] = round(out[k]);
  return out;
}
// several accounts as one: balances are added, since each account holds its own money
const addAccounts = (list, cycle) => { const out = addRolls(list, cycle), cash = list.filter((r) => r.cash != null); out.cash = cash.length ? round(cash.reduce((a, r) => a + r.cash, 0)) : null; return out; };

export function createRollup({ names }) {
  const ix = () => names?.handle() || null;
  const tryAll = (sql, ...args) => { const d = ix(); if (!d) return null; try { return d.prepare(sql).all(...args); } catch (e) { if (/no such table/.test(e.message)) return null; throw e; } };
  // one account: every cycle on file, newest first; null while the index is being built
  const cyclesOf = (src, id) => tryAll("SELECT * FROM roll WHERE src = ? AND id = ? ORDER BY cyc DESC", src, String(id))?.map(shape) ?? null;
  // one account in one cycle, or over every year when no cycle is given
  function one(src, id, cycle = "") {
    const all = cyclesOf(src, id);
    if (!all) return null;
    return isCycle(cycle) ? all.find((r) => r.cycle === String(cycle)) || addRolls([], String(cycle)) : addRolls(all);
  }
  // many accounts of one kind at once: Map(id → line) for the cycle, or over every year
  function many(src, ids, cycle = "") {
    const list = [...new Set((ids || []).map(String))], out = new Map();
    if (!list.length) return out;
    const rows = tryAll(`SELECT * FROM roll WHERE src = ? AND id IN (SELECT value FROM json_each(?))${isCycle(cycle) ? " AND cyc = ?" : ""}`, ...[src, JSON.stringify(list), ...(isCycle(cycle) ? [String(cycle)] : [])]);
    if (!rows) return null;
    const by = new Map();
    for (const r of rows) (by.get(r.id) || by.set(r.id, []).get(r.id)).push(shape(r));
    for (const id of list) out.set(id, isCycle(cycle) ? by.get(id)?.[0] || addRolls([], String(cycle)) : addRolls(by.get(id) || []));
    return out;
  }
  // the cycles the picker offers: those with money on file, never later than the one now running
  function cycles() {
    const top = new Date().getFullYear() + (new Date().getFullYear() % 2), rows = tryAll("SELECT cyc, COUNT(*) accounts FROM roll WHERE cyc != '' GROUP BY cyc ORDER BY cyc DESC");
    if (!rows) return null;
    return rows.filter((r) => Number(r.cyc) <= top && Number(r.cyc) >= 2000).map((r) => ({ ...periodOf(r.cyc), accounts: r.accounts })); // a later cycle is a mistyped date
  }
  // the state accounts with the most money listed by name in the period (campaigns only, or PACs only), with their names
  function top(cycle = "", limit = 12, { campaigns = true } = {}) {
    const rows = tryAll(`SELECT r.id, SUM(r.in_item) total, SUM(r.n_in) n, w.name, w.office, w.district, w.party FROM roll r JOIN who w ON w.src = 'tn' AND w.id = r.id
      WHERE r.src = 'tn' AND w.camp = ?${isCycle(cycle) ? " AND r.cyc = ?" : ""} GROUP BY r.id HAVING total > 0 ORDER BY total DESC LIMIT ?`, ...[campaigns ? 1 : 0, ...(isCycle(cycle) ? [String(cycle)] : []), limit]);
    return rows ? rows.map((r) => ({ ...r, total: round(r.total) })) : null;
  }
  return { one, many, cyclesOf, cycles, top, ready: () => !!tryAll("SELECT 1 FROM roll LIMIT 1") };
}

export function registerRollup(app, { names }) {
  const roll = createRollup({ names }), qstr = (v) => (typeof v === "string" ? v.trim() : "");
  const fail = (res, code, message) => res.status(code).json({ error: { message } });
  const building = (res) => fail(res, 503, "The money index is being built. Try again in a minute.");
  const current = () => String(new Date().getFullYear() + (new Date().getFullYear() % 2));
  // the periods the app's one cycle picker offers
  app.get("/api/periods", (_req, res) => {
    const list = roll.cycles();
    res.json({ current: current(), cycles: list || [periodOf(current())], all: periodOf(""), ready: !!list, builtAt: names?.state?.builtAt || null });
  });
  // the stored figures for some accounts: ids=tn:123,fec:C00123456,local:ab-12 and, optionally, cycle=2026
  app.get("/api/rollup", (req, res) => {
    const cycle = isCycle(qstr(req.query.cycle)) ? qstr(req.query.cycle) : "";
    const ids = qstr(req.query.ids).split(",").map((s) => s.trim()).filter(Boolean).slice(0, 200).map((s) => { const i = s.indexOf(":"); return { src: s.slice(0, i), id: s.slice(i + 1) }; }).filter((a) => SRC.has(a.src) && a.id);
    if (!ids.length) return fail(res, 400, "Name at least one account, like tn:1234.");
    const accounts = [];
    for (const a of ids) {
      const all = roll.cyclesOf(a.src, a.id);
      if (!all) return building(res);
      accounts.push({ ...a, roll: cycle ? all.find((r) => r.cycle === cycle) || addRolls([], cycle) : addRolls(all), cycles: all });
    }
    res.json({ period: periodOf(cycle), accounts, sum: addAccounts(accounts.map((a) => a.roll), cycle), builtAt: names?.state?.builtAt || null });
  });
  return roll;
}
