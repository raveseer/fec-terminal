// Organizations that give from the same street address.
//
// A campaign report lists each donor's address. Two companies at one address may share an owner, or may
// only share a building, a law firm or a registered agent, so a shared address is a lead for a person to
// judge and never proof. Only names that are plainly organizations are grouped: households are left out.
// buildAddresses() runs in the name index's own process (server/names-build.js) and writes tables there.
import { tidy, orgKey, orgWords, isOrgName, pacBases, ORG_WORD } from "./paid.js";
import { countyOfZip, placeAsked, splitByPlace } from "./zipplace.js";

const cycleOf = (date) => { const y = Number(String(date || "").slice(0, 4)); return y >= 1990 && y < 2100 ? String(y + (y % 2)) : ""; };
const ABBR = { STREET: "ST", AVENUE: "AVE", AV: "AVE", ROAD: "RD", DRIVE: "DR", BOULEVARD: "BLVD", LANE: "LN", COURT: "CT", PLACE: "PL", HIGHWAY: "HWY", PARKWAY: "PKWY", CIRCLE: "CIR", TRAIL: "TRL", TERRACE: "TER", SQUARE: "SQ",
  NORTH: "N", SOUTH: "S", EAST: "E", WEST: "W", NORTHEAST: "NE", NORTHWEST: "NW", SOUTHEAST: "SE", SOUTHWEST: "SW", FLOOR: "FL", SUITE: "STE", BUILDING: "BLDG", APARTMENT: "APT", ROOM: "RM" };
