// Three FEC bulk files the app keeps in tables of their own, so nothing in them is added to a total twice:
//   fec_spend    what Tennessee committees paid out (oppexpYY.zip)
//   fec_ie       outside spending for or against Tennessee's federal candidates, or by Tennessee groups
//                (independent_expenditure_YYYY.csv: the 24- and 48-hour notices, not the later quarterly reports)
//   fec_earmark  gifts passed on by ActBlue and WinRed, with the campaign each was for (from indivYY.zip).
//                A campaign also itemizes the larger ones itself; those have also = 1.
// Used by scripts/import-fec-bulk.js, which replaces a cycle's rows whole: the FEC's files hold the
// latest version of every report.
export const PLATFORMS = new Map([["C00401224", "ActBlue"], ["C00694323", "WinRed"]]);

export function createFecTables(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS fec_spend (sub_id TEXT PRIMARY KEY, cmte_id TEXT NOT NULL, cycle TEXT NOT NULL, date TEXT, amount REAL, payee TEXT, city TEXT, state TEXT, purpose TEXT, entity TEXT, memo INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS idx_fec_spend ON fec_spend(cmte_id, cycle);
    CREATE TABLE IF NOT EXISTS fec_ie (id TEXT PRIMARY KEY, cycle TEXT NOT NULL, cand_id TEXT, cand_name TEXT, office TEXT, state TEXT, district TEXT, party TEXT, spender_id TEXT, spender TEXT, spender_state TEXT, side TEXT, date TEXT, amount REAL, payee TEXT, purpose TEXT);
    CREATE INDEX IF NOT EXISTS idx_fec_ie ON fec_ie(cycle, cand_id);
    CREATE TABLE IF NOT EXISTS fec_earmark (sub_id TEXT PRIMARY KEY, cycle TEXT NOT NULL, platform TEXT NOT NULL, cmte_id TEXT NOT NULL, donor_key TEXT NOT NULL, donor_name TEXT, city TEXT, zip TEXT, employer TEXT, occupation TEXT, date TEXT, amount REAL, also INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS idx_fec_earmark_cmte ON fec_earmark(cmte_id, cycle);
    CREATE INDEX IF NOT EXISTS idx_fec_earmark_donor ON fec_earmark(donor_key);
    CREATE TABLE IF NOT EXISTS fec_earmark_state (cmte_id TEXT NOT NULL, cycle TEXT NOT NULL, platform TEXT NOT NULL, state TEXT NOT NULL, gifts INTEGER, amount REAL, donors INTEGER, PRIMARY KEY (cmte_id, cycle, platform, state)) WITHOUT ROWID;`);
}
const tx = (db, fn) => { db.exec("BEGIN IMMEDIATE"); try { const r = fn(); db.exec("COMMIT"); return r; } catch (e) { try { db.exec("ROLLBACK"); } catch { /* closed */ } throw e; } };
const slash = (s) => { const m = String(s || "").match(/^(\d{2})\/(\d{2})\/(\d{4})/); return m ? `${m[3]}-${m[1]}-${m[2]}` : ""; };
const MON = { JAN: "01", FEB: "02", MAR: "03", APR: "04", MAY: "05", JUN: "06", JUL: "07", AUG: "08", SEP: "09", OCT: "10", NOV: "11", DEC: "12" };
export const dmy = (s) => { const m = String(s || "").toUpperCase().match(/^(\d{1,2})-([A-Z]{3})-(\d{2})$/); return m && MON[m[2]] ? `20${m[3]}-${MON[m[2]]}-${m[1].padStart(2, "0")}` : ""; };

// CMTE_ID|AMNDT_IND|RPT_YR|RPT_TP|IMAGE_NUM|LINE_NUM|FORM_TP_CD|SCHED_TP_CD|NAME|CITY|STATE|ZIP_CODE|TRANSACTION_DT|
// TRANSACTION_AMT|TRANSACTION_PGI|PURPOSE|CATEGORY|CATEGORY_DESC|MEMO_CD|MEMO_TEXT|ENTITY_TP|SUB_ID|FILE_NUM|TRAN_ID|BACK_REF
export async function loadSpend(db, cycle, lines, inScope) {
  const rows = [];
  let scanned = 0;
  for await (const line of lines) {
    const c = line.split("|");
    if (c.length < 22) continue;
    scanned++;
    if (inScope.has(c[0]) && c[21]) rows.push([c[21], c[0], cycle, slash(c[12]), Number(c[13]) || 0, c[8], c[9], c[10], c[15] || c[17], c[20], c[18] === "X" ? 1 : 0]);
  }
  if (scanned < 1000) throw new Error(`the spending file had only ${scanned} rows`);
  tx(db, () => {
    db.prepare("DELETE FROM fec_spend WHERE cycle = ?").run(cycle);
    const put = db.prepare("INSERT OR REPLACE INTO fec_spend VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
    for (const r of rows) put.run(...r);
  });
  return { scanned, kept: rows.length };
}

// one line of a CSV file in which every field may be quoted
export function csvLine(line) {
  const out = [];
  let cur = "", q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) { if (ch !== '"') cur += ch; else if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; }
    else if (ch === '"') q = true; else if (ch === ",") { out.push(cur); cur = ""; } else cur += ch;
  }
  out.push(cur);
  return out;
}
export async function loadIe(db, cycle, lines, stateOf, home = "TN") {
  let head = null, scanned = 0;
  const rows = [], replaced = new Set(); // filings a later amendment replaces
  for await (const line of lines) {
    const c = csvLine(line);
    if (!head) { head = Object.fromEntries(c.map((h, i) => [h.trim().toLowerCase(), i])); for (const h of ["cand_id", "spe_id", "exp_amo", "sup_opp", "tran_id", "file_num", "prev_file_num"]) if (head[h] == null) throw new Error(`the outside-spending file has no ${h} column`); continue; }
    scanned++;
    const g = (k) => c[head[k]] || "";
    if (g("prev_file_num") && g("prev_file_num") !== g("file_num")) replaced.add(`${g("spe_id")}|${g("prev_file_num")}`);
    const from = stateOf(g("spe_id")) || "";
    if (g("can_office_state") !== home && from !== home) continue;
    rows.push({ file: g("file_num"), spe: g("spe_id"), tran: g("tran_id"), v: [g("cand_id"), g("cand_name"), g("can_office"), g("can_office_state"), g("can_office_dis"), g("cand_pty_aff"), g("spe_id"), g("spe_nam"), from, /^O/i.test(g("sup_opp")) ? "O" : "S", dmy(g("exp_date")) || dmy(g("dissem_dt")) || dmy(g("receipt_dat")), Number(g("exp_amo")) || 0, g("pay"), g("pur")] });
  }
  if (!scanned) throw new Error("the outside-spending file was empty");
  // the same transaction sent again in a later notice counts once, as last reported
  const latest = new Map();
  for (const r of rows) { if (replaced.has(`${r.spe}|${r.file}`)) continue; const k = `${r.spe}|${r.tran}|${r.v[0]}`, was = latest.get(k); if (!was || Number(r.file) > Number(was.file)) latest.set(k, r); }
  tx(db, () => {
    db.prepare("DELETE FROM fec_ie WHERE cycle = ?").run(cycle);
    const put = db.prepare("INSERT OR REPLACE INTO fec_ie VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
    for (const [k, r] of latest) put.run(`${cycle}|${k}`, cycle, ...r.v);
  });
  return { scanned, kept: latest.size, dropped: rows.length - latest.size };
}

// Collects the platforms' rows while the individual file streams past (see INDIV layout in the importer).
// A gift passed on is a 24T row with the campaign's id, or a 15 row that names it in the note; the rest
// ("contribution to ActBlue") are tips to the platform and are left out. Refunds are negative.
export function earmarks(db, cycle, inScope, normKey, dateOf, home = "TN") {
  const rows = [], byState = new Map();
  const add = (c) => {
    const platform = PLATFORMS.get(c[0]);
    if (!platform) return false;
    const to = /^C\d{8}$/.test(c[15]) ? c[15] : /EARMARKED FOR .*\((C\d{8})\)/i.exec(c[19] || "")?.[1];
    if (!to || to === c[0] || !c[7] || !["15", "15E", "24T", "22Y"].includes(c[5])) return true;
    const refund = c[5] === "22Y" || /^REFUND/i.test(c[19] || ""), amt = Number(c[14]) || 0, amount = refund ? -Math.abs(amt) : amt, dk = normKey(c[7], c[9]);
    if (c[9] === home) rows.push([c[20], cycle, platform, to, dk, c[7], c[8], (c[10] || "").slice(0, 5), c[11] || null, c[12] || null, dateOf(c[13]), amount, 0]);
    if (inScope.has(to)) { const k = `${to}|${platform}|${c[9] || "?"}`, g = byState.get(k) || byState.set(k, { n: 0, a: 0, who: new Set() }).get(k); g.n++; g.a += amount; g.who.add(dk); }
    return true;
  };
  const save = () => tx(db, () => {
    db.prepare("DELETE FROM fec_earmark WHERE cycle = ?").run(cycle); db.prepare("DELETE FROM fec_earmark_state WHERE cycle = ?").run(cycle);
    const put = db.prepare("INSERT OR REPLACE INTO fec_earmark VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"), st = db.prepare("INSERT OR REPLACE INTO fec_earmark_state VALUES (?, ?, ?, ?, ?, ?, ?)");
    for (const r of rows) put.run(...r);
    for (const [k, g] of byState) { const [to, platform, state] = k.split("|"); st.run(to, cycle, platform, state, g.n, Math.round(g.a * 100) / 100, g.who.size); }
    db.prepare(`UPDATE fec_earmark SET also = 1 WHERE cycle = ? AND EXISTS (SELECT 1 FROM contributions c WHERE c.donor_key = fec_earmark.donor_key AND c.kind = 'contribution' AND c.source = 'fec'
      AND c.recipient_id = fec_earmark.cmte_id AND c.date = fec_earmark.date AND c.amount = fec_earmark.amount)`).run(cycle);
    return { kept: rows.length, campaigns: new Set(rows.map((r) => r[3])).size };
  });
  return { add, save };
}
