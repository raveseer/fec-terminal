// Follow the money: totals by industry, PAC and caucus money traced to its sources, what campaigns
// spent, outside spending in federal races, ActBlue and WinRed gifts, and lobbyists who gave.
//
// buildFlows() runs in the name index's own process (server/names-build.js) and writes tables there, so
// nothing here adds up the ledger while someone waits. Periods are two-year election cycles named by the
// even year, as the FEC names them.
import { INDUSTRIES, NO_JOB, NOT_GIVEN, SELF, UNSORTED, sortGift, ofOrg, industryKey } from "./industry.js";
import { tidy, orgKey, pacBases } from "./paid.js";
import { parseDonorName } from "./identity.js";
import { countyOfZip, placeAsked, splitByPlace, zipsOf } from "./zipplace.js";

const POL = "Politicians, parties and caucuses";
// money into a federal campaign that is not a gift from a company or PAC
const JOINT = "Joint fundraising committees", OWN = "The candidate’s own money", INCOME = "Interest, refunds and other income", NOT_GIFTS = [JOINT, OWN, INCOME];
const CONDUIT = /^(ACTBLUE|ACT BLUE|WINRED|ANEDOT|DEMOCRACY ENGINE)\b/i;
export const cycleOf = (date, fallback) => { const y = Number(String(date || "").slice(0, 4)); if (y >= 1990 && y <= new Date().getFullYear() + 1) return String(y + (y % 2)); const f = Number(fallback); return f >= 1990 && f < 2100 ? String(f + (f % 2)) : ""; };

// ---- what a payment was for ----
export const SPENDING = ["Ads and media", "Mail, printing and signs", "Digital, phone and text", "Consultants and polling", "Fundraising", "Staff and workers", "Travel, food and events", "Office, fees and software", "Legal and accounting", "Gifts to campaigns and groups", "Transfers, refunds and loans", "Other or not described"];
const R = (s) => new RegExp(s, "i");
const PURPOSE = [
  ["Transfers, refunds and loans", R("refund|reimburs.*loan|loan (re)?pay|repay|\\btransfer|void|stop pay|return(ed)? (contrib|check)|credit card pay(ment|off)|payment (on|to) credit card|^credit card$|reverse drawing|non.{0,2}tn|non.{0,3}tenn|interest on loan")],
  ["Gifts to campaigns and groups", R("contribution|\\bdonation|\\bdonat|sponsor|charit|\\bdues\\b|member(ship)? (fee|dues)|annual goal|candidate support|\\bpac\\b.*support|in.?kind|scholarship")],
  ["Digital, phone and text", R("tele.?(town|market|phone town)|robo.?call|digital|online|web ?site|web (design|host|ad)|internet|facebook|google ads?|social media|texting|text messag|\\bsms\\b|e-?mail|peer.to.peer")],
  ["Legal and accounting", R("legal|attorney|account(ing|ant)|\\bcpa\\b|compliance|treasurer|book ?keep|audit|\\btax(es)? prep|report(ing)? (prep|fee)|\\bfec\\b")],
  ["Fundraising", R("fund ?rais|financ(e|ial) (consult|director|serv)|\\bfinance\\b|donor (list|pros)|event ticket")],
  ["Mail, printing and signs", R("\\bmail(er|ers|ing|ings|out|house)?\\b|postage|postal|stamps?\\b|print|\\bsigns?\\b|signage|banner|billboard|brochure|palm ?card|push ?card|door ?hang|flyer|literature|stationery|envelope|t.?shirt|apparel|button|sticker|yard|graphic|promotional|merchandise|campaign material|shirts?\\b|(christmas|holiday|greeting) cards?")],
  ["Ads and media", R("\\bads?\\b|advert|med(ia|a|is)\\b|media|marketing|television|\\btv\\b|radio|cable|broadcast|video|photo|newspaper|film|commercial|production|air ?time|spots?\\b|publicity")],
  ["Consultants and polling", R("consult|strateg|poll(ing|s)?\\b|research|survey|voter (data|file|list|contact)|data\\b|database|list (acq|rent|purch)|retainer|campaign manage|management|communications|public relations|advis(e|or)")],
  ["Staff and workers", R("payroll|salar(y|ies)|wages?|\\bstaff|worker|labor|canvass|phone ?bank|gotv|field (work|organ|director)|intern\\b|stipend|employee|contract (serv|labor)|door.?(to|knock)|poll ?watch|withholding|benefits?\\b|health insurance|campaign (work|serv)|compensation|bonus|door program|\\bmanager\\b")],
  ["Travel, food and events", R("travel|mile(age|s)|\\bgas(oline)?\\b|fuel|airfare|air (fare|travel)|flight|charter|hotel|lodging|\\bmeals?\\b|food|lunch|dinner|breakfast|beverage|cater|restaurant|event|venue|reception|meeting|conference|registration|parking|rental car|car rental|uber|taxi|flowers|gifts?\\b|decorat|party\\b|tickets?|refreshment|entertain|parade|fair\\b|booth|hospitality|vehicle|truck|lease car|\\bauto\\b|rental of facilit")],
  ["Office, fees and software", R("office|rent\\b|utilit|phone|telephone|cell|software|subscri|bank|\\bfees?\\b|processing|service charge|suppl(y|ies)|comput|equipment|furniture|insurance|storage|p\\.?o\\.? box|shipping|internet service|licens|credit card|merchant|technology|administrat|overhead|repair|security|cleaning|\\btax(es)?\\b|caging|escrow")],
  ["Gifts to campaigns and groups", R("support\\b|\\bgift|memorial|church|foundation|booster|school|\\b(state|us) (house|senate)|\\bprimary\\b|general election")],
];
export function purposeOf(purpose, payee = "") {
  const p = String(purpose || "").trim();
  if (/^(winred|actblue|anedot|stripe|paypal|square|piryx|raise ?the ?money)/i.test(payee) && !/contribution/i.test(p)) return "Office, fees and software";
  for (const [cat, re] of PURPOSE) if (re.test(p)) return cat;
  return "Other or not described";
}

