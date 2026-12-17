// Possible matches between county and city donors and everyone else, and what a person decided.
//
// A county's search gives a donor's name and nothing more for 97% of local gifts. Two records merge by
// themselves only on name and ZIP (server/identity.js); a name alone is a suggestion. Suggestions wait
// in a queue with the evidence for and against, and count in a donor's combined total only after
// someone has approved them. Every decision can be undone.
//
// A local donor is one name in one county ("knoxcountytn|SMITH JOHN"): the same name in another county
// is another question. The other side is a donor of the state and federal ledger (its donor_key).
import { parseDonorName } from "./identity.js";
import { TN_COUNTIES } from "./counties.js";

const FIPS = new Map(Object.entries(TN_COUNTIES).map(([f, n]) => [n.toUpperCase(), f]));
export const countyFips = (name) => FIPS.get(String(name || "").toUpperCase().replace(/ COUNTY$/, "").trim()) || null;
// not a donor: the report points to a list the county did not enter
const PLACEHOLDER = /\bATTACH(ED|MENT)\b|^SEE\b|\bUNITEMI[ZS]ED\b|\bANONYMOUS\b|\bVARIOUS\b|^(CASH|MISC|MISCELLANEOUS|NONE|UNKNOWN|N A|TOTAL)\b/;
const GENERIC = /^(SELF|SELF EMPLOYED|SELF-EMPLOYED|RETIRED|NOT EMPLOYED|UNEMPLOYED|HOMEMAKER|STUDENT|NONE|N ?A|NA|REQUESTED|INFORMATION REQUESTED.*|UNKNOWN|DISABLED)$/;
const emp = (v) => { const s = String(v || "").toUpperCase().replace(/[^A-Z0-9 ]/g, " ").replace(/\b(INC|LLC|CORP|CORPORATION|CO|COMPANY|THE)\b/g, " ").replace(/\s+/g, " ").trim(); return s && !GENERIC.test(s) ? s : ""; };
export const isPlaceholder = (name) => {
  const s = String(name || "").toUpperCase(), words = s.replace(/[^A-Z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
  return s.includes(",") ? /\bATTACH(ED|MENT)\b/.test(words) : PLACEHOLDER.test(words); // "Cash, Johnny" is a person
};
export const parseLocal = (name) => ({ ...parseDonorName(name), couple: /&|\bAND\b/i.test(String(name || "")) });
// the bucket a name is looked up in; null = nothing to look up
export const nameKey = (p) => (p.person ? `${p.last}|${p.first}` : p.org && p.org.length >= 4 ? `O|${p.org}` : null);
const middle = (p) => (p.couple ? "" : (p.given?.split(" ")[1] || "").slice(0, 1));
export function compatible(a, b) {
  if (a.person !== b.person) return false;
  if (!a.person) return a.org === b.org;
  if (a.last !== b.last || a.first !== b.first) return false;
  if (a.suffix && b.suffix && a.suffix !== b.suffix) return false; // father and son
  return !middle(a) || !middle(b) || middle(a) === middle(b);
}
// Evidence for and against one pair. `rivals` = how many different people in the state and federal
// records carry this name (null = not known yet).
// `cityCounty` fills in for post-office-box ZIPs, which the Census county file leaves out.
export function weigh(local, donor, { zipCounty = {}, cityCounty = {}, rivals = null } = {}) {
  const a = local.p, b = donor.p, pro = [], con = [];
  if (!a.person) { pro.push("same organization name"); return { strength: a.org.includes(" ") || a.org.length >= 8 ? 3 : 2, pro, con }; }
  const home = zipCounty[donor.zip] || (donor.state === "TN" ? cityCounty[String(donor.city || "").toUpperCase().trim()] : null) || null, here = countyFips(local.county);
  const sameCounty = !!(home && here && home === here), e = emp(local.employer), sameEmployer = !!(e && e === emp(donor.employer));
  if (sameCounty) pro.push(`lives in ${local.county} County`);
  else if (home) con.push(`lives in ${TN_COUNTIES[home]} County`);
  else if (donor.state && donor.state !== "TN") con.push(`lives in ${donor.state}`);
  if (sameEmployer) pro.push(`same employer, ${donor.employer}`);
  if (middle(a) && middle(a) === middle(b)) pro.push("same middle initial");
  if (rivals === 1) pro.push("the only one by this name in the state and federal records");
  else if (rivals > 1) con.push(`${rivals} people by this name in the state and federal records`);
  if (a.couple) con.push("the entry names two people");
  let strength = (sameCounty && rivals === 1) || (sameEmployer && (sameCounty || rivals === 1)) ? 3 : sameCounty || sameEmployer || (rivals === 1 && donor.state === "TN" && !home) ? 2 : 1;
  if (a.couple) strength = Math.min(strength, 2);
  return { strength, pro, con };
}
export const STRENGTH = { strong: 3, fair: 2, weak: 1 };

const COUNTED = "('ok','approved','edited')";
export function registerMerge(app, { db, names }) {
  db.exec(`CREATE TABLE IF NOT EXISTS donor_link (
      local_key TEXT NOT NULL, donor_key TEXT NOT NULL, decision TEXT NOT NULL, decided_at INTEGER NOT NULL, batch INTEGER NOT NULL,
      local_name TEXT, donor_name TEXT, PRIMARY KEY (local_key, donor_key));
    CREATE INDEX IF NOT EXISTS idx_donor_link_donor ON donor_link(donor_key);`);
  const state = { version: 0 };
  const fail = (res, code, message) => res.status(code).json({ error: { message } });
  const qstr = (v) => (typeof v === "string" ? v : "");
  const tx = (fn) => { db.exec("BEGIN"); try { const r = fn(); db.exec("COMMIT"); return r; } catch (e) { try { db.exec("ROLLBACK"); } catch { /* closed */ } throw e; } };
  const countyOf = () => new Map(db.prepare("SELECT sub, county FROM local_source").all().map((r) => [r.sub, r.county]));
  const localRow = db.prepare(`SELECT MAX(name) name, COUNT(*) n, SUM(amount) total FROM local_item WHERE sub = ? AND norm = ? AND kind IN ('contribution','inkind') AND review IN ${COUNTED}`);
  const cut = (key) => { const i = String(key).indexOf("|"); return [key.slice(0, i), key.slice(i + 1)]; };

  let memo = null;
  // same: local key → donor keys; no: "local|donor" pairs ruled out; none: local donors with no match
  function decisions() {
    if (memo?.version === state.version) return memo;
    const d = { version: state.version, same: new Map(), no: new Set(), none: new Set() };
    for (const r of db.prepare("SELECT local_key l, donor_key d, decision FROM donor_link").all()) {
      if (r.decision === "same") (d.same.get(r.l) || d.same.set(r.l, []).get(r.l)).push(r.d);
      else if (r.d === "*") d.none.add(r.l);
      else d.no.add(`${r.l}\u0001${r.d}`);
    }
    return (memo = d);
  }
  const links = () => [...decisions().same].flatMap(([l, ds]) => ds.map((d) => [`L|${l}`, `K|${d}`]));
  const open = (l, d) => { const x = decisions(); return !x.none.has(l) && !x.same.has(l) && !(d && x.no.has(`${l}\u0001${d}`)); };

  let lastBatch = 0;
  function decide(items, decision) {
    const batch = lastBatch = Math.max(Date.now(), lastBatch + 1); // each press is its own batch, so each can be undone alone
    const put = db.prepare(`INSERT INTO donor_link (local_key, donor_key, decision, decided_at, batch, local_name, donor_name) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(local_key, donor_key) DO UPDATE SET decision = excluded.decision, decided_at = excluded.decided_at, batch = excluded.batch`);
    const donorName = db.prepare("SELECT MAX(donor_name) n FROM donor_names WHERE donor_key = ?");
    let n = 0;
    tx(() => {
      for (const it of items) {
        const l = qstr(it?.local), d = qstr(it?.donor) || "*";
        if (!l.includes("|") || (decision === "same" && d === "*")) continue;
        const row = localRow.get(...cut(l)), dn = d === "*" ? "" : donorName.get(d)?.n;
        if (!row?.n || dn == null) continue; // neither side may be made up
        if (decision === "same") db.prepare("DELETE FROM donor_link WHERE local_key = ? AND decision = 'same' AND donor_key != ?").run(l, d); // one local donor is one person
        put.run(l, d, decision, Date.now(), batch, row.name, dn);
        n++;
      }
    });
    state.version++;
    return { changed: n, batch };
  }

  // the local gifts a person has confirmed as this donor's
  function localGiftsOf(donorKeys) {
    const keys = [...new Set(db.prepare("SELECT local_key k FROM donor_link WHERE decision = 'same' AND donor_key IN (SELECT value FROM json_each(?))").all(JSON.stringify(donorKeys)).map((r) => r.k))];
    const county = countyOf(), q = db.prepare(`SELECT i.date, i.amount, i.kind, i.recipient, i.office, i.filer_id filerId, i.doc_id docId FROM local_item i WHERE i.sub = ? AND i.norm = ? AND i.kind IN ('contribution','inkind') AND i.review IN ${COUNTED} ORDER BY i.date DESC LIMIT 500`);
    const gifts = keys.flatMap((k) => { const [sub, norm] = cut(k); return q.all(sub, norm).map((g) => ({ ...g, county: county.get(sub) || "", local: k })); });
    return gifts.length ? { gifts, count: gifts.length, total: Math.round(gifts.reduce((a, g) => a + g.amount, 0) * 100) / 100, names: keys } : null;
  }

  // ---- the queue over every county (pairs are worked out with the name index) ----
  let seen = null;
  function waiting() {
    const at = names?.state.builtAt || 0;
    if (seen && seen.version === state.version && seen.at === at) return seen.list;
    const list = [];
    for (const p of names?.pairs() || []) {
      if (!open(p.local)) continue;
      const matches = p.matches.filter((m) => open(p.local, m.donorKey));
      if (matches.length) list.push({ ...p, matches, strength: Math.max(...matches.map((m) => m.strength)) });
    }
    list.sort((a, b) => b.strength - a.strength || b.total - a.total);
    seen = { version: state.version, at, list };
    return list;
  }
  const pick = ({ county, strength, min, q }) => waiting().filter((p) => (!county || p.sub === county) && (!strength || p.strength === strength) && (!min || p.total >= min) && (!q || p.name.toUpperCase().includes(q)));
  const readFilter = (o) => ({ county: qstr(o.county), strength: STRENGTH[qstr(o.strength)] || 0, min: Math.max(0, Number(o.min) || 0), q: qstr(o.q).toUpperCase().trim() });
  app.get("/api/tn/merge/queue", (req, res) => {
    if (!names?.ready()) return res.json({ building: true, items: [], total: 0, counts: {} });
    const f = readFilter(req.query), offset = Math.max(0, Number(req.query.offset) || 0), any = pick({ ...f, strength: 0 }), list = f.strength ? any.filter((p) => p.strength === f.strength) : any, county = countyOf();
    const to = db.prepare(`SELECT recipient, office, SUM(amount) total, COUNT(*) n FROM local_item WHERE sub = ? AND norm = ? AND kind IN ('contribution','inkind') AND review IN ${COUNTED} GROUP BY filer_id ORDER BY total DESC LIMIT 3`);
    res.json({ total: list.length, amount: Math.round(list.reduce((a, p) => a + p.total, 0)), counts: Object.fromEntries(Object.entries(STRENGTH).map(([k, v]) => [k, any.filter((p) => p.strength === v).length])),
      single: list.filter((p) => p.strength === 3 && p.matches.length === 1).length,
      items: list.slice(offset, offset + 50).map((p) => ({ ...p, county: county.get(p.sub) || p.county, to: to.all(...cut(p.local)) })), offset, builtAt: names.state.builtAt,
      counties: [...county].filter(([, n]) => n !== "Uploaded").map(([sub, name]) => ({ sub, name })).sort((a, b) => a.name.localeCompare(b.name)) });
  });
  // one decision, or many at once
  app.post("/api/tn/merge", (req, res) => {
    const decision = { same: "same", different: "different" }[req.body?.decision], items = Array.isArray(req.body?.items) ? req.body.items.slice(0, 5000) : [];
    if (!decision || !items.length) return fail(res, 400, "Send items and a decision: same or different.");
    const r = decide(items, decision);
    if (!r.changed) return fail(res, 404, "Those donors are not in the stored records any more.");
    res.json({ ok: true, ...r });
  });
  // everything with strong evidence and exactly one person it could be
  app.post("/api/tn/merge/strong", (req, res) => {
    const list = pick({ ...readFilter(req.body || {}), strength: 3 }).filter((p) => p.matches.length === 1), expect = Number(req.body?.expect);
    if (!list.length) return fail(res, 404, "Nothing in the queue has strong evidence and a single match.");
    if (expect !== list.length) return fail(res, 409, `The queue has changed: there are now ${list.length}. Look again before approving them together.`);
    res.json({ ok: true, ...decide(list.map((p) => ({ local: p.local, donor: p.matches[0].donorKey })), "same") });
  });
  app.post("/api/tn/merge/undo", (req, res) => {
    const b = req.body || {};
    const r = b.batch ? db.prepare("DELETE FROM donor_link WHERE batch = ?").run(Number(b.batch)) : b.local ? db.prepare("DELETE FROM donor_link WHERE local_key = ? AND donor_key = ?").run(qstr(b.local), qstr(b.donor) || "*") : null;
    if (!r) return fail(res, 400, "Say which decision to undo.");
    state.version++;
    res.json({ ok: true, changed: Number(r.changes) || 0 });
  });
  app.get("/api/tn/merge/done", (_req, res) => {
    const county = countyOf(), t = db.prepare("SELECT SUM(decision = 'same') same, SUM(decision != 'same') different FROM donor_link").get();
    res.json({ same: t.same || 0, different: t.different || 0,
      batches: db.prepare("SELECT batch, decision, COUNT(*) n, MAX(decided_at) at FROM donor_link GROUP BY batch, decision HAVING n > 1 ORDER BY batch DESC LIMIT 20").all(),
      items: db.prepare("SELECT local_key local, donor_key donor, decision, decided_at at, local_name name, donor_name donorName FROM donor_link ORDER BY decided_at DESC, rowid DESC LIMIT 200").all().map((r) => ({ ...r, county: county.get(cut(r.local)[0]) || "" })) });
  });
  return { state, decisions, links, open, decide, localGiftsOf };
}