const UNIT = /(?:\b(?:STE|UNIT|APT|FL|RM|BLDG)|#)\s*#?\s*([A-Z0-9-]+)\b|\b(\d+)(?:ST|ND|RD|TH) FL\b/;
// "500 Church Street, Suite 200" and "500 CHURCH ST STE 200" are one building: { key: "500 CHURCH ST|37219", unit: "200" }
export function streetKey(street, zip) {
  const z = String(zip || "").trim().slice(0, 5);
  let s = String(street || "").toUpperCase().replace(/[.,']/g, " ").replace(/#/g, " # ").replace(/\b(STE|SUITE|APT|UNIT)(\d)/g, "$1 $2").replace(/\s+/g, " ").trim();
  if (!s || !/^\d{5}$/.test(z)) return null;
  const box = s.match(/\b(?:P ?O ?|POST OFFICE )BOX ?([A-Z0-9-]+)/);
  if (box) return { key: `PO BOX ${box[1]}|${z}`, unit: "", line: `PO BOX ${box[1]}` };
  s = s.split(" ").map((w) => ABBR[w] || w).join(" ");
  let unit = "";
  s = s.replace(UNIT, (_m, a, b) => { unit = a || b || ""; return " "; }).replace(/\s+/g, " ").trim();
  if (!/^\d+[A-Z]? \S/.test(s)) return null; // no house number: too vague to group on
  return { key: `${s}|${z}`, unit, line: s };
}
// A typed address in the words the index files addresses under, without the suite: "500 Church Street, Suite 200,
// Nashville" → "500 CHURCH ST NASHVILLE". Used to search addresses (server/profile.js).
export function streetQuery(text) {
  const s = String(text || "").toUpperCase().replace(/[.,']/g, " ").replace(/#/g, " # ").replace(/\b(STE|SUITE|APT|UNIT)(\d)/g, "$1 $2").replace(/\s+/g, " ").trim();
  const box = s.match(/\b(?:P ?O ?|POST OFFICE )BOX ?([A-Z0-9-]+)(.*)$/);
  if (box) return `PO BOX ${box[1]}${box[2]}`.replace(/\s+/g, " ").trim();
  return s.split(" ").map((w) => ABBR[w] || w).join(" ").replace(UNIT, " ").replace(/\s+/g, " ").trim();
}
export const looksLikeAddress = (text) => /^\s*(\d+[A-Za-z]?\s+[A-Za-z0-9]|P\.?\s?O\.?\s?BOX\s*\w)/i.test(String(text || ""));
// a line of a state report: "NAME | 500 Church St | Suite 200 | NASHVILLE, TN 37219 | job | employer"
export function addressOf(contributor) {
  const segs = String(contributor || "").split("|").map((x) => x.trim()), li = segs.findIndex((x) => /,\s*[A-Z]{2}\s+\d{5}/.test(x));
  if (li < 2) return null;
  const loc = segs[li].match(/^(.*?)\s*,\s*([A-Z]{2})\s+(\d{5})/);
  return { street: segs.slice(1, li).filter(Boolean).join(" "), city: loc[1].trim(), state: loc[2], zip: loc[3] };
}
// a name that says it is an organization, so a family at one address is never taken for a group of companies
const STRONG = /\b(PLC|PC|PARTNERSHIP|PROPERTIES|PROPERTY|REALTY|REAL ESTATE|DEVELOPMENT|DEVELOPERS|CONSTRUCTION|CONTRACTORS|BUILDERS|INVESTMENTS?|CAPITAL|VENTURES|ENTERPRISES|INDUSTRIES|MANAGEMENT|TRUST|PARTY|FOUNDATION|FARMS|MOTORS|HOMES|HEALTHCARE|HOSPITAL|PHARMACY|CLINIC)\b/;
export const clearOrg = (name, type = "") => { const n = tidy(name).toUpperCase().replace(/[.']/g, ""); return (ORG_WORD.test(n) || STRONG.test(n)) && isOrgName(name, type); };
export const isPacName = (name) => /\bPAC\b|[A-Z]{2,}PAC\b|POLITICAL ACTION|\bCOMMITTEE\b|\bCAUCUS\b|\bPARTY\b/.test(tidy(name).toUpperCase()) || pacBases(name).length > 0;

// One organization written several ways at an address is one: the legal-form words are dropped ("& Co. Inc.
// LLC"), and a single slipped letter in a long name is forgiven. Sister companies keep their own names.
const FORM = new Set(["INC", "INCORPORATED", "LLC", "LCC", "LLP", "LLLP", "LP", "LTD", "CORP", "CORPORATION", "CO", "COMPANY", "PLLC", "PC", "PLC", "THE", "AND", "&"]);
export const looseKey = (name) => orgWords(String(name || "").replace(/\([^)]*\)/g, " ")).filter((w) => !FORM.has(w)).join("").replace(/[^A-Z0-9]/g, "");
export function nearKey(a, b) {
  if (a === b) return true;
  if (Math.min(a.length, b.length) < 8 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0, slips = 0;
  while (i < a.length && j < b.length) { if (a[i] === b[j]) { i++; j++; } else { if (++slips > 1) return false; if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; } } }
  return slips + (a.length - i) + (b.length - j) <= 1;
}

export function buildAddresses(src, out, has) {
  out.exec(`CREATE TABLE addr (akey TEXT PRIMARY KEY, line TEXT, city TEXT, state TEXT, zip TEXT, orgs INTEGER, total REAL, n INTEGER) WITHOUT ROWID;
    CREATE TABLE agift (akey TEXT, okey TEXT, name TEXT, unit TEXT, pac INTEGER, src TEXT, rid TEXT, rname TEXT, office TEXT, cand INTEGER, date TEXT, cyc TEXT, amount REAL);`);
  const groups = new Map(), round = (v) => Math.round(v * 100) / 100, memo = new Map();
  // a giver is a PAC when its name says so or it is registered with the state as one ("HCA TRISTAR FUND")
  const ents = has.has("tn_entity") ? src.prepare("SELECT tn_id id, name, kind, office, MAX(year) y FROM tn_entity GROUP BY tn_id").all() : [], pacKeys = new Set(ents.filter((e) => e.kind === "pac").map((e) => orgKey(e.name)).filter(Boolean));
  const org = (name, type) => { const k = `${type || ""}|${name}`; let o = memo.get(k); if (o === undefined) { const okey = clearOrg(name, type) ? looseKey(name) : ""; memo.set(k, (o = okey.length >= 3 ? { okey, name: tidy(name), pac: isPacName(name) || pacKeys.has(orgKey(name)) ? 1 : 0 } : null)); } return o; };
  const add = (a, loc, o, row) => {
    const g = groups.get(a.key) || groups.set(a.key, { line: a.line, city: loc.city, state: loc.state, zip: loc.zip, orgs: new Set(), total: 0, rows: [] }).get(a.key);
    let key = o.okey;
    if (!g.orgs.has(key)) { for (const k of g.orgs) if (nearKey(k, key)) { key = k; break; } g.orgs.add(key); }
    g.total += row[row.length - 1]; g.rows.push([key, o.name, a.unit, o.pac, ...row]);
  };
  // state gifts: the address is on the line of the stored report the gift came from (`reportId:cN` is its place there)
  if (has.has("tn_report_detail")) {
    const who = new Map(ents.map((e) => [e.id, e]));
    const detail = src.prepare("SELECT contribs_json j FROM tn_report_detail WHERE report_id = ?");
    let rep = null, items = [];
    for (const r of src.prepare("SELECT sub_id, recipient_id rid, date, cycle, amount, donor_name nm, entity_type t FROM contributions WHERE source = 'tn' AND kind = 'contribution' AND memo = 0 ORDER BY sub_id").iterate()) {
      const o = org(r.nm, r.t), at = o ? r.sub_id.indexOf(":c") : -1;
      if (at < 0) continue;
      const id = r.sub_id.slice(0, at);
      if (id !== rep) { rep = id; try { items = JSON.parse(detail.get(id)?.j || "[]"); } catch { items = []; } }
      const loc = addressOf(items[Number(r.sub_id.slice(at + 2))]?.contributor), a = loc && streetKey(loc.street, loc.zip), e = who.get(r.rid);
      if (a) add(a, loc, o, ["tn", r.rid, tidy(e?.name || r.rid), e?.kind === "pac" ? "PAC" : e?.office || "", e?.kind === "pac" ? 0 : 1, r.date || "", cycleOf(r.date) || String(r.cycle || ""), r.amount]);
    }
  }
  // county and city gifts that were filed with an address
  if (has.has("local_item")) {
    for (const r of src.prepare(`SELECT i.name, i.address, i.city, i.state, i.zip, i.filer_id rid, i.date, i.amount, f.display rname, f.office FROM local_item i LEFT JOIN local_filer f ON f.filer_id = i.filer_id
        WHERE i.kind IN ('contribution','inkind') AND i.review IN ('ok','approved','edited') AND i.address IS NOT NULL AND i.address != ''`).iterate()) {
      const o = org(r.name, ""), a = o && streetKey(r.address, r.zip);
      if (a) add(a, { city: r.city || "", state: r.state || "", zip: String(r.zip || "").slice(0, 5) }, o, ["local", r.rid || "", tidy(r.rname || ""), r.office || "", 1, r.date || "", cycleOf(r.date), r.amount]);
    }
  }
  const iA = out.prepare("INSERT INTO addr VALUES (?, ?, ?, ?, ?, ?, ?, ?)"), iG = out.prepare("INSERT INTO agift VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  let n = 0, gifts = 0;
  for (const [k, g] of groups) {
    if (g.orgs.size < 2) continue; // one organization at an address is not a group
    iA.run(k, g.line, g.city, g.state, g.zip, g.orgs.size, round(g.total), g.rows.length); n++;
    for (const r of g.rows) { iG.run(k, ...r); gifts++; }
  }
  out.exec("CREATE INDEX agift_key ON agift(akey); CREATE INDEX agift_cyc ON agift(cyc);");
  return { groups: n, gifts };
}

export function registerAddresses(app, { names, settingGet = null }) {
  // the county of an address, by its ZIP code, for the counties picked on the Tennessee map (server/zipplace.js)
  let zcMemo = { raw: null, map: {} };
  const zc = () => { const raw = settingGet?.("tnZipCounty") || ""; if (raw !== zcMemo.raw) { let map = {}; try { map = JSON.parse(raw || "{}") || {}; } catch { map = {}; } zcMemo = { raw, map }; } return zcMemo.map; };
  const qstr = (v) => (typeof v === "string" ? v.trim() : ""), round = (v) => Math.round((v || 0) * 100) / 100;
  const fail = (res, code, message) => res.status(code).json({ error: { message } });
  const on = (path, fn) => app.get(path, (req, res) => {
    const ix = names.handle();
    if (!ix) return fail(res, 503, "The money index is being built. Try again in a minute.");
    try { return fn(req, res, ix); } catch (e) { if (/no such table/.test(e.message)) return fail(res, 503, "The money index is being built. Try again in a minute."); throw e; }
  });
  const cyc = (req) => (/^\d{4}$/.test(qstr(req.query.cycle)) ? qstr(req.query.cycle) : "");
  // every address with two or more organizations giving in one period, worked out once per index.
  // `pacs` counts PACs among the givers; `toPacs` counts gifts to PACs and parties as well as to candidates.
  const only = (pacs, toPacs) => `${pacs ? "" : "AND pac = 0"} ${toPacs ? "" : "AND cand = 1"}`;
  let memo = { ix: null };
  function groups(ix, c, pacs, toPacs) {
    if (memo.ix !== ix) memo = { ix, hits: new Map(), meta: new Map(ix.prepare("SELECT akey, line, city, state, zip FROM addr").all().map((a) => [a.akey, a])) };
    const k = `${c}|${pacs}|${toPacs}`;
    if (memo.hits.has(k)) return memo.hits.get(k);
    const by = new Map();
    for (const r of ix.prepare(`SELECT akey, okey, name, src, rid, amount, date FROM agift WHERE 1 = 1 ${c ? "AND cyc = ?" : ""} ${only(pacs, toPacs)}`).iterate(...(c ? [c] : []))) {
      const g = by.get(r.akey) || by.set(r.akey, { key: r.akey, orgs: new Map(), to: new Map(), total: 0, n: 0, last: "" }).get(r.akey), to = `${r.src}|${r.rid}`;
      const o = g.orgs.get(r.okey) || g.orgs.set(r.okey, { name: r.name, total: 0 }).get(r.okey);
      o.total += r.amount; g.total += r.amount; g.n++; if (r.date > g.last) g.last = r.date;
      (g.to.get(to) || g.to.set(to, new Set()).get(to)).add(r.okey);
    }
    const list = [...by.values()].filter((g) => g.orgs.size >= 2).map((g) => {
      const m = memo.meta.get(g.key) || {}, who = [...g.orgs.values()].sort((a, b) => b.total - a.total);
      return { key: g.key, line: m.line, city: m.city, state: m.state, zip: m.zip, orgs: g.orgs.size, names: who.slice(0, 4).map((o) => o.name), find: `${m.line} ${m.city} ${m.zip} ${who.map((o) => o.name).join(" ")}`.toUpperCase(),
        total: round(g.total), gifts: g.n, recipients: g.to.size, together: Math.max(...[...g.to.values()].map((s) => s.size)), last: g.last };
    }).sort((a, b) => b.total - a.total);
    memo.hits.set(k, list);
    return list;
  }
  on("/api/tn/flow/addresses", (req, res, ix) => {
    const c = cyc(req), pacs = req.query.pacs === "1", q = qstr(req.query.q).toUpperCase(), at = Math.max(0, Number(req.query.offset) || 0);
    const found = groups(ix, c, pacs, req.query.topacs === "1").filter((g) => (req.query.together !== "1" || g.together >= 2) && (!q || g.find.includes(q)));
    // with counties picked: the addresses whose ZIP code lies in them
    const cut = splitByPlace(found.map((g) => ({ ...g, co: countyOfZip(zc(), g.zip) })), placeAsked(req.query.counties), (g) => g.total, (g) => g.gifts), all = cut.rows;
    res.json({ place: cut.place, cycles: ix.prepare("SELECT DISTINCT cyc FROM agift WHERE cyc != '' ORDER BY cyc DESC").all().map((r) => r.cyc).filter((y) => Number(y) <= new Date().getFullYear() + 2), total: all.length, amount: round(all.reduce((a, g) => a + g.total, 0)),
      rows: all.slice(at, at + 100).map(({ find: _f, co: _c, ...g }) => g), offset: at });
  });
  on("/api/tn/flow/address", (req, res, ix) => {
    const key = qstr(req.query.key), c = cyc(req), pacs = req.query.pacs === "1", a = ix.prepare("SELECT * FROM addr WHERE akey = ?").get(key);
    if (!a) return fail(res, 404, "That address is not on file.");
    const rows = ix.prepare(`SELECT okey, name, unit, pac, src, rid, rname, office, date, amount FROM agift WHERE akey = ? ${c ? "AND cyc = ?" : ""} ${only(pacs, req.query.topacs === "1")} ORDER BY date DESC`).all(...(c ? [key, c] : [key]));
    const members = new Map(), to = new Map();
    for (const r of rows) {
      const m = members.get(r.okey) || members.set(r.okey, { key: r.okey, name: r.name, names: new Set(), pac: !!r.pac, units: new Set(), total: 0, n: 0, first: "", last: "" }).get(r.okey), k = `${r.src}|${r.rid}`;
      m.total += r.amount; m.n++; m.names.add(r.name); if (r.unit) m.units.add(r.unit); if (r.date && (!m.first || r.date < m.first)) m.first = r.date; if (r.date > m.last) m.last = r.date;
      const t = to.get(k) || to.set(k, { src: r.src, rid: r.rid, name: r.rname, office: r.office, total: 0, n: 0, from: new Set() }).get(k);
      t.total += r.amount; t.n++; t.from.add(r.okey);
    }
    return res.json({ key, line: a.line, city: a.city, state: a.state, zip: a.zip, total: round(rows.reduce((s, r) => s + r.amount, 0)), giftCount: rows.length,
      members: [...members.values()].map((m) => ({ ...m, names: [...m.names].slice(0, 5), units: [...m.units].sort(), total: round(m.total) })).sort((x, y) => y.total - x.total),
      recipients: [...to.values()].map((t) => ({ ...t, from: t.from.size, total: round(t.total) })).sort((x, y) => y.from - x.from || y.total - x.total).slice(0, 100),
      gifts: rows.slice(0, 300).map((r) => ({ date: r.date, name: r.name, unit: r.unit, amount: r.amount, src: r.src, rid: r.rid, to: r.rname, office: r.office })) });
  });
}