// ---- which PACs are politicians' own ----
const surname = (s) => String(s || "").toUpperCase().replace(/[^A-Z' -]/g, "").trim();
const sameFirst = (a, b) => !!a && !!b && (a === b || (Math.min(a.length, b.length) >= 3 && (a.startsWith(b) || b.startsWith(a))));
const PARTY = /\bcaucus\b|\b(democratic|republican|libertarian|green) party\b|legislative (campaign|democrats|republicans)|\b(county|co\.?|tn|tennessee|state|young|women) (gop|democrats?|republicans?)\b|(republican|democratic) (women|executive|national|senatorial|legislative|state)|\brslc\b|\bdlcc\b/i;
export function pacKinds(pacs, candidates) {
  const byLast = new Map();
  for (const c of candidates) { const p = parseDonorName(c.name); if (p.person) (byLast.get(surname(p.last)) || byLast.set(surname(p.last), []).get(surname(p.last))).push({ ...c, first: surname(p.first || p.given).split(" ")[0] }); }
  const out = new Map();
  for (const p of pacs) {
    const name = tidy(p.name), sorted = ofOrg(name);
    if (PARTY.test(name)) { out.set(p.id, { kind: "party" }); continue; }
    let who = null;
    // its officers include someone who has run, and the name does not point to a trade
    for (const o of String(p.officers || "").split(/,|;| and /i)) { const t = surname(o).split(/\s+/).filter((w) => !/^(JR|SR|II|III|IV|DR|MR|MRS|MS)$/.test(w)); if (t.length < 2) continue; const c = (byLast.get(t[t.length - 1]) || []).find((x) => sameFirst(x.first, t[0])); if (c && (sorted === UNSORTED || sorted === POL || name.toUpperCase().includes(t[t.length - 1]))) { who = c; break; } }
    // or it is called after one: "HAILE PAC"
    if (!who && sorted === UNSORTED) { const w = (pacBases(p.name).at(-1) || []).filter((x) => !/^(VICTORY|LEADERSHIP|TEAM|TENNESSEE|FUND|FRIENDS|FOR|OF)$/.test(x)), c = w.length && byLast.get(w[w.length - 1]); if (c && new Set(c.map((x) => x.first)).size === 1 && (w.length === 1 || sameFirst(c[0].first, w[0]))) who = c[0]; }
    out.set(p.id, who ? { kind: "politician", who: who.name, whoId: who.id } : sorted === POL ? { kind: "party" } : sorted === UNSORTED ? { kind: "unsorted" } : { kind: "interest", ind: sorted });
  }
  return out;
}

// ---- donor → PAC → candidate, in three columns ----
// A PAC's money is pooled, so every dollar it gave is split among the people who filled it by their share.
// Because each dollar is split the same way, the two halves can be drawn apart: donor → PAC is the donor's
// share of what the PAC gave, PAC → candidate is what the candidate reported. The first is an estimate.
//   gifts [{ pac, name, kind, own, rid, to, office, cyc, total }]   sharesOf(pac, cyc) → Map(key → { name, share, … })
//   src(key, source) keeps only some donors: the PACs and candidates are then cut down to those donors' share
export const P_OWN = "~own", P_NONE = "~none", P_OTHER = "~other";
//   scale(key, source) → the part of a donor's share to keep, from 0 to 1 (the part given from the counties picked)
export function tiers(gifts, sharesOf, { src = null, scale = null, nSrc = 10, nPac = 8, nTo = 10 } = {}) {
  const pots = new Map(), S = new Map(), P = new Map(), T = new Map(), sp = new Map(), pr = new Map(), round = (v) => Math.round(v * 100) / 100;
  const bump = (m, k, x, t) => { const g = m.get(k) || m.set(k, { ...x, total: 0 }).get(k); g.total += t; };
  for (const g of gifts) { const k = `${g.pac}|${g.cyc}`, b = pots.get(k) || pots.set(k, { g, total: 0, to: new Map() }).get(k); b.total += g.total; const t = b.to.get(g.rid) || b.to.set(g.rid, { g, total: 0 }).get(g.rid); t.total += g.total; }
  for (const { g, total, to } of pots.values()) {
    const sh = g.own ? null : sharesOf(g.pac, g.cyc);
    let parts = g.own ? [[P_OWN, { name: "Company and trade PACs’ own money", plain: true }, 1]] : !sh || !sh.size ? [[P_NONE, { name: "Not traced: PAC reports not read", plain: true }, 1]] : [...sh].map(([k, x]) => [k, x, x.share]);
    if (src) parts = parts.filter(([k, x]) => !x.plain && src(k, x));
    if (scale) parts = parts.filter(([, x]) => !x.plain).map(([k, x, s]) => [k, x, s * scale(k, x)]).filter((p) => p[2] > 0);
    const f = parts.reduce((a, p) => a + p[2], 0);
    if (!(f > 0)) continue;
    bump(P, g.pac, { id: g.pac, name: g.name, kind: g.kind }, total * f);
    for (const [rid, t] of to) { bump(T, rid, { id: rid, name: t.g.to, office: t.g.office }, t.total * f); bump(pr, `${g.pac}|${rid}`, { p: g.pac, r: rid }, t.total * f); }
    for (const [k, x, s] of parts) { bump(S, k, { id: k, name: x.name, ind: x.ind, org: x.org ? 1 : 0, plain: !!x.plain }, total * s); bump(sp, `${k}|${g.pac}`, { s: k, p: g.pac }, total * s); }
  }
  // the largest of each column by name, the rest as one bar; "own money" and "not traced" always stand apart
  const shown = (m, n, rest) => {
    const l = [...m.values()].sort((a, b) => Number(!!a.plain) - Number(!!b.plain) || b.total - a.total), real = l.filter((x) => !x.plain), keep = [...real.slice(0, n), ...l.filter((x) => x.plain)], more = real.slice(n), at = new Map(keep.map((x) => [x.id, x.id]));
    for (const x of more) at.set(x.id, P_OTHER);
    return { list: [...keep, ...(more.length ? [{ id: P_OTHER, name: rest(more.length), plain: true, other: more.length, total: more.reduce((a, x) => a + x.total, 0) }] : [])].map((x) => ({ ...x, total: round(x.total) })), at, n: real.length };
  };
  const many = (n, one, more) => `${new Intl.NumberFormat("en-US").format(n)} ${n === 1 ? one : more}`;
  const a = shown(S, nSrc, (n) => many(n, "other donor", "other donors")), b = shown(P, nPac, (n) => many(n, "other PAC", "other PACs")), c = shown(T, nTo, (n) => many(n, "other candidate", "other candidates"));
  const join = (m, fa, A, fb, B) => { const out = new Map(); for (const l of m.values()) bump(out, `${A.at.get(l[fa])}|${B.at.get(l[fb])}`, { [fa]: A.at.get(l[fa]), [fb]: B.at.get(l[fb]) }, l.total); return [...out.values()].map((l) => ({ ...l, total: round(l.total) })).filter((l) => l.total > 0); };
  return { total: round([...P.values()].reduce((s, x) => s + x.total, 0)), sources: a.list, pacs: b.list, to: c.list, sp: join(sp, "s", a, "p", b), pr: join(pr, "p", b, "r", c), counts: { sources: a.n, pacs: b.n, to: c.n } };
}

export function buildFlows(src, out, has) {
  out.exec(`
    CREATE TABLE ind (src TEXT, rid TEXT, cyc TEXT, key TEXT, name TEXT, org INTEGER, ind TEXT, total REAL, n INTEGER, donors INTEGER, co TEXT);
    CREATE TABLE pac (id TEXT PRIMARY KEY, name TEXT, kind TEXT, ind TEXT, who TEXT, who_id TEXT, got REAL, gifts INTEGER, gave REAL, given INTEGER, last TEXT) WITHOUT ROWID;
    CREATE TABLE pin (pac TEXT, cyc TEXT, dk TEXT, name TEXT, key TEXT, org INTEGER, ind TEXT, via TEXT, total REAL, n INTEGER, co TEXT);
    CREATE TABLE pout (pac TEXT, rid TEXT, cyc TEXT, total REAL, n INTEGER, last TEXT);
    CREATE TABLE who (src TEXT, id TEXT, name TEXT, office TEXT, district TEXT, party TEXT, camp INTEGER, PRIMARY KEY (src, id)) WITHOUT ROWID;
    CREATE TABLE pay (src TEXT, fid TEXT, cyc TEXT, date TEXT, amount REAL, pkey TEXT, payee TEXT, purpose TEXT, cat TEXT, camp INTEGER);
    CREATE TABLE lob (lid TEXT, dk TEXT, lname TEXT, lcity TEXT, name TEXT, city TEXT, zip TEXT, employer TEXT, occupation TEXT, total REAL, n INTEGER, first TEXT, last TEXT, rivals INTEGER, job INTEGER, same_zip INTEGER, same_city INTEGER);`);
  const counts = { industries: 0, pacs: 0, payments: 0, lobbyists: 0 };
  if (!has.has("tn_entity")) return counts;
  const round = (v) => Math.round(v * 100) / 100;
  // the giver's county, by the ZIP code on the gift (server/zipplace.js): "" when it cannot be told, "~out" outside Tennessee
  const zc = (() => { try { return has.has("settings") ? JSON.parse(src.prepare("SELECT value FROM settings WHERE key = 'tnZipCounty'").get()?.value || "{}") : {}; } catch { return {}; } })();
  const coOf = (zip) => countyOfZip(zc, zip);
  const ents = src.prepare("SELECT tn_id id, kind, name, office, district, party, officers, MAX(year) year FROM tn_entity GROUP BY tn_id").all();
  const kindOf = new Map(ents.map((e) => [e.id, e.kind])), cands = ents.filter((e) => e.kind === "candidate"), pacs = ents.filter((e) => e.kind === "pac");
  const kinds = pacKinds(pacs, cands), putWho = out.prepare("INSERT OR REPLACE INTO who VALUES (?, ?, ?, ?, ?, ?, ?)");
  for (const e of ents) putWho.run("tn", e.id, tidy(e.name), e.kind === "pac" ? "PAC" : e.office, e.district, e.party, e.kind === "candidate" ? 1 : 0);
  // a donor's name → the state PAC it is: the whole name first, then the name without the PAC words if only one fits
  const exact = new Map(), base = new Map();
  for (const p of pacs) { const k = orgKey(p.name), b = industryKey(p.name); if (k) exact.set(k, p.id); if (b) base.set(b, base.has(b) && base.get(b) !== p.id ? null : p.id); }
  const memo = new Map();
  const sort = (r) => { // the same employer or organization is sorted once
    const k = /,/.test(r.nm || "") ? `${r.nm.includes("PAC") || /INC|LLC/.test(r.nm) ? r.nm : ""}|${r.employer}|${r.occupation}|${r.t}` : `${r.nm}|${r.t}`;
    let g = memo.get(k);
    if (!g) { g = sortGift(r); if (g.org) { const id = exact.get(orgKey(r.nm)) || (pacBases(r.nm).length ? base.get(g.key) : null) || null; const kd = id && kinds.get(id); g = { ...g, via: id, ind: kd && (kd.kind === "politician" || kd.kind === "party") ? POL : g.ind }; } memo.set(k, g); }
    return g;
  };
  const inds = new Map(), pin = new Map(), pout = new Map();
  const addInd = (s, r, g, cyc) => {
    const name = g.org ? tidy(r.nm) : tidy(r.employer || ""), none = (!g.org && [NO_JOB, NOT_GIVEN, SELF].includes(g.ind)) || g.ind === OWN, co = coOf(r.zip), k = `${s}|${r.rid}|${cyc}|${none ? "" : g.key}|${g.org ? 1 : 0}|${g.ind}|${co}`;
    const x = inds.get(k) || inds.set(k, { t: r.t, s, rid: r.rid, cyc, key: none ? "" : g.key, name: none ? "" : name, org: g.org ? 1 : 0, ind: g.ind, co, total: 0, n: 0, who: new Set() }).get(k);
    x.total += r.amount; x.n++; x.who.add(r.dk);
  };
  for (const r of src.prepare("SELECT recipient_id rid, date, cycle, amount, donor_key dk, donor_name nm, employer, occupation, entity_type t, zip FROM contributions WHERE source = 'tn' AND kind = 'contribution' AND memo = 0").iterate()) {
    const g = sort(r), cyc = cycleOf(r.date, r.cycle), to = kindOf.get(r.rid);
    if (to === "candidate") addInd("tn", r, g, cyc);
    else if (to === "pac") {
      const co = coOf(r.zip), k = `${r.rid}|${cyc}|${g.org ? g.key || r.dk : r.dk}|${co}`;
      const x = pin.get(k) || pin.set(k, { pac: r.rid, cyc, dk: r.dk, name: tidy(r.nm), key: g.key, org: g.org ? 1 : 0, ind: g.ind, via: g.via && g.via !== r.rid ? g.via : null, co, total: 0, n: 0 }).get(k);
      x.total += r.amount; x.n++;
    }
    if (g.via && g.via !== r.rid && to) { const k = `${g.via}|${r.rid}|${cyc}`, x = pout.get(k) || pout.set(k, { pac: g.via, rid: r.rid, cyc, total: 0, n: 0, last: "" }).get(k); x.total += r.amount; x.n++; if (/^(19|20)\d\d-/.test(r.date || "") && r.date > x.last) x.last = r.date; }
  }
  // Tennessee's federal candidates: gifts to their own committees
  const fed = new Map();
  for (const c of src.prepare("SELECT cand_id, name, party, office, district, pcc FROM fec_candidate WHERE state = 'TN' AND pcc IS NOT NULL AND pcc != ''").all()) if (!fed.has(c.pcc)) fed.set(c.pcc, c);
  // joint committees split what they raise among several campaigns; their own reports name the donors
  const joint = new Set(src.prepare("SELECT name FROM fec_committee WHERE designation = 'J' AND name IS NOT NULL").all().map((r) => r.name));
  const fedSort = (r) => { const g = sort(r); return joint.has(r.nm) || /\bVICTORY (FUND|COMMITTEE)\b|\bJFC\b|SENATORS CLASSIC/i.test(r.nm || "") ? { ...g, org: true, ind: JOINT } : r.t === "CAN" ? { ...g, org: false, ind: OWN } : /^(PTY|CCM)$/.test(r.t || "") ? { ...g, org: true, ind: POL } : g; };
  const gifts = src.prepare("SELECT recipient_id rid, date, cycle, amount, donor_key dk, donor_name nm, employer, occupation, entity_type t, zip FROM contributions WHERE recipient_id = ? AND source = 'fec' AND kind = 'contribution' AND memo = 0");
  for (const [id, c] of fed) {
    let any = false;
    for (const r of gifts.iterate(id)) { if (CONDUIT.test(r.nm || "")) continue; any = true; addInd("fec", r, fedSort(r), String(r.cycle || "") || cycleOf(r.date)); }
    if (any) putWho.run("fec", id, tidy(c.name), c.office === "S" ? "U.S. Senate" : c.office === "H" ? "U.S. House" : c.office, c.district, c.party, 1);
  }
  const iInd = out.prepare("INSERT INTO ind VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  // a business cannot give a federal campaign more than a few thousand dollars, so a larger sum is something else
  // (judged on what the business gave the campaign in all, whichever ZIP codes its gifts carried)
  const whole = new Map(), wholeKey = (x) => `${x.s}|${x.rid}|${x.cyc}|${x.key}|${x.org}|${x.ind}`;
  for (const x of inds.values()) whole.set(wholeKey(x), (whole.get(wholeKey(x)) || 0) + x.total);
  for (const x of [...inds.values()]) if (x.s === "fec" && x.org && x.t === "ORG" && whole.get(wholeKey(x)) > 7500) x.was = x.ind;
  for (const x of inds.values()) if (x.was) x.ind = INCOME;
  for (const x of inds.values()) { iInd.run(x.s, x.rid, x.cyc, x.key, x.name, x.org, x.ind, round(x.total), x.n, x.who.size, x.co); counts.industries++; }
  const got = new Map(), gave = new Map(), tot = (m, k, t, n, last = "") => { const x = m.get(k) || m.set(k, { t: 0, n: 0, last: "" }).get(k); x.t += t; x.n += n; if (last > x.last) x.last = last; };
  const iIn = out.prepare("INSERT INTO pin VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"), iOut = out.prepare("INSERT INTO pout VALUES (?, ?, ?, ?, ?, ?)");
  for (const x of pin.values()) { iIn.run(x.pac, x.cyc, x.dk, x.name, x.key, x.org, x.ind, x.via, round(x.total), x.n, x.co); tot(got, x.pac, x.total, x.n); }
  for (const x of pout.values()) { iOut.run(x.pac, x.rid, x.cyc, round(x.total), x.n, x.last); tot(gave, x.pac, x.total, x.n, x.last); }
  const iPac = out.prepare("INSERT INTO pac VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  for (const p of pacs) { const k = kinds.get(p.id), a = got.get(p.id), b = gave.get(p.id); if (!a && !b) continue; iPac.run(p.id, tidy(p.name), k.kind, k.ind || null, k.who ? tidy(k.who) : null, k.whoId || null, round(a?.t || 0), a?.n || 0, round(b?.t || 0), b?.n || 0, b?.last || ""); counts.pacs++; }

  // payments: the state's from its reports (the purpose is only there), the FEC's from its file
  const iPay = out.prepare("INSERT INTO pay VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  const detail = src.prepare("SELECT expend_json j FROM tn_report_detail WHERE report_id = ?");
  let rep = null, items = [];
  for (const r of src.prepare("SELECT sub_id, recipient_id fid, recipient_name fname, date, cycle, amount, donor_name payee FROM contributions WHERE source = 'tn' AND kind = 'disbursement' ORDER BY sub_id").iterate()) {
    const [id, e] = r.sub_id.split(":e");
    if (id !== rep) { rep = id; try { items = JSON.parse(detail.get(id)?.j || "[]"); } catch { items = []; } }
    const purpose = tidy(items[Number(e)]?.purpose || ""), payee = tidy(r.payee);
    iPay.run("tn", r.fid, cycleOf(r.date, r.cycle), r.date || "", r.amount, orgKey(payee) || payee, payee, purpose, purposeOf(purpose, payee), kindOf.get(r.fid) === "candidate" ? 1 : 0); counts.payments++;
  }
  if (has.has("fec_spend")) {
    const names = new Map(src.prepare("SELECT cmte_id, name FROM fec_committee").all().map((c) => [c.cmte_id, c.name]));
    const linked = new Set([...fed.keys(), ...src.prepare("SELECT cmte_id FROM fec_committee WHERE cand_id IN (SELECT cand_id FROM fec_candidate WHERE state = 'TN')").all().map((r) => r.cmte_id)]), seen = new Set();
    for (const r of src.prepare("SELECT cmte_id fid, cycle, date, amount, payee, purpose FROM fec_spend WHERE memo = 0").iterate()) {
      const payee = tidy(r.payee), camp = linked.has(r.fid) ? 1 : 0;
      iPay.run("fec", r.fid, r.cycle, r.date, r.amount, orgKey(payee) || payee, payee, r.purpose, purposeOf(r.purpose, payee), camp); counts.payments++;
      if (!seen.has(r.fid)) { seen.add(r.fid); out.prepare("INSERT OR IGNORE INTO who VALUES ('fec', ?, ?, ?, ?, ?, ?)").run(r.fid, tidy(names.get(r.fid) || r.fid), camp ? "federal campaign" : "federal PAC", null, null, camp); }
    }
  }

  // registered lobbyists who share a name with someone who gave to a state campaign or PAC
  if (has.has("tn_lobbyist")) {
    const people = new Map();
    for (const l of src.prepare("SELECT lobbyist_id id, name, last, first, city, zip FROM tn_lobbyist WHERE last != '' AND first != ''").all()) (people.get(l.last) || people.set(l.last, []).get(l.last)).push(l);
    const hits = [], same = new Map();
    for (const d of src.prepare(`SELECT donor_key dk, MAX(donor_name) name, MAX(city) city, MAX(zip) zip, MAX(employer) employer, MAX(occupation) occupation, SUM(amount) total, COUNT(*) n, MIN(NULLIF(date, '')) first, MAX(date) last
        FROM contributions WHERE source = 'tn' AND kind = 'contribution' AND memo = 0 GROUP BY donor_key`).iterate()) {
      const p = parseDonorName(tidy(d.name));
      if (!p.person) continue;
      const first = surname(p.first || p.given).split(" ")[0];
      for (const l of people.get(surname(p.last)) || []) if (sameFirst(first, surname(l.first))) { hits.push([l, d]); same.set(l.id, (same.get(l.id) || 0) + 1); }
    }
    const put = out.prepare("INSERT INTO lob VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"), up = (s) => String(s || "").toUpperCase().trim();
    for (const [l, d] of hits) {
      const job = /LOBBY|GOVERNMENT(AL)? (RELATIONS|AFFAIRS)|GOV'?T\.? (RELATIONS|AFFAIRS)|PUBLIC (AFFAIRS|POLICY)/i.test(`${d.occupation} ${d.employer}`) ? 1 : 0, z = String(l.zip || "").slice(0, 5);
      put.run(l.id, d.dk, l.name, l.city, tidy(d.name), d.city, d.zip, tidy(d.employer || ""), tidy(d.occupation || ""), round(d.total), d.n, d.first, d.last, same.get(l.id), job, z && d.zip === z ? 1 : 0, l.city && up(l.city) === up(d.city) ? 1 : 0); counts.lobbyists++;
    }
  }
  out.exec(`CREATE INDEX ind_rid ON ind(src, rid); CREATE INDEX ind_key ON ind(key); CREATE INDEX pin_pac ON pin(pac, cyc); CREATE INDEX pout_pac ON pout(pac); CREATE INDEX pout_rid ON pout(rid);
    CREATE INDEX pay_fid ON pay(src, fid); CREATE INDEX pay_key ON pay(pkey);`);
  return counts;
}
export { INDUSTRIES, NO_JOB, NOT_GIVEN, SELF, UNSORTED, POL };

// =====================================================================================
//  Reading it
// =====================================================================================
const VIA = new Set(["politician", "party", "unsorted"]); // PACs that pass other people's money on

export function registerFlows(app, { db, names, settingGet }) {
  if (db) db.exec(`
    CREATE TABLE IF NOT EXISTS org_industry (org_key TEXT PRIMARY KEY, name TEXT, industry TEXT NOT NULL, at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS lobby_link (lobbyist_id TEXT NOT NULL, donor_key TEXT NOT NULL, decision TEXT NOT NULL, at INTEGER NOT NULL, lobbyist TEXT, donor TEXT, PRIMARY KEY (lobbyist_id, donor_key));`);
  const qstr = (v) => (typeof v === "string" ? v.trim() : ""), round = (v) => Math.round((v || 0) * 100) / 100;
  const fail = (res, code, message) => res.status(code).json({ error: { message } });
  const has = (t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
  // each route gets the open index; while it is being built the page says so and asks again
  const on = (method, path, fn) => app[method](path, (req, res) => {
    const ix = names.handle();
    if (!ix) return fail(res, 503, "The money index is being built. Try again in a minute.");
    // (an index built before a column was added is replaced within a couple of minutes of the app starting)
    try { return fn(req, res, ix); } catch (e) { if (/no such (table|column)/.test(e.message)) return fail(res, 503, "The money index is being built. Try again in a minute."); throw e; }
  });
  const cyc = (req) => (/^\d{4}$/.test(qstr(req.query.cycle)) ? qstr(req.query.cycle) : "");
  const srcOf = (req) => (qstr(req.query.src) === "fec" ? "fec" : qstr(req.query.src) === "tn" ? "tn" : "");
  const add = (m, k, x, t, n = 1) => { const g = m.get(k) || m.set(k, { ...x, total: 0, n: 0 }).get(k); g.total += t; g.n += n; return g; };
  const top = (m, n) => [...m.values()].sort((a, b) => b.total - a.total).slice(0, n).map((g) => ({ ...g, total: round(g.total) }));
  const cyclesOf = (ix, table, where = "1") => ix.prepare(`SELECT DISTINCT cyc FROM ${table} WHERE ${where} AND cyc != '' ORDER BY cyc DESC`).all().map((r) => r.cyc).filter((c) => Number(c) <= new Date().getFullYear() + 2);
  const whoOf = (ix, src, id) => ix.prepare("SELECT src, id, name, office, district, party, camp FROM who WHERE src = ? AND id = ?").get(src, id) || { src, id, name: id };
  // The counties picked on the Tennessee map (counties=Knox|Blount): a page then shows the gifts whose giver's
  // ZIP code lies in them, and says what it left out (server/zipplace.js).
  let zcMemo = { raw: null, map: {} };
  const zc = () => { const raw = settingGet?.("tnZipCounty") || ""; if (raw !== zcMemo.raw) { let map = {}; try { map = JSON.parse(raw || "{}") || {}; } catch { map = {}; } zcMemo = { raw, map }; } return zcMemo.map; };
  const placeOf = (req) => placeAsked(req.query.counties);

  // ---- industries ----
  let chosen = null;
  const choices = () => (chosen ||= new Map(db.prepare("SELECT org_key k, industry i FROM org_industry").all().map((r) => [r.k, r.i])));
  const indOf = (r) => (r.key && choices().get(r.key)) || r.ind;
  function indRows(ix, req) {
    const w = [], a = [], s = srcOf(req), c = cyc(req), rid = qstr(req.query.rid);
    if (s) { w.push("ind.src = ?"); a.push(s); } if (c) { w.push("cyc = ?"); a.push(c); } if (rid) { w.push("rid = ?"); a.push(rid); }
    return ix.prepare(`SELECT ind.src, rid, key, name, org, ind, total, n, donors, co FROM ind ${w.length ? `WHERE ${w.join(" AND ")}` : ""}`).all(...a);
  }
  on("get", "/api/tn/flow/industries", (req, res, ix) => {
    const cut = splitByPlace(indRows(ix, req), placeOf(req)), rows = cut.rows, by = new Map(), orgs = new Map();
    let total = 0;
    for (const r of rows) {
      const i = indOf(r); total += r.total;
      const g = add(by, i, { industry: i, fromOrgs: 0, people: 0 }, r.total, r.n); if (r.org) g.fromOrgs += r.total; else g.people += r.donors;
      if (r.key) { const m = orgs.get(i) || orgs.set(i, new Map()).get(i); add(m, r.key, { key: r.key, name: r.name }, r.total, r.n); }
    }
    const plain = new Set([NO_JOB, NOT_GIVEN, SELF, UNSORTED, POL, ...NOT_GIFTS]);
    res.json({ total: round(total), place: cut.place, cycles: cyclesOf(ix, "ind"), choices: choices().size, all: [...INDUSTRIES],
      industries: [...by.values()].sort((a, b) => plain.has(a.industry) - plain.has(b.industry) || b.total - a.total).map((g) => ({ ...g, total: round(g.total), fromOrgs: round(g.fromOrgs), plain: plain.has(g.industry), top: orgs.has(g.industry) ? top(orgs.get(g.industry), 4).map((o) => o.name) : [] })) });
  });
  on("get", "/api/tn/flow/industry", (req, res, ix) => {
    const want = qstr(req.query.name), orgs = new Map(), to = new Map(), q = qstr(req.query.q).toUpperCase();
    let total = 0;
    const cut = splitByPlace(indRows(ix, req).filter((r) => indOf(r) === want), placeOf(req));
    for (const r of cut.rows) {
      total += r.total;
      add(to, `${r.src}|${r.rid}`, { src: r.src, rid: r.rid }, r.total, r.n);
      if (r.key && (!q || r.name.toUpperCase().includes(q))) { const g = add(orgs, r.key, { key: r.key, name: r.name, own: 0, staff: 0, chosen: choices().has(r.key) }, r.total, r.n); if (r.org) g.own += r.total; else g.staff += r.total; }
    }
    res.json({ industry: want, total: round(total), place: cut.place, orgCount: orgs.size, orgs: top(orgs, 60).map((g) => ({ ...g, own: round(g.own), staff: round(g.staff) })), to: top(to, 30).map((g) => ({ ...g, ...whoOf(ix, g.src, g.rid), share: total ? g.total / total : 0 })) });
  });
  on("post", "/api/tn/flow/industry", (req, res) => {
    const key = qstr(req.body?.key), name = qstr(req.body?.name).slice(0, 200), industry = qstr(req.body?.industry);
    if (!key) return fail(res, 400, "Name a company.");
    if (!industry) db.prepare("DELETE FROM org_industry WHERE org_key = ?").run(key);
    else if (!INDUSTRIES.includes(industry)) return fail(res, 400, "That is not one of the industries.");
    else db.prepare("INSERT OR REPLACE INTO org_industry VALUES (?, ?, ?, ?)").run(key, name, industry, Date.now());
    chosen = null;
    return res.json({ ok: true });
  });

  // ---- PACs, traced ----
  // A PAC's money is pooled, so which donor's dollar reached which candidate cannot be known. The share a
  // donor gave the PAC in that election cycle is applied to what the PAC gave; every page says "estimate".
  let traceMemo = { ix: null };
  const pacs = (ix) => { if (traceMemo.ix !== ix) traceMemo = { ix, shares: new Map(), pac: new Map(ix.prepare("SELECT * FROM pac").all().map((p) => [p.id, p])) }; return traceMemo.pac; };
  function shares(ix, id, c, path = []) { // → Map(source key → { name, ind, org, dk, share, via: [pac names] })
    pacs(ix);
    const k = `${id}|${c}|${path.length}`, hit = !path.length && traceMemo.shares.get(k);
    if (hit) return hit;
    let rows = [];
    for (const back of [c, String(Number(c) - 2), String(Number(c) - 4), null]) { rows = back ? ix.prepare("SELECT * FROM pin WHERE pac = ? AND cyc = ? AND total > 0").all(id, back) : ix.prepare("SELECT dk, name, key, org, ind, via, co, SUM(total) total FROM pin WHERE pac = ? AND total > 0 GROUP BY CASE WHEN org THEN key ELSE dk END, co").all(id); if (rows.length) break; }
    const sum = rows.reduce((a, r) => a + r.total, 0), out = new Map();
    // by: the share again, split by the county it was given from, so a page narrowed to counties keeps that part alone
    const put = (key, x, share, via, by) => { const g = out.get(key) || out.set(key, { ...x, share: 0, via: new Set(), by: new Map() }).get(key); g.share += share; for (const v of via) g.via.add(v); for (const [co, v] of by) g.by.set(co, (g.by.get(co) || 0) + v); };
    for (const r of rows) {
      const s = r.total / sum, next = r.via && pacs(ix).get(r.via);
      if (next && VIA.has(next.kind) && path.length < 2 && !path.includes(r.via) && r.via !== id) { const deeper = shares(ix, r.via, c, [...path, id]); if (deeper.size) { for (const [key, x] of deeper) put(key, { name: x.name, ind: x.ind, org: x.org, dk: x.dk, key: x.key }, s * x.share, [next.name, ...x.via], [...x.by].map(([co, v]) => [co, s * v])); continue; } }
      put(r.org ? `O|${r.key || r.dk}` : `P|${r.dk}`, { name: r.name, ind: indOf(r), org: r.org, dk: r.dk, key: r.key }, s, [], [[r.co ?? "", s]]);
    }
    if (!path.length) traceMemo.shares.set(k, out);
    return out;
  }
  const loaded = (id) => !!db.prepare("SELECT 1 FROM tn_report_list WHERE tn_id = ? LIMIT 1").get(id);
  const reach = (ix, list) => { const m = new Map(); for (const g of list) add(m, g.rid, { rid: g.rid }, g.total, g.n); return top(m, 60).map((g) => ({ ...g, ...whoOf(ix, "tn", g.rid), isPac: pacs(ix).has(g.rid) })); };
  on("get", "/api/tn/flow/pacs", (req, res, ix) => {
    const kind = qstr(req.query.kind), q = qstr(req.query.q).toUpperCase(), c = cyc(req), all = [...pacs(ix).values()];
    const inC = new Map(), outC = new Map(), place = placeOf(req);
    // money in: for the period, and, with counties picked, from givers whose ZIP code lies in them
    const cut = c || place ? splitByPlace(ix.prepare(`SELECT pac, co, SUM(total) total, SUM(n) n FROM pin ${c ? "WHERE cyc = ?" : ""} GROUP BY pac, co`).all(...(c ? [c] : [])), place) : { rows: [], place: null };
    for (const r of cut.rows) inC.set(r.pac, (inC.get(r.pac) || 0) + r.total);
    if (c) for (const r of ix.prepare("SELECT pac, SUM(total) t FROM pout WHERE cyc = ? GROUP BY pac").all(c)) outC.set(r.pac, r.t);
    const rows = all.map((p) => ({ ...p, got: c || place ? inC.get(p.id) || 0 : p.got, gave: c ? outC.get(p.id) || 0 : p.gave })).filter((p) => (place ? p.got > 0 : p.got || p.gave) && (!kind || p.kind === kind) && (!q || `${p.name} ${p.who || ""}`.toUpperCase().includes(q))).sort((a, b) => (place ? b.got - a.got : 0) || b.gave - a.gave || b.got - a.got);
    const n = {}; for (const p of all) if (!place || inC.get(p.id) > 0) n[p.kind] = (n[p.kind] || 0) + 1; // with counties picked: the PACs that givers there gave to
    res.json({ place: cut.place, cycles: cyclesOf(ix, "pout"), counts: n, total: rows.length, rows: rows.slice(0, 150).map((p) => ({ ...p, got: round(p.got), gave: round(p.gave), read: p.got > 0 || loaded(p.id) })) });
  });
  on("get", "/api/tn/flow/pac", (req, res, ix) => {
    const p = pacs(ix).get(qstr(req.query.id)), c = cyc(req);
    if (!p) return fail(res, 404, "That PAC is not on file.");
    const cut = splitByPlace(ix.prepare(`SELECT * FROM pin WHERE pac = ? ${c ? "AND cyc = ?" : ""}`).all(...(c ? [p.id, c] : [p.id])), placeOf(req)), inn = cut.rows, m = new Map(), by = new Map(); // with counties picked: the givers there only
    for (const r of inn) { add(m, r.org ? r.key || r.dk : r.dk, { name: r.name, ind: indOf(r), org: r.org, dk: r.dk, via: r.via }, r.total, r.n); add(by, indOf(r), { industry: indOf(r) }, r.total, r.n); }
    const out = ix.prepare(`SELECT rid, total, n, last FROM pout WHERE pac = ? ${c ? "AND cyc = ?" : ""}`).all(...(c ? [p.id, c] : [p.id]));
    const paid = new Map(), payees = new Map();
    for (const r of ix.prepare(`SELECT pkey, payee, cat, amount FROM pay WHERE src = 'tn' AND fid = ? ${c ? "AND cyc = ?" : ""}`).iterate(...(c ? [p.id, c] : [p.id]))) { add(paid, r.cat, { cat: r.cat }, r.amount); add(payees, r.pkey, { key: r.pkey, name: r.payee, cat: r.cat }, r.amount); }
    const total = inn.reduce((a, r) => a + r.total, 0);
    let sources = null;
    // tracing follows one cycle at a time: the period asked for, or the PAC's newest cycle when every year is shown (the page says which)
    const tracedFor = c || String(Math.max(0, ...cyclesOf(ix, "pin", `pac = '${p.id.replace(/\D/g, "")}'`).map(Number)) || "") || "2026";
    if (VIA.has(p.kind)) { const s = [...shares(ix, p.id, tracedFor).values()]; if (s.some((x) => x.via.size)) sources = s.sort((a, b) => b.share - a.share).slice(0, 25).map((x) => ({ name: x.name, ind: x.ind, org: x.org, share: x.share, via: [...x.via] })); }
    return res.json({ place: cut.place, pac: { ...p, got: round(total), gave: round(out.reduce((a, r) => a + r.total, 0)) }, loaded: loaded(p.id), cycles: [...new Set([...cyclesOf(ix, "pin", `pac = '${p.id.replace(/\D/g, "")}'`), ...cyclesOf(ix, "pout", `pac = '${p.id.replace(/\D/g, "")}'`)])].sort().reverse(),
      donors: top(m, 60).map((d) => ({ ...d, share: total ? d.total / total : 0 })), donorCount: m.size, industries: top(by, 12), to: reach(ix, out), spent: top(paid, 12), payees: top(payees, 25), sources, tracedFor: sources ? tracedFor : null, cycle: c });
  });
  on("post", "/api/tn/flow/behind", (req, res, ix) => { // one candidate's PAC money, traced
    const ids = (Array.isArray(req.body?.rids) ? req.body.rids : []).map(String).filter((x) => /^\d+$/.test(x)).slice(0, 12), c = /^\d{4}$/.test(String(req.body?.cycle || "")) ? String(req.body.cycle) : "";
    const gifts = ids.flatMap((id) => ix.prepare(`SELECT pac, cyc, total, n FROM pout WHERE rid = ? ${c ? "AND cyc = ?" : ""}`).all(...(c ? [id, c] : [id])));
    const via = new Map(), src = new Map();
    let traced = 0, untraced = 0;
    for (const g of gifts) {
      const p = pacs(ix).get(g.pac);
      add(via, g.pac, { id: g.pac, name: p?.name, kind: p?.kind, who: p?.who, ind: p?.ind }, g.total, g.n);
      if (!p || !VIA.has(p.kind)) continue;
      const s = shares(ix, g.pac, g.cyc);
      if (!s.size) { untraced += g.total; continue; }
      traced += g.total;
      for (const [k, x] of s) { const e = src.get(k) || src.set(k, { name: x.name, ind: x.ind, org: x.org, dk: x.dk, total: 0, via: new Map() }).get(k), a = g.total * x.share; e.total += a; for (const v of [p.name, ...x.via]) e.via.set(v, (e.via.get(v) || 0) + a); }
    }
    res.json({ pacs: top(via, 80), traced: round(traced), untraced: round(untraced), sources: [...src.values()].sort((a, b) => b.total - a.total).slice(0, 60).map((x) => ({ ...x, total: round(x.total), via: [...x.via].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([n]) => n) })) });
  });

  // donor → PAC → candidate in three columns, for the whole state or narrowed to one donor, PAC or candidate
  let passMemo = { ix: null };
  const passes = (ix) => { if (passMemo.ix !== ix) passMemo = { ix, hits: new Map(), rows: ix.prepare("SELECT o.pac, o.rid, o.cyc, o.total, w.name \"to\", w.office FROM pout o JOIN who w ON w.src = 'tn' AND w.id = o.rid AND w.camp = 1 WHERE o.total > 0").all().filter((g) => pacs(ix).has(g.pac)).map((g) => { const p = pacs(ix).get(g.pac); return { ...g, name: p.name, kind: p.kind, own: !VIA.has(p.kind) }; }) }; return passMemo; };
  on("get", "/api/tn/flow/through", (req, res, ix) => {
    const c = cyc(req), kind = qstr(req.query.kind), pac = qstr(req.query.pac), src = qstr(req.query.src), q = qstr(req.query.q).toUpperCase().slice(0, 60), rids = qstr(req.query.rid).split(",").filter((x) => /^\d+$/.test(x)).slice(0, 12), memo = passes(ix), place = placeOf(req), key = JSON.stringify([c, kind, pac, src, q, rids, place?.key || ""]);
    if (!memo.hits.has(key)) {
      const gifts = memo.rows.filter((g) => (!c || g.cyc === c) && (!pac || g.pac === pac) && (!rids.length || rids.includes(g.rid)) && (!kind || g.kind === kind));
      const keep = src ? (k) => k === src : q ? (_k, x) => String(x.name || "").toUpperCase().includes(q) : null, sharesOf = (id, cy) => shares(ix, id, cy);
      // with counties picked: each donor's share is cut down to the part given from a ZIP code there
      const here = place ? (_k, x) => { let v = 0; for (const [co, part] of x.by || []) if (place.set.has(co)) v += part; return x.share > 0 ? v / x.share : 0; } : null;
      const t = tiers(gifts, sharesOf, { src: keep, scale: here });
      if (memo.hits.size > 40) memo.hits.clear();
      memo.hits.set(key, { ...t, place: place ? { counties: place.names, total: t.total, whole: tiers(gifts, sharesOf, { src: keep, scale: () => 1 }).total } : null, focus: { src: src ? t.sources.find((s) => s.id === src)?.name || "" : "", pac: pac ? pacs(ix).get(pac)?.name || pac : "", to: rids.map((id) => whoOf(ix, "tn", id).name) } });
    }
    res.json({ cycles: cyclesOf(ix, "pout"), cycle: c, ...memo.hits.get(key) });
  });

  // ---- what campaigns spent ----
  const payWhere = (req, extra = []) => {
    const w = [], a = [], s = srcOf(req), c = cyc(req), cat = qstr(req.query.cat), who = qstr(req.query.who);
    if (s) { w.push("pay.src = ?"); a.push(s); } if (c) { w.push("cyc = ?"); a.push(c); }
    if (cat) { w.push("cat = ?"); a.push(cat); }
    if (who !== "all") w.push(who === "pacs" ? "camp = 0" : "camp = 1");
    for (const [sql, v] of extra) { w.push(sql); a.push(v); }
    return [w.length ? `WHERE ${w.join(" AND ")}` : "", a];
  };
  on("get", "/api/tn/flow/spending", (req, res, ix) => {
    const q = qstr(req.query.q).toUpperCase(), keep = qstr(req.query.cat), [wAll, aAll] = payWhere({ query: { ...req.query, cat: "" } }), [w, a] = payWhere(req);
    const cats = ix.prepare(`SELECT cat, SUM(amount) total, COUNT(*) n FROM pay ${wAll} GROUP BY cat ORDER BY total DESC`).all(...aAll).map((r) => ({ ...r, total: round(r.total) }));
    const skip = keep ? "" : `${w ? " AND" : "WHERE"} cat NOT IN ('Gifts to campaigns and groups', 'Transfers, refunds and loans')`; // money passed on is not a purchase
    const find = q ? `${w || skip ? " AND" : "WHERE"} UPPER(payee) LIKE ?` : "";
    const rows = ix.prepare(`SELECT pkey key, payee name, SUM(amount) total, COUNT(*) n, COUNT(DISTINCT pay.src || fid) clients, MAX(date) last FROM pay ${w}${skip}${find} GROUP BY pkey ORDER BY total DESC LIMIT 80`).all(...a, ...(q ? [`%${q.replace(/[%_]/g, "")}%`] : []));
    const main = ix.prepare(`SELECT pkey, cat, SUM(amount) t FROM pay ${w}${skip} GROUP BY pkey, cat`), best = new Map();
    for (const r of main.iterate(...a)) { const b = best.get(r.pkey); if (!b || r.t > b.t) best.set(r.pkey, r); }
    const spenders = ix.prepare(`SELECT pay.src, fid, SUM(amount) total, COUNT(*) n FROM pay ${w}${skip} GROUP BY pay.src, fid ORDER BY total DESC LIMIT 40`).all(...a).map((r) => ({ ...whoOf(ix, r.src, r.fid), total: round(r.total), n: r.n }));
    res.json({ cycles: cyclesOf(ix, "pay"), cats, order: SPENDING, payees: rows.map((r) => ({ ...r, total: round(r.total), cat: best.get(r.key)?.cat })), spenders, federal: has("fec_spend") });
  });
  on("get", "/api/tn/flow/payee", (req, res, ix) => {
    const [w, a] = payWhere({ query: { ...req.query, who: "all", cat: "" } }, [["pkey = ?", qstr(req.query.key)]]);
    const rows = ix.prepare(`SELECT pay.src, fid, date, amount, payee, purpose, cat FROM pay ${w} ORDER BY date DESC`).all(...a);
    if (!rows.length) return fail(res, 404, "No payment to that name in this period.");
    const by = new Map(), cats = new Map(), names2 = new Map();
    for (const r of rows) { add(by, `${r.src}|${r.fid}`, { src: r.src, rid: r.fid }, r.amount); add(cats, r.cat, { cat: r.cat }, r.amount); names2.set(r.payee, (names2.get(r.payee) || 0) + 1); }
    return res.json({ name: [...names2].sort((x, y) => y[1] - x[1])[0][0], names: [...names2.keys()].slice(0, 8), total: round(rows.reduce((s, r) => s + r.amount, 0)), n: rows.length, clients: top(by, 60).map((g) => ({ ...g, ...whoOf(ix, g.src, g.rid) })), cats: top(cats, 8),
      payments: rows.slice(0, 200).map((r) => ({ ...r, who: whoOf(ix, r.src, r.fid).name })) });
  });
  // one campaign from end to end: where the money came from, and where it went
  on("post", "/api/tn/flow/campaign", (req, res, ix) => {
    const b = req.body || {}, c = /^\d{4}$/.test(String(b.cycle || "")) ? String(b.cycle) : "", list = [...(Array.isArray(b.state) ? b.state : []).map((id) => ["tn", String(id)]), ...(Array.isArray(b.federal) ? b.federal : []).map((id) => ["fec", String(id)])].slice(0, 14);
    const from = new Map(), spent = new Map(), inds = new Map(), payees = new Map(), cycles = new Set();
    for (const [s, id] of list) {
      for (const r of ix.prepare("SELECT cyc, key, name, org, ind, total, n FROM ind WHERE src = ? AND rid = ?").all(s, id)) { cycles.add(r.cyc); if (c && r.cyc !== c) continue; const i = indOf(r); add(inds, i, { industry: i }, r.total, r.n); add(from, NOT_GIFTS.includes(i) ? i : i === POL ? "Politicians’ and party groups" : r.org ? "Company and group PACs, businesses" : i === NO_JOB ? "People who are retired or not working" : "People with jobs", {}, r.total, r.n); }
      for (const r of ix.prepare("SELECT cyc, pkey, payee, cat, amount FROM pay WHERE src = ? AND fid = ?").all(s, id)) { cycles.add(r.cyc); if (c && r.cyc !== c) continue; add(spent, r.cat, { cat: r.cat }, r.amount); add(payees, r.pkey, { key: r.pkey, name: r.payee, cat: r.cat }, r.amount); }
    }
    const list2 = (m) => [...m].map(([name, g]) => ({ name, total: round(g.total), n: g.n })).sort((x, y) => y.total - x.total);
    res.json({ cycles: [...cycles].filter(Boolean).sort().reverse(), from: list2(from), spent: list2(spent), industries: top(inds, 25), payees: top(payees, 40), federalSpending: !list.some(([s]) => s === "fec") || has("fec_spend") });
  });

  // ---- outside spending in federal races ----
  on("get", "/api/tn/flow/outside", (req, res) => {
    if (!has("fec_ie")) return fail(res, 409, "The FEC’s outside-spending file has not been loaded yet (Admin, Load bulk data now).");
    const cycles = db.prepare("SELECT DISTINCT cycle FROM fec_ie ORDER BY cycle DESC").all().map((r) => r.cycle), c = cycles.includes(cyc(req)) ? cyc(req) : cycles[0] || "", by = qstr(req.query.by) === "group" ? "group" : "race";
    const rows = db.prepare(`SELECT * FROM fec_ie WHERE cycle = ? AND ${by === "race" ? "state = 'TN'" : "spender_state = 'TN'"} ORDER BY date DESC`).all(c), races = new Map(), spenders = new Map(), idOf = new Map();
    const last = (n) => String(n || "").toUpperCase().split(",")[0].trim();
    for (const r of rows) if (r.cand_id) idOf.set(`${last(r.cand_name)}|${r.office}|${r.district}`, r.cand_id);
    for (const r of rows) {
      const id = r.cand_id || idOf.get(`${last(r.cand_name)}|${r.office}|${r.district}`) || last(r.cand_name);
      const g = races.get(id) || races.set(id, { id, name: r.cand_name, office: r.office, state: r.state, district: r.district, party: r.party, support: 0, oppose: 0, n: 0, spenders: new Map(), items: [] }).get(id), side = r.side === "O" ? "oppose" : "support";
      if (/^[A-Z ,.'-]+$/.test(r.cand_name) && !/^[A-Z ,.'-]+$/.test(g.name)) g.name = r.cand_name;
      g[side] += r.amount; g.n++; add(g.spenders, `${r.spender_id}|${side}`, { id: r.spender_id, name: r.spender, side }, r.amount);
      if (g.items.length < 60) g.items.push({ date: r.date, by: r.spender, side, amount: r.amount, vendor: r.payee, purpose: r.purpose });
      const s = add(spenders, r.spender_id || r.spender, { id: r.spender_id, name: r.spender, support: 0, oppose: 0 }, r.amount); s[side] += r.amount;
    }
    return res.json({ cycle: c, cycles, by, total: round(rows.reduce((a, r) => a + r.amount, 0)), count: rows.length, at: (() => { try { return JSON.parse(settingGet(`bulkSpend:${c}`) || "null")?.at || null; } catch { return null; } })(),
      races: [...races.values()].sort((a, b) => b.support + b.oppose - a.support - a.oppose).map((g) => ({ ...g, support: round(g.support), oppose: round(g.oppose), spenders: top(g.spenders, 12) })), spenders: top(spenders, 40).map((s) => ({ ...s, support: round(s.support), oppose: round(s.oppose) })) });
  });
  on("get", "/api/tn/flow/funders", (req, res) => { // who paid for one outside spender, from gifts on file
    const id = qstr(req.query.id), c = cyc(req);
    if (!/^C\d{8}$/.test(id)) return fail(res, 400, "A committee id is required.");
    const rows = db.prepare(`SELECT donor_name name, MAX(donor_key) dk, MAX(employer) employer, SUM(amount) total, COUNT(*) n FROM contributions WHERE recipient_id = ? AND source = 'fec' AND kind = 'contribution' AND memo = 0 ${c ? "AND cycle = ?" : ""} GROUP BY donor_name ORDER BY total DESC LIMIT 15`).all(...(c ? [id, c] : [id])).filter((r) => !CONDUIT.test(r.name || ""));
    return res.json({ id, rows: rows.map((r) => ({ ...r, total: round(r.total) })) });
  });

  // ---- ActBlue and WinRed ----
  const cmte = db.prepare("SELECT name, state, cand_id FROM fec_committee WHERE cmte_id = ?");
  const nameOf = (id) => { const c = cmte.get(id); return { name: tidy(c?.name || id), state: c?.state || "" }; };
  on("get", "/api/tn/flow/platforms", (req, res) => {
    if (!has("fec_earmark")) return fail(res, 409, "The FEC’s ActBlue and WinRed records have not been loaded yet (Admin, Load bulk data now with Tennessee individual donors ticked).");
    const cycles = db.prepare("SELECT DISTINCT cycle FROM fec_earmark ORDER BY cycle DESC").all().map((r) => r.cycle), c = cycles.includes(cyc(req)) ? cyc(req) : cycles[0] || "", p = ["ActBlue", "WinRed"].includes(qstr(req.query.platform)) ? qstr(req.query.platform) : "", q = qstr(req.query.q).toUpperCase(), mine = qstr(req.query.to) === "tn";
    // with counties picked: the gifts whose giver's ZIP code lies in them
    const place = placeOf(req), here = place ? "AND substr(zip, 1, 5) IN (SELECT value FROM json_each(?))" : "", hereArgs = place ? [JSON.stringify(zipsOf(zc(), place))] : [];
    const cut = place ? splitByPlace(db.prepare("SELECT substr(zip, 1, 5) z, COUNT(*) n, SUM(amount) total FROM fec_earmark WHERE cycle = ? GROUP BY z").all(c).map((r) => ({ co: countyOfZip(zc(), r.z), total: r.total, n: r.n })), place) : { place: null };
    const sums = db.prepare(`SELECT platform, COUNT(*) n, SUM(amount) total, COUNT(DISTINCT donor_key) donors, COUNT(DISTINCT cmte_id) campaigns FROM fec_earmark WHERE cycle = ? ${here} GROUP BY platform`).all(c, ...hereArgs).map((r) => ({ ...r, total: round(r.total) }));
    const rows = db.prepare(`SELECT cmte_id id, platform, COUNT(*) n, SUM(amount) total, COUNT(DISTINCT donor_key) donors FROM fec_earmark WHERE cycle = ? ${p ? "AND platform = ?" : ""} ${here} GROUP BY cmte_id, platform ORDER BY total DESC`).all(...(p ? [c, p] : [c]), ...hereArgs).map((r) => ({ ...r, total: round(r.total), ...nameOf(r.id) }));
    const list = rows.filter((r) => (!mine || r.state === "TN" || inState().has(r.id)) && (!q || r.name.toUpperCase().includes(q)));
    const people = q.length > 2 ? db.prepare(`SELECT donor_key dk, MAX(donor_name) name, MAX(city) city, COUNT(*) n, SUM(amount) total FROM fec_earmark WHERE cycle = ? AND donor_name LIKE ? ${here} GROUP BY donor_key ORDER BY total DESC LIMIT 25`).all(c, `%${q.replace(/[%_]/g, "")}%`, ...hereArgs).map((r) => ({ ...r, total: round(r.total) })) : [];
    return res.json({ place: cut.place, cycle: c, cycles, sums, total: list.length, rows: list.slice(0, 120), people, at: (() => { try { return JSON.parse(settingGet(`bulkEarmark:${c}`) || "null")?.at || null; } catch { return null; } })() });
  });
  let inStateMemo = null;
  const inState = () => (inStateMemo ||= new Set(db.prepare("SELECT DISTINCT cmte_id id FROM fec_earmark_state").all().map((r) => r.id)));
  on("get", "/api/tn/flow/platform", (req, res) => { // one campaign, or one donor
    const id = qstr(req.query.id), dk = qstr(req.query.dk), c = cyc(req);
    if (dk) { const rows = db.prepare(`SELECT cmte_id id, platform, date, amount, also, cycle FROM fec_earmark WHERE donor_key = ? ${c ? "AND cycle = ?" : ""} ORDER BY date DESC`).all(...(c ? [dk, c] : [dk])); const by = new Map(); for (const r of rows) add(by, `${r.id}|${r.platform}`, { id: r.id, platform: r.platform }, r.amount); return res.json({ dk, total: round(rows.reduce((a, r) => a + r.amount, 0)), n: rows.length, also: rows.filter((r) => r.also).length, to: top(by, 60).map((g) => ({ ...g, ...nameOf(g.id) })), gifts: rows.slice(0, 200).map((r) => ({ ...r, name: nameOf(r.id).name })) }); }
    if (!/^C\d{8}$/.test(id)) return fail(res, 400, "Name a campaign or a donor.");
    const a = c ? [id, c] : [id], w = c ? "AND cycle = ?" : "";
    const donors = db.prepare(`SELECT donor_key dk, MAX(donor_name) name, MAX(city) city, MAX(employer) employer, MAX(occupation) occupation, COUNT(*) n, SUM(amount) total, MAX(date) last FROM fec_earmark WHERE cmte_id = ? ${w} GROUP BY donor_key ORDER BY total DESC LIMIT 100`).all(...a);
    const states = db.prepare(`SELECT state, SUM(gifts) n, SUM(amount) total, SUM(donors) donors FROM fec_earmark_state WHERE cmte_id = ? ${w} GROUP BY state ORDER BY total DESC`).all(...a), also = db.prepare(`SELECT COUNT(*) n, SUM(also) also, SUM(amount) total FROM fec_earmark WHERE cmte_id = ? ${w}`).get(...a);
    return res.json({ id, ...nameOf(id), donors: donors.map((r) => ({ ...r, total: round(r.total) })), states: states.map((r) => ({ ...r, total: round(r.total) })), n: also.n, also: also.also || 0, total: round(also.total) });
  });

  // ---- lobbyists who gave ----
  const decisions = () => new Map(db.prepare("SELECT lobbyist_id l, donor_key d, decision FROM lobby_link").all().map((r) => [`${r.l}|${r.d}`, r.decision]));
  // work in lobbying or the same ZIP code settles it; a shared name, or a shared name in the same city, is for the owner to judge
  const settled = (r) => r.job || r.same_zip;
  on("get", "/api/tn/flow/lobbyists", (req, res, ix) => {
    const d = decisions(), rows = ix.prepare("SELECT * FROM lob ORDER BY total DESC").all().map((r) => ({ ...r, decision: d.get(`${r.lid}|${r.dk}`) || null })), view = qstr(req.query.view) || "counted";
    const counted = rows.filter((r) => r.decision === "same" || (!r.decision && settled(r))), waiting = rows.filter((r) => !r.decision && !settled(r)), out = rows.filter((r) => r.decision === "different");
    const people = new Map();
    for (const r of counted) { const g = add(people, r.lid, { lid: r.lid, name: r.lname, city: r.lcity, as: [], last: "" }, r.total, r.n); g.as.push({ dk: r.dk, name: r.name, employer: r.employer, occupation: r.occupation, how: r.decision ? "approved by you" : r.job ? "lobbying job" : "same ZIP code" }); if (r.last > g.last) g.last = r.last; }
    const to = new Map(), keys = counted.map((r) => r.dk);
    for (const k of keys) for (const g of ix.prepare("SELECT rid, SUM(amount) t, COUNT(*) n FROM gift WHERE dk = ? GROUP BY rid").all(k)) add(to, g.rid, { rid: g.rid }, g.t, g.n);
    res.json({ counts: { counted: people.size, waiting: waiting.length, out: out.length }, total: round(counted.reduce((a, r) => a + r.total, 0)), people: view === "counted" ? top(people, 300) : [], to: view === "counted" ? top(to, 30).map((g) => ({ ...g, ...whoOf(ix, "tn", g.rid) })) : [], waiting: view === "waiting" ? waiting.slice(0, 200) : [], decided: view === "decided" ? rows.filter((r) => r.decision) : [] });
  });
  on("post", "/api/tn/flow/lobbyist", (req, res) => {
    const l = qstr(req.body?.lid), d = qstr(req.body?.dk), what = qstr(req.body?.decision);
    if (!l || !d || !["same", "different", "undo"].includes(what)) return fail(res, 400, "Say which lobbyist and donor, and whether they are the same.");
    if (what === "undo") db.prepare("DELETE FROM lobby_link WHERE lobbyist_id = ? AND donor_key = ?").run(l, d);
    else db.prepare("INSERT OR REPLACE INTO lobby_link VALUES (?, ?, ?, ?, ?, ?)").run(l, d, what, Date.now(), qstr(req.body?.lobbyist).slice(0, 120), qstr(req.body?.donor).slice(0, 120));
    return res.json({ ok: true });
  });
  // for a donor's own page
  return { throughPlatforms: (dk) => { if (!has("fec_earmark")) return null; const r = db.prepare("SELECT COUNT(*) n, SUM(amount) total, COUNT(DISTINCT cmte_id) campaigns, SUM(also) also, GROUP_CONCAT(DISTINCT platform) p FROM fec_earmark WHERE donor_key = ?").get(dk); return r.n ? { n: r.n, total: round(r.total), campaigns: r.campaigns, also: r.also || 0, platforms: r.p.split(",") } : null; } };
}
