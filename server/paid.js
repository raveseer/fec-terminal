// Companies the state pays, and the people and PACs behind them who give to state candidates.
//
// The state lists who it has contracts with and who got a FastTrack grant; campaign reports list
// donors and the employers they write down. The only thing the two share is a name. An exact full name
// counts by itself. Anything looser (a PAC named after one word of a company, a parent and its
// subsidiary) is a suggestion that counts only once a person has approved it, like the merge queue.
// Everything here is a fact with a date on it: no scores, and nothing is claimed about why anyone gave.
import { normalizeEmployerName, parseDonorName } from "./identity.js";

export const tidy = (v) => String(v || "").replace(/[\u0091\u0092]/g, "'").replace(/[\u0093\u0094]/g, '"').replace(/&#0?39;|&rsquo;|&apos;/g, "'").replace(/&amp;/g, "&").replace(/&quot;/g, '"');
// "CHARTER COMMUNICATIONS INC., TENNESSEE PAC" has a comma and still isn't a person called Tennessee Pac
export const ORG_WORD = /\b(PAC|INC|INCORPORATED|LLC|LCC|LLP|PLLC|LTD|CORP|CORPORATION|COMPANY|COMPANIES|COMMITTEE|FUND|GROUP|ASSN|ASSOCIATION|ASSOCIATES|CAUCUS|PARTNERS|HOLDINGS|SERVICES|SOLUTIONS|BANK|UNION|COUNCIL|POLITICAL ACTION)\b/i;
export const isOrgName = (name, type = "") => !/^IND/i.test(type || "") && (!parseDonorName(tidy(name)).person || ORG_WORD.test(tidy(name)));
const SMALL = new Set(["THE", "AND", "&"]);
// the words of an organization's name, written one way: "Blue Cross Blue Shield of TN" = "BLUE CROSS BLUE SHIELD OF TENNESSEE"
export const orgWords = (name) => normalizeEmployerName(tidy(name).replace(/['’.]/g, "")).split(" ").map((w) => (w === "TN" || w === "TENN" ? "TENNESSEE" : w)).filter((w) => w && !SMALL.has(w));
const join = (words) => words.join("").replace(/&/g, "");
const NOBODY = new Set(["(BLANK)", "SELF-EMPLOYED", "NOT EMPLOYED", "RETIRED", "HOMEMAKER", "STUDENT", "NONE", "NA", "REQUESTED", "INFORMATION REQUESTED", "BEST EFFORTS", "UNKNOWN", "ENTREPRENEUR", "SELF", "DISABLED", "DELEGATED CONTRACTS", "VARIOUS"]);
export function orgKey(name) {
  if (NOBODY.has(normalizeEmployerName(tidy(name)))) return "";
  const k = join(orgWords(name));
  return k.length >= 3 ? k : "";
}

// "CHARTER COMMUNICATIONS INC., TENNESSEE PAC": a PAC's name with the PAC words taken off the end, one
// at a time. Each step is a name the company could be listed under.
const PAC = /\bPAC\b|POLITICAL ACTION|GOOD GOV|BETTER GOV|[A-Z]{4,}PAC\b/;
const TAIL = new Set(["PAC", "POLITICAL", "ACTION", "COMMITTEE", "FEDERAL", "FED", "STATE", "TENNESSEE", "EMPLOYEES", "EMPLOYEE", "VOLUNTARY", "GOOD", "BETTER", "GOVERNMENT", "GOVT", "GOV", "FUND", "FOR", "OF", "USA", "US", "INC", "INCORPORATED", "LLC", "LP", "LLP", "CORP", "CORPORATION", "COMPANY", "CO"]);
export function pacBases(name) {
  if (!PAC.test(tidy(name).toUpperCase().replace(/['’.]/g, ""))) return [];
  let words = orgWords(name);
  const out = [], glued = words[words.length - 1]?.match(/^([A-Z]{4,})PAC$/);
  if (glued) { words = [...words.slice(0, -1), glued[1]]; out.push(words); }
  while (words.length > 1 && TAIL.has(words[words.length - 1])) { words = words.slice(0, -1); out.push(words); }
  return out;
}
// One organization's spellings in one state, for listing them together: "THE HOME DEPOT, INC. PAC" and
// "HOME DEPOT INC. POLITICAL ACTION COMMITTEE" share a key, its PAC and the company itself do not.
export function sameOrg({ name, state, type }) {
  if (!state || !isOrgName(name, type)) return null;
  const bases = pacBases(name), k = bases.length ? `${join(bases[bases.length - 1])}|PAC` : orgKey(name);
  return k.length >= 5 ? `${k}|${state}` : null;
}
// Who a donor is as an organization: { key, words, exact } against the set of companies the state pays.
// A single word left over from a PAC's name ("STAND FOR TENNESSEE PAC" → "STAND") is never exact.
export function donorOrg(name, isPayee = () => false) {
  const k = orgKey(name);
  if (k && isPayee(k)) return { key: k, words: orgWords(name) };
  const bases = pacBases(name);
  for (const w of bases) if (w.length > 1 && isPayee(join(w))) return { key: join(w), words: w };
  const base = bases.find((w) => !["PAC", "COMMITTEE", "FUND", "ACTION", "POLITICAL", "GOVERNMENT", "GOVT", "GOV", "GOOD", "BETTER"].includes(w[w.length - 1]));
  return { key: k, words: base || orgWords(name) };
}

// governments, schools and utilities are paid by the state too, and employ a great many donors
const PUBLIC = /\b(CITY OF|TOWN OF|VILLAGE OF|COUNTY|STATE OF|DEPARTMENT|DEPT OF|UNIVERSITY|COLLEGE|BOARD OF|SCHOOLS?|HOUSING AUTHORITY|AIRPORT AUTHORITY|UTILIT(Y|IES)|GOVERNMENT|GOVT|DEVELOPMENT DISTRICT|MUNICIPAL|PUBLIC LIBRARY|ELECTRIC (SYSTEM|DEPARTMENT)|LIGHT GAS)\b/;
export const isPublic = (name) => PUBLIC.test(String(name || "").toUpperCase());

// ---- suggestions: names that share their first words, without the words every company uses ----
const NOISE = new Set(["TENNESSEE", "OF", "FOR", "IN", "USA", "US", "NORTH", "AMERICA", "INC", "LLC", "CORP", "CORPORATION", "COMPANY", "CO", "LP", "LLP", "HOLDINGS", "HOLDING", "GROUP", "SERVICES", "SERVICE", "SOLUTIONS", "SYSTEMS", "INTERNATIONAL", "ENTERPRISES", "ASSOCIATES", "PARTNERS", "PAC", "POLITICAL", "ACTION", "COMMITTEE", "EMPLOYEES", "FUND", "GOOD", "GOVERNMENT", "GOVT", "STATE", "FEDERAL"]);
export const coreWords = (words) => { const c = words.filter((w) => !NOISE.has(w)); return c.length ? c : []; };
// `orgs` [{ key, words }], `payees` [{ key, words, pub }] → Map key → [{ payee, shared }]
export function suggestOrgs(orgs, payees, { max = 4 } = {}) {
  const byFirst = new Map(), donorsWith = new Map();
  for (const p of payees) { if (p.pub) continue; const c = coreWords(p.words); if (c.length) (byFirst.get(c[0]) || byFirst.set(c[0], []).get(c[0])).push({ p, c }); }
  const cores = orgs.map((o) => ({ o, c: coreWords(o.words) }));
  for (const { c } of cores) if (c.length) donorsWith.set(c[0], (donorsWith.get(c[0]) || 0) + 1);
  const out = new Map();
  for (const { o, c } of cores) {
    const list = c.length ? byFirst.get(c[0]) || [] : [];
    const hits = [];
    for (const { p, c: pc } of list) {
      if (p.key === o.key) continue;
      let n = 0;
      while (n < c.length && n < pc.length && c[n] === pc[n]) n++;
      if (n < Math.min(c.length, pc.length)) continue; // one must be the beginning of the other
      // one shared word is only a lead when few names on either side start with it
      if (n === 1 && (c[0].length < 3 || list.length > 3 || donorsWith.get(c[0]) > 12)) continue;
      hits.push({ payee: p.key, shared: n, same: c.length === pc.length });
    }
    if (hits.length) out.set(o.key, hits.sort((a, b) => Number(b.same) - Number(a.same) || b.shared - a.shared).slice(0, max));
  }
  return out;
}

// ---- run by the index build (server/names-build.js), in its own process ----
// gift: every state gift to a candidate's account, with who gave it as an organization or an employee
// pgift: the same for gifts to a politician's own PAC, a party or a caucus (`passOn`), from a named organization or its staff
export function buildGifts(src, out, has, { passOn = new Set() } = {}) {
  out.exec(`CREATE TABLE gift (rid TEXT, date TEXT, amount REAL, dk TEXT, name TEXT, okey TEXT, self INTEGER, employer TEXT);
    CREATE TABLE pgift (rid TEXT, date TEXT, amount REAL, dk TEXT, name TEXT, okey TEXT, self INTEGER, employer TEXT);
    CREATE TABLE org (okey TEXT PRIMARY KEY, name TEXT, self_n INTEGER, self_total REAL, staff_n INTEGER, staff_total REAL, staff INTEGER, last TEXT, pac_n INTEGER, pac_total REAL) WITHOUT ROWID;
    CREATE TABLE orgsug (okey TEXT, payee TEXT, shared INTEGER, same INTEGER, PRIMARY KEY (okey, payee)) WITHOUT ROWID;`);
  if (!has.has("tn_entity")) return { gifts: 0 };
  const accounts = new Set(src.prepare("SELECT DISTINCT tn_id FROM tn_entity WHERE kind = 'candidate'").all().map((r) => r.tn_id));
  const payees = new Map();
  for (const [t, c] of [["tn_contract", "supplier"], ["tn_incentive", "company"]]) if (has.has(t)) for (const r of src.prepare(`SELECT DISTINCT ${c} name FROM ${t}`).all()) { const k = orgKey(r.name); if (k && !payees.has(k)) payees.set(k, { key: k, words: orgWords(r.name), pub: isPublic(r.name) }); }
  // every vendor in the state checkbook is a name a PAC can be matched to; only the larger ones are offered as look-alikes
  if (has.has("tn_payment")) for (const r of src.prepare("SELECT MAX(vendor) name, SUM(amount) total FROM tn_payment WHERE okey != '' GROUP BY okey").all()) { const k = orgKey(r.name); if (k && !payees.has(k)) payees.set(k, { key: k, words: orgWords(r.name), pub: isPublic(r.name), small: r.total < 100_000 }); }
  const isPayee = (k) => payees.has(k), soon = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
  const ins = out.prepare("INSERT INTO gift VALUES (?, ?, ?, ?, ?, ?, ?, ?)"), insP = out.prepare("INSERT INTO pgift VALUES (?, ?, ?, ?, ?, ?, ?, ?)"), orgs = new Map(), memo = new Map();
  const orgOf = (o, name) => orgs.get(o.key) || orgs.set(o.key, { name, words: o.words, sn: 0, st: 0, en: 0, et: 0, pn: 0, pt: 0, who: new Set(), last: "" }).get(o.key);
  const asOrg = (name) => { let o = memo.get(name); if (!o) memo.set(name, (o = donorOrg(name, isPayee))); return o; };
  let gifts = 0;
  for (const r of src.prepare("SELECT recipient_id rid, date, amount, donor_key dk, donor_name nm, employer, entity_type t FROM contributions WHERE source = 'tn' AND kind = 'contribution' AND memo = 0").iterate()) {
    const toPac = !accounts.has(r.rid);
    if (toPac && !passOn.has(r.rid)) continue; // a company's staff paying into its own PAC is not a gift to a politician
    const self = isOrgName(r.nm, r.t), o = asOrg(self ? r.nm : r.employer || "");
    const date = /^(19|20)\d\d-\d\d-\d\d$/.test(r.date || "") && r.date <= soon ? r.date : "";
    if (toPac) { if (!o.key) continue; insP.run(r.rid, date, r.amount, r.dk, r.nm, o.key, self ? 1 : 0, self ? null : r.employer || null); const g = orgOf(o, self ? r.nm : r.employer); g.pn++; g.pt += r.amount; if (date > g.last) g.last = date; continue; }
    ins.run(r.rid, date, r.amount, r.dk, r.nm, o.key || null, self ? 1 : 0, self ? null : r.employer || null);
    gifts++;
    if (!o.key) continue;
    const g = orgOf(o, self ? r.nm : r.employer);
    if (self) { g.sn++; g.st += r.amount; } else { g.en++; g.et += r.amount; g.who.add(r.dk); }
    if (date > g.last) g.last = date;
  }
  const put = out.prepare("INSERT INTO org VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  for (const [k, g] of orgs) put.run(k, tidy(g.name), g.sn, Math.round(g.st * 100) / 100, g.en, Math.round(g.et * 100) / 100, g.who.size, g.last, g.pn, Math.round(g.pt * 100) / 100);
  const worth = [...orgs].filter(([, g]) => g.st + g.et + g.pt >= 500).map(([key, g]) => ({ key, words: g.words }));
  const sug = out.prepare("INSERT OR IGNORE INTO orgsug VALUES (?, ?, ?, ?)");
  for (const [k, hits] of suggestOrgs(worth, [...payees.values()].filter((p) => !p.small))) for (const h of hits) sug.run(k, h.payee, h.shared, h.same ? 1 : 0);
  out.exec("CREATE INDEX gift_rid ON gift(rid, date); CREATE INDEX gift_org ON gift(okey) WHERE okey IS NOT NULL; CREATE INDEX gift_dk ON gift(dk); CREATE INDEX pgift_org ON pgift(okey);");
  return { gifts };
}

const DAY = 86_400_000;
export const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);

export function registerPaid(app, { db, names, lobbyIndex = async () => ({ employers: new Map() }) }) {
  db.exec(`CREATE TABLE IF NOT EXISTS org_link (
      org_key TEXT NOT NULL, payee_key TEXT NOT NULL, decision TEXT NOT NULL, decided_at INTEGER NOT NULL,
      org_name TEXT, payee_name TEXT, PRIMARY KEY (org_key, payee_key));`);
  const fail = (res, code, message) => res.status(code).json({ error: { message } });
  const qstr = (v) => (typeof v === "string" ? v : "");
  const round = (v) => Math.round((v || 0) * 100) / 100;
  let version = 0;

  // everyone the state pays, by key
  let memo = null;
  function payees() {
    if (memo && Date.now() - memo.at < 5000) return memo.map;
    const mark = (() => { try { return db.prepare("SELECT (SELECT MAX(fetched_at) FROM tn_contract) || '|' || (SELECT MAX(fetched_at) FROM tn_incentive) m").get().m; } catch { return "none"; } })()
      + (() => { try { const r = db.prepare("SELECT MAX(fetched_at) m, COUNT(*) n FROM tn_payment").get(); return `|${r.m}|${r.n}`; } catch { return ""; } })();
    if (memo?.mark === mark) { memo.at = Date.now(); return memo.map; }
    const map = new Map();
    const at = (name) => { const k = orgKey(name); return k ? map.get(k) || map.set(k, { key: k, name, public: isPublic(name), contracts: 0, contractTotal: 0, incentives: 0, incentiveTotal: 0, events: [], paid: 0, paidBy: {} }).get(k) : null; };
    try {
      for (const r of db.prepare("SELECT supplier, contract, descr, begin, expire, amount FROM tn_contract").all()) { const p = at(r.supplier); if (!p) continue; p.contracts++; p.contractTotal += r.amount || 0; if (r.begin) p.events.push({ date: r.begin, what: "contract", ref: r.contract, text: r.descr || "", amount: r.amount }); }
      for (const r of db.prepare("SELECT company, county, landed, total, status FROM tn_incentive").all()) { const p = at(r.company); if (!p) continue; p.incentives++; p.incentiveTotal += r.total || 0; if (r.landed) p.events.push({ date: r.landed, what: "grant", ref: r.county, text: `${r.county} County`, amount: r.total }); }
    } catch { /* neither list has been read yet */ }
    // what the state checkbook says each was paid, by fiscal year
    try { for (const r of db.prepare("SELECT okey, MAX(vendor) name, fy, SUM(amount) amount FROM tn_payment WHERE okey != '' GROUP BY okey, fy").all()) { const p = map.get(r.okey) || at(r.name); if (!p) continue; p.paid += r.amount; p.paidBy[r.fy] = (p.paidBy[r.fy] || 0) + r.amount; } } catch { /* the checkbook has not been read yet */ }
    for (const p of map.values()) p.events.sort((a, b) => a.date.localeCompare(b.date));
    memo = { mark, map, at: Date.now() };
    return map;
  }
  // What a person decided: names approved as a company, and pairs ruled out
  let linkMemo = null;
  function links() {
    if (linkMemo?.version === version) return linkMemo;
    const same = new Map(), no = new Set();
    for (const r of db.prepare("SELECT org_key o, payee_key p, decision d FROM org_link").all()) { if (r.d === "same") (same.get(r.o) || same.set(r.o, []).get(r.o)).push(r.p); else no.add(`${r.o}\u0001${r.p}`); }
    return (linkMemo = { version, same, no });
  }
  // The state lists one company under several names ("AT&T" and "BellSouth Telecommunications"). Approving
  // both for the same donor name joins them: their contracts are one company's, and gifts count once.
  let companyMemo = null;
  function companies() {
    const map = payees(), tag = `${memo.mark}|${version}`;
    if (companyMemo?.tag === tag) return companyMemo.of;
    const l = links(), parent = new Map();
    const root = (k) => { while (parent.has(k)) k = parent.get(k); return k; };
    for (const [org, list] of l.same) {
      const all = [...(map.has(org) && !l.no.has(`${org}\u0001${org}`) ? [org] : []), ...list.filter((p) => map.has(p))];
      for (const p of all.slice(1)) { const x = root(all[0]), y = root(p); if (x !== y) parent.set(y, x); }
    }
    const groups = new Map(), of = new Map();
    for (const p of map.values()) { const r = root(p.key); (groups.get(r) || groups.set(r, []).get(r)).push(p); }
    const money = (p) => p.contractTotal + p.incentiveTotal;
    for (const list of groups.values()) {
      const sorted = list.length > 1 ? [...list].sort((a, b) => money(b) - money(a)) : list, c = list.length === 1 ? { ...list[0], names: [list[0].name], keys: [list[0].key] } : {
        key: sorted[0].key, name: sorted[0].name, public: sorted[0].public, names: sorted.map((p) => p.name), keys: sorted.map((p) => p.key),
        contracts: list.reduce((a, p) => a + p.contracts, 0), contractTotal: list.reduce((a, p) => a + p.contractTotal, 0), incentives: list.reduce((a, p) => a + p.incentives, 0), incentiveTotal: list.reduce((a, p) => a + p.incentiveTotal, 0),
        paid: list.reduce((a, p) => a + p.paid, 0), paidBy: list.reduce((a, p) => { for (const [fy, v] of Object.entries(p.paidBy)) a[fy] = (a[fy] || 0) + v; return a; }, {}),
        events: list.flatMap((p) => p.events).sort((a, b) => a.date.localeCompare(b.date)) };
      for (const p of list) of.set(p.key, c);
    }
    companyMemo = { tag, of };
    return of;
  }
  function payeeOf(okey) {
    if (!okey) return null;
    const l = links(), of = companies();
    for (const p of l.same.get(okey) || []) if (of.has(p)) return of.get(p);
    return l.no.has(`${okey}\u0001${okey}`) ? null : of.get(okey) || null;
  }
  // the company behind one donor: { key, name, how: "self" | "staff" }. Used for the flags elsewhere.
  function paidFor({ name, employer, org }) {
    const map = payees(), o = donorOrg(org ? name : employer, (k) => map.has(k));
    const p = payeeOf(o.key);
    return p ? { key: p.key, name: p.name, how: org ? "self" : "staff", public: p.public, contracts: p.contracts, incentives: p.incentives } : null;
  }
  const oneWord = (p) => orgWords(p.name).length === 1;

  // the gifts of every matched company, worked out once per index build and set of decisions
  let giftMemo = null;
  function matched() {
    const ix = names.handle();
    if (!ix) return null;
    payees();
    const tag = `${names.state.builtAt}|${version}|${memo.mark}`;
    if (giftMemo?.tag === tag) return giftMemo.map;
    const map = new Map();
    for (const o of ix.prepare("SELECT * FROM org").all()) {
      const p = payeeOf(o.okey);
      if (!p) continue;
      const m = map.get(p.key) || map.set(p.key, { p, orgs: [], gifts: [] }).get(p.key);
      m.orgs.push({ key: o.okey, name: o.name, selfN: o.self_n, selfTotal: o.self_total, staffN: o.staff_n, staffTotal: o.staff_total, staff: o.staff, pacN: o.pac_n || 0, pacTotal: o.pac_total || 0, approved: links().same.has(o.okey) });
    }
    const q = ix.prepare("SELECT rowid id, rid, date, amount, dk, name, self, employer, 0 pac FROM gift WHERE okey = ?"), qp = ix.prepare("SELECT -rowid id, rid, date, amount, dk, name, self, employer, 1 pac FROM pgift WHERE okey = ?");
    for (const m of map.values()) {
      for (const o of m.orgs) { m.gifts.push(...q.all(o.key)); if (o.pacN) m.gifts.push(...qp.all(o.key)); }
      for (const g of m.gifts) g.near = nearest(g.date, m.p.events);
    }
    giftMemo = { tag, map };
    return map;
  }
  // the contract start or grant closest in time to a gift; days > 0 = the gift came first
  function nearest(date, events) {
    if (!date || !events.length) return null;
    let best = null;
    for (const e of events) { const d = daysBetween(date, e.date); if (!best || Math.abs(d) < Math.abs(best.days)) best = { ...e, days: d }; }
    return best;
  }
  const officeOf = () => new Map(db.prepare("SELECT tn_id, MAX(year) y, name, office, district, party FROM tn_entity WHERE kind = 'candidate' GROUP BY tn_id").all().map((r) => [r.tn_id, r]));
  const OFFICES = { governor: /^Governor/i, senate: /^Senate/i, house: /^House/i };

  // an election cycle is two calendar years, named by the even one; "to" keeps gifts to candidates or to politicians' PACs and parties
  const cycleOf = (date) => { const y = Number(String(date || "").slice(0, 4)); return y ? String(y + (y % 2)) : ""; };
  const filters = (req) => ({ who: ["self", "staff"].includes(req.query.who) ? req.query.who : "", office: OFFICES[req.query.office] ? req.query.office : "", days: Math.min(365, Math.max(7, Number(req.query.days) || 90)), near: req.query.near === "1",
    cycle: /^\d{4}$/.test(qstr(req.query.cycle)) ? req.query.cycle : "", to: ["cand", "pac"].includes(req.query.to) ? req.query.to : "" });
  function pick(gifts, f, offices) {
    return gifts.filter((g) => (!f.who || Boolean(g.self) === (f.who === "self")) && (!f.office || OFFICES[f.office].test(offices.get(g.rid)?.office || "")) && (!f.near || (g.near && Math.abs(g.near.days) <= f.days))
      && (!f.cycle || cycleOf(g.date) === f.cycle) && (!f.to || Boolean(g.pac) === (f.to === "pac")));
  }
  // what the checkbook shows a company was paid: in the two fiscal years that end in a cycle, or in every year read
  const paidIn = (p, cycle) => round(cycle ? (p.paidBy[Number(cycle) - 1] || 0) + (p.paidBy[cycle] || 0) : p.paid);
  let cyclesMemo = null;
  const cyclesOf = (map) => { const tag = giftMemo?.tag; if (cyclesMemo?.tag !== tag) { const set = new Set(), top = new Date().getFullYear() + 2; for (const m of map.values()) for (const g of m.gifts) { const c = cycleOf(g.date); if (c && Number(c) <= top) set.add(c); } cyclesMemo = { tag, list: [...set].sort().reverse() }; } return cyclesMemo.list; };
  const sum = (l) => round(l.reduce((a, g) => a + g.amount, 0));

  app.get("/api/tn/paid", async (req, res) => {
    const map = matched();
    if (!map) return fail(res, 503, "The index of state gifts is being built. Try again in a minute.");
    const f = filters(req), q = qstr(req.query.q).toUpperCase().trim(), pub = req.query.public === "1", sort = qstr(req.query.sort) || "given", offices = officeOf(), min = Math.max(0, Number(req.query.min) || 0);
    const lob = await lobbyIndex().catch(() => ({ employers: new Map() }));
    const lobKeys = new Set([...(lob.employers?.values() || [])].map((e) => orgKey(e.name)));
    const rows = [];
    for (const { p, orgs, gifts } of map.values()) {
      if (p.public !== pub || (min && Math.max(p.contractTotal + p.incentiveTotal, p.paid) < min)) continue; // `min`: leave out names the state pays only a little
      if (q && !p.name.toUpperCase().includes(q) && !orgs.some((o) => o.name.toUpperCase().includes(q))) continue;
      const list = pick(gifts, f, offices);
      if (!list.length) continue;
      const close = list.filter((g) => g.near && Math.abs(g.near.days) <= f.days);
      rows.push({ key: p.key, name: p.name, names: p.names, contracts: p.contracts, contractTotal: round(p.contractTotal), incentives: p.incentives, incentiveTotal: round(p.incentiveTotal),
        paid: paidIn(p, f.cycle), toPacs: sum(list.filter((g) => g.pac)),
        given: sum(list), gifts: list.length, self: sum(list.filter((g) => g.self)), staff: sum(list.filter((g) => !g.self)), people: new Set(list.filter((g) => !g.self).map((g) => g.dk)).size,
        near: sum(close), nearGifts: close.length, recipients: new Set(list.map((g) => g.rid)).size, last: list.reduce((a, g) => (g.date > a ? g.date : a), ""),
        lobbies: p.keys.some((k) => lobKeys.has(k)) || orgs.some((o) => lobKeys.has(o.key)), oneWord: oneWord(p) && !orgs.every((o) => o.approved), approved: orgs.filter((o) => o.approved).length });
    }
    const by = { given: (a, b) => b.given - a.given, near: (a, b) => b.near - a.near || b.given - a.given, state: (a, b) => b.contractTotal + b.incentiveTotal - a.contractTotal - a.incentiveTotal, paid: (a, b) => b.paid - a.paid || b.given - a.given, name: (a, b) => a.name.localeCompare(b.name), last: (a, b) => b.last.localeCompare(a.last) };
    rows.sort(by[sort] || by.given);
    const at = Math.max(0, Number(req.query.offset) || 0);
    res.json({ days: f.days, total: rows.length, totals: { given: round(rows.reduce((a, r) => a + r.given, 0)), self: round(rows.reduce((a, r) => a + r.self, 0)), staff: round(rows.reduce((a, r) => a + r.staff, 0)), near: round(rows.reduce((a, r) => a + r.near, 0)), nearGifts: rows.reduce((a, r) => a + r.nearGifts, 0), toPacs: round(rows.reduce((a, r) => a + r.toPacs, 0)), paid: round(rows.reduce((a, r) => a + r.paid, 0)) },
      cycle: f.cycle, cycles: cyclesOf(map), paidYears: f.cycle ? [Number(f.cycle) - 1, Number(f.cycle)] : null,
      rows: rows.slice(at, at + 100), offset: at, payees: new Set([...companies().values()].filter((p) => p.public === pub)).size, toCheck: suggestions().length });
  });

  app.get("/api/tn/paid/company", (req, res) => {
    const map = matched();
    if (!map) return fail(res, 503, "The index of state gifts is being built. Try again in a minute.");
    const p = companies().get(qstr(req.query.key)), key = p?.key;
    if (!p) return fail(res, 404, "That name is not on the state's contract or incentive lists.");
    const m = map.get(key) || { orgs: [], gifts: [] }, f = filters(req), offices = officeOf(), list = pick(m.gifts, f, offices);
    const tally = (keyOf, of) => { const t = new Map(); for (const g of list) { const k = keyOf(g); if (!k) continue; const x = t.get(k) || t.set(k, { ...of(g), total: 0, gifts: 0, near: 0 }).get(k); x.total += g.amount; x.gifts++; if (g.near && Math.abs(g.near.days) <= f.days) x.near += g.amount; } return [...t.values()].map((x) => ({ ...x, total: round(x.total), near: round(x.near) })).sort((a, b) => b.total - a.total); };
    const ix = names.handle(), pacName = ix?.prepare("SELECT name FROM who WHERE src = 'tn' AND id = ?");
    const who = (rid) => { const e = offices.get(rid); return e ? { rid, recipient: e.name, office: e.office || "", district: e.district || "", party: e.party || "" } : { rid, recipient: pacName?.get(rid)?.name || rid, office: "PAC, party or caucus", district: "", party: "" }; };
    res.json({ key, name: p.name, names: p.names, public: p.public, days: f.days, oneWord: oneWord(p),
      contracts: db.prepare("SELECT contract, supplier, type, descr, begin, expire, amount FROM tn_contract").all().filter((r) => p.keys.includes(orgKey(r.supplier))).sort((a, b) => String(b.begin).localeCompare(String(a.begin))).slice(0, 200),
      incentives: db.prepare("SELECT company, county, landed, capital, jobs_new jn, total, status FROM tn_incentive").all().filter((r) => p.keys.includes(orgKey(r.company))).sort((a, b) => String(b.landed).localeCompare(String(a.landed))),
      contractTotal: round(p.contractTotal), incentiveTotal: round(p.incentiveTotal), paid: round(p.paid), paidBy: Object.entries(p.paidBy).map(([fy, amount]) => ({ fy: Number(fy), amount: round(amount) })).sort((a, b) => b.fy - a.fy), cycle: f.cycle, toPacs: sum(list.filter((g) => g.pac)),
      orgs: m.orgs.sort((a, b) => b.selfTotal + b.staffTotal - a.selfTotal - a.staffTotal),
      given: sum(list), gifts: list.length, near: sum(list.filter((g) => g.near && Math.abs(g.near.days) <= f.days)),
      recipients: tally((g) => g.rid, (g) => who(g.rid)).slice(0, 100), donors: tally((g) => (g.self ? `O|${g.name}` : g.dk), (g) => ({ name: tidy(g.name), dk: g.dk, self: Boolean(g.self), employer: g.employer })).slice(0, 100),
      list: [...list].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 400).map((g) => ({ date: g.date, amount: g.amount, name: tidy(g.name), dk: g.dk, self: Boolean(g.self), pac: Boolean(g.pac), ...who(g.rid), near: g.near && Math.abs(g.near.days) <= f.days ? g.near : null })) });
  });

  // ---- names that may be the same company, for a person to settle ----
  function suggestions() {
    const ix = names.handle();
    if (!ix) return [];
    const l = links(), of = companies(), out = new Map();
    for (const r of ix.prepare("SELECT s.okey, s.payee, s.shared, s.same, o.name, o.self_total st, o.self_n sn, o.staff_total et, o.staff FROM orgsug s JOIN org o ON o.okey = s.okey ORDER BY s.same DESC, s.shared DESC").all()) {
      const p = of.get(r.payee), now = payeeOf(r.okey);
      // settled already, or joined to a company and this one is no more than a similar beginning
      if (!p || now === p || l.no.has(`${r.okey}\u0001${r.payee}`) || (now && !r.same)) continue;
      const x = out.get(r.okey) || out.set(r.okey, { key: r.okey, name: r.name, self: r.st, gifts: r.sn, staff: r.et, people: r.staff, total: round(r.st + r.et), same: !!r.same, already: now?.name || null, matches: [] }).get(r.okey);
      x.matches.push({ key: r.payee, name: payees().get(r.payee).name, shared: r.shared, same: !!r.same, contracts: p.contracts, contractTotal: round(p.contractTotal), incentives: p.incentives, incentiveTotal: round(p.incentiveTotal) });
    }
    return [...out.values()].sort((a, b) => b.total - a.total);
  }
  app.get("/api/tn/paid/names", (req, res) => {
    const q = qstr(req.query.q).toUpperCase().trim(), at = Math.max(0, Number(req.query.offset) || 0);
    const level = qstr(req.query.level), every = suggestions(), all = every.filter((s) => (!level || s.same === (level === "same")) && (!q || s.name.toUpperCase().includes(q) || s.matches.some((m) => m.name.toUpperCase().includes(q))));
    res.json({ total: all.length, counts: { same: every.filter((s) => s.same).length, start: every.filter((s) => !s.same).length }, amount: round(all.reduce((a, s) => a + s.total, 0)), items: all.slice(at, at + 40), offset: at,
      decided: db.prepare("SELECT org_key org, payee_key payee, decision, decided_at at, org_name orgName, payee_name payeeName FROM org_link ORDER BY decided_at DESC LIMIT 300").all() });
  });
  // look either side up by words, to join two names nothing connects ("AT&T" and "BellSouth")
  app.get("/api/tn/paid/find", (req, res) => {
    const ix = names.handle(), q = qstr(req.query.q).toUpperCase().trim();
    if (q.length < 2) return res.json({ orgs: [], payees: [] });
    const like = `%${q.replace(/[%_]/g, "")}%`;
    res.json({ orgs: ix ? ix.prepare("SELECT okey key, name, self_total self, staff_total staff, staff people FROM org WHERE UPPER(name) LIKE ? ORDER BY self_total + staff_total DESC LIMIT 12").all(like) : [],
      payees: [...payees().values()].filter((p) => p.name.toUpperCase().includes(q)).sort((a, b) => b.contractTotal + b.incentiveTotal - a.contractTotal - a.incentiveTotal).slice(0, 12).map((p) => ({ key: p.key, name: p.name, contracts: p.contracts, contractTotal: round(p.contractTotal), incentives: p.incentives })) });
  });
  app.post("/api/tn/paid/link", (req, res) => {
    const org = qstr(req.body?.org), payee = qstr(req.body?.payee), decision = qstr(req.body?.decision), ix = names.handle();
    if (!["same", "different", "undo"].includes(decision)) return fail(res, 400, "decision must be same, different or undo.");
    if (decision === "undo") { const r = db.prepare("DELETE FROM org_link WHERE org_key = ? AND payee_key = ?").run(org, payee); version++; return res.json({ undone: Number(r.changes) }); }
    const o = ix?.prepare("SELECT name FROM org WHERE okey = ?").get(org), p = payees().get(payee);
    if (!o || !p) return fail(res, 404, "One of those names is no longer on file.");
    db.prepare("INSERT OR REPLACE INTO org_link VALUES (?, ?, ?, ?, ?, ?)").run(org, payee, decision, Date.now(), o.name, p.name);
    version++;
    res.json({ ok: true, org: o.name, payee: p.name, decision });
  });

  return { paidFor, payeeOf, payees, tag: () => { payees(); return `${names.state.builtAt}|${version}|${memo.mark}`; } };
}
