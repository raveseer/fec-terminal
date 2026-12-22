// One search and one profile. A name, a company or an address brings up everything on file under it in one
// list: gifts given, money raised and spent, payments received, filings, elections, contracts and grants,
// votes and lobbying. Every row says which matched name it belongs to, so the reader can narrow a common
// name down to one person, and the whole result can be exported.
//
// Nothing here asks an outside site: it reads the stored records and the name index. buildPlaces() and
// profileBlocks() run in the index's own process (server/names-build.js): the first files every gift that
// came with a street address under that address, the second adds companies, payees, lobbyists, legislators
// and candidates on the ballot to the names that can be searched.
import { tidy, orgKey } from "./paid.js";
import { streetKey, addressOf, streetQuery, looksLikeAddress } from "./address.js";
import { wordsOf } from "./names.js";
import { cycleOf } from "./flows.js";
import { giftCycleSql, localCycleSql, isCycle, periodOf, reportYear } from "./rollup.js";
import { lateDocId } from "./statelate.js";

const round = (v) => Math.round((Number(v) || 0) * 100) / 100;
const COUNTED = "('ok','approved','edited')";
const DAY = /^(19|20)\d\d-\d\d-\d\d$/;
// "07/13/2026" or "20260806" as 2026-07-13
const isoDay = (s) => { const t = String(s || ""), a = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/), b = t.match(/^(\d{4})(\d{2})(\d{2})$/); return a ? `${a[3]}-${a[1].padStart(2, "0")}-${a[2].padStart(2, "0")}` : b ? `${b[1]}-${b[2]}-${b[3]}` : DAY.test(t.slice(0, 10)) ? t.slice(0, 10) : ""; };

// =====================================================================================
//  In the index
// =====================================================================================
// spot: one street address. sgift: one gift that was reported from it. Federal rows carry no street, so these
// are state gifts (the address is on the line of the report the gift came from) and county and city gifts.
export function buildPlaces(src, out, has) {
  out.exec(`CREATE TABLE spot (id INTEGER PRIMARY KEY, akey TEXT, line TEXT, city TEXT, state TEXT, zip TEXT, names INTEGER, total REAL, n INTEGER);
    CREATE TABLE sgift (spot INTEGER, src TEXT, dk TEXT, name TEXT, unit TEXT, rid TEXT, date TEXT, cyc TEXT, amount REAL);
    CREATE VIRTUAL TABLE sfts USING fts5(words, content='', prefix='2 3 4', tokenize='unicode61 remove_diacritics 2');`);
  const spots = new Map(), put = out.prepare("INSERT INTO sgift VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
  const at = (a, loc) => spots.get(a.key) || spots.set(a.key, { id: spots.size + 1, line: a.line, city: loc.city || "", state: loc.state || "", zip: loc.zip || "", names: new Set(), total: 0, n: 0 }).get(a.key);
  let gifts = 0;
  const add = (a, loc, source, dk, name, rid, date, cyc, amount) => { const s = at(a, loc); s.names.add(dk || name); s.total += amount || 0; s.n++; put.run(s.id, source, dk || "", tidy(name), a.unit || "", rid || "", date || "", cyc || "", amount || 0); gifts++; };
  if (has.has("tn_report_detail") && has.has("contributions")) {
    const detail = src.prepare("SELECT contribs_json j FROM tn_report_detail WHERE report_id = ?");
    let rep = null, items = [];
    for (const r of src.prepare("SELECT sub_id, recipient_id rid, date, cycle, amount, donor_key dk, donor_name nm FROM contributions WHERE source = 'tn' AND kind = 'contribution' AND memo = 0 ORDER BY sub_id").iterate()) {
      const i = r.sub_id.indexOf(":c");
      if (i < 0) continue;
      const id = r.sub_id.slice(0, i);
      if (id !== rep) { rep = id; try { items = JSON.parse(detail.get(id)?.j || "[]"); } catch { items = []; } }
      const loc = addressOf(items[Number(r.sub_id.slice(i + 2))]?.contributor), a = loc && streetKey(loc.street, loc.zip);
      if (a) add(a, loc, "tn", r.dk, r.nm, r.rid, r.date, cycleOf(r.date || "", r.cycle), r.amount);
    }
  }
  if (has.has("local_item")) for (const r of src.prepare(`SELECT i.name, i.norm, i.address, i.city, i.state, i.zip, i.filer_id rid, i.date, i.amount, d.period_end pe FROM local_item i LEFT JOIN local_doc d ON d.doc_id = i.doc_id
      WHERE i.kind IN ('contribution','inkind') AND i.review IN ${COUNTED} AND i.address IS NOT NULL AND i.address != ''`).iterate()) {
    const a = streetKey(r.address, r.zip);
    if (a) add(a, { city: r.city, state: r.state, zip: String(r.zip || "").slice(0, 5) }, "local", `local:${r.norm}`, r.name, r.rid, r.date, cycleOf(DAY.test(r.date || "") ? r.date : r.pe || ""), r.amount);
  }
  const iS = out.prepare("INSERT INTO spot VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"), iW = out.prepare("INSERT INTO sfts (rowid, words) VALUES (?, ?)");
  for (const [k, s] of spots) { iS.run(s.id, k, s.line, s.city, s.state, s.zip, s.names.size, round(s.total), s.n); iW.run(s.id, wordsOf([`${s.line} ${s.city} ${s.state} ${s.zip}`])); }
  out.exec("CREATE INDEX sgift_spot ON sgift(spot); INSERT INTO sfts(sfts) VALUES ('optimize');");
  return { places: spots.size, gifts };
}

// More kinds of names for the one search: [kind, rows] for the index's blocks. Run after buildFlows(), which makes `pay`.
export function profileBlocks(src, out, has) {
  const blocks = [], byMoney = (a, b) => (b.total || 0) - (a.total || 0);
  // companies and other organizations the state pays, has under contract, gave a grant to, or that employ lobbyists
  const co = new Map(), at = (key, name) => co.get(key) || co.set(key, { key, name: tidy(name), paid: 0, contracts: 0, contractTotal: 0, grants: 0, grantTotal: 0, lobby: 0 }).get(key);
  if (has.has("tn_payment")) for (const r of src.prepare("SELECT okey, MAX(vendor) name, SUM(amount) total FROM tn_payment WHERE okey IS NOT NULL AND okey != '' GROUP BY okey").iterate()) at(r.okey, r.name).paid = r.total || 0;
  if (has.has("tn_contract")) for (const r of src.prepare("SELECT supplier name, COUNT(*) n, SUM(amount) total FROM tn_contract GROUP BY supplier").iterate()) { const k = orgKey(r.name); if (k) { const c = at(k, r.name); c.contracts += r.n; c.contractTotal += r.total || 0; } }
  if (has.has("tn_incentive")) for (const r of src.prepare("SELECT company name, COUNT(*) n, SUM(total) total FROM tn_incentive GROUP BY company").iterate()) { const k = orgKey(r.name); if (k) { const c = at(k, r.name); c.grants += r.n; c.grantTotal += r.total || 0; } }
  if (has.has("tn_lobby_employer")) for (const r of src.prepare("SELECT name FROM tn_lobby_employer").iterate()) { const k = orgKey(r.name); if (k) at(k, r.name).lobby = 1; }
  blocks.push(["company", [...co.values()].map((c) => ({ key: c.key, name: c.name, total: round(c.paid + c.grantTotal), n: c.contracts + c.grants, info: { paid: round(c.paid), contracts: c.contracts, contractTotal: round(c.contractTotal), grants: c.grants, grantTotal: round(c.grantTotal), lobby: c.lobby } })).sort(byMoney)]);
  // anyone a campaign paid
  let payees = [];
  try { payees = out.prepare("SELECT pkey, MAX(payee) name, SUM(amount) total, COUNT(*) n FROM pay WHERE pkey != '' GROUP BY pkey").all(); } catch { /* no payments in this index */ }
  blocks.push(["payee", payees.map((p) => ({ key: p.pkey, name: p.name, total: round(p.total), n: p.n })).sort(byMoney)]);
  if (has.has("tn_lobbyist")) blocks.push(["lobbyist", src.prepare("SELECT lobbyist_id id, name, city, state FROM tn_lobbyist").all().map((l) => ({ key: l.id, name: l.name, info: { city: l.city, state: l.state } }))]);
  // members of the legislature whose votes are on file, else the sitting members
  const people = has.has("ls_person") ? src.prepare("SELECT people_id id, name, nickname, party, role, district, year FROM ls_person").all() : [];
  if (people.length) blocks.push(["legislator", people.map((p) => ({ key: `p${p.id}`, name: p.name, names: [p.name, p.nickname], info: { party: p.party, role: p.role, district: p.district, year: p.year } })).sort((a, b) => (b.info.year || 0) - (a.info.year || 0))]);
  else if (has.has("tn_legislator")) blocks.push(["legislator", src.prepare("SELECT chamber, district, name, party FROM tn_legislator").all().map((l) => ({ key: `s${l.chamber}${l.district}`, name: l.name, info: { party: l.party, role: l.chamber === "S" ? "Sen" : "Rep", district: `${l.chamber}D-${l.district}` } }))]);
  if (has.has("tn_result")) blocks.push(["result", src.prepare("SELECT candidate name, MAX(party) party, SUM(votes) votes, COUNT(DISTINCT election || etype || office) races, MAX(election) last FROM tn_result GROUP BY candidate").all()
    .map((r) => ({ key: r.name, name: r.name, n: r.races, info: { party: r.party, votes: r.votes, last: r.last } })).sort((a, b) => (b.info.votes || 0) - (a.info.votes || 0))]);
  // names in the Registry's minutes, and the FEC's fines and enforcement cases (server/penalties.js)
  if (has.has("tn_penalty")) blocks.push(["penalized", src.prepare("SELECT MAX(name) name, COUNT(*) n, SUM(CASE WHEN kind = 'assessed' THEN COALESCE(total, amount, 0) ELSE 0 END) total FROM tn_penalty GROUP BY COALESCE(okey, UPPER(name))").all().map((p) => ({ key: p.name, name: p.name, total: p.total, n: p.n })).sort(byMoney)]);
  if (has.has("fec_fine")) blocks.push(["fined", src.prepare("SELECT cmte_id id, MAX(name) name, MAX(candidate) candidate, COUNT(*) n, SUM(amount) total FROM fec_fine GROUP BY cmte_id").all().map((f) => ({ key: f.id, name: f.name, names: [f.name, f.candidate], total: f.total, n: f.n })).sort(byMoney)]);
  if (has.has("fec_case")) blocks.push(["fedcase", src.prepare("SELECT type, no, name, respondents, penalty FROM fec_case").all().map((c) => { let r = []; try { r = JSON.parse(c.respondents || "[]"); } catch { r = []; } return { key: `${c.type}:${c.no}`, name: c.name || `${c.type.toUpperCase()} ${c.no}`, names: [c.name, ...r.slice(0, 12)], total: c.penalty, info: { type: c.type, no: c.no } }; }).sort(byMoney)]);
  // Tennessee's members of Congress, and the federal lobbyists and firms that report gifts to them (server/congress.js)
  if (has.has("us_member")) blocks.push(["usmember", src.prepare("SELECT bioguide, lis, name, last, chamber, district, party FROM us_member").all().map((m) => ({ key: m.chamber === "S" ? m.lis || m.bioguide : m.bioguide, name: m.name, info: { chamber: m.chamber, district: m.district, party: m.party, last: m.last } }))]);
  if (has.has("us_ld203")) blocks.push(["lobbygiver", src.prepare("SELECT COALESCE(NULLIF(lobbyist, ''), registrant) name, MAX(registrant) registrant, COUNT(*) n, SUM(amount) total FROM us_ld203 WHERE COALESCE(counted, 1) = 1 GROUP BY 1").all().map((g) => ({ key: g.name, name: g.name, names: [g.name, g.registrant], total: g.total, n: g.n, info: { registrant: g.registrant } })).sort(byMoney)]);
  // local officials who filed a statement of interests, and every source of income, holding or lender a statement names (server/interests.js)
  if (has.has("tn_interest")) {
    blocks.push(["official", src.prepare("SELECT pid, MAX(name) name, COUNT(*) n, MAX(year) year FROM tn_interest GROUP BY pid").all().map((o) => { const last = src.prepare("SELECT position, county FROM tn_interest WHERE pid = ? ORDER BY year DESC LIMIT 1").get(o.pid) || {}; return { key: o.pid, name: o.name, n: o.n, info: { position: last.position, county: last.county, year: o.year } }; })]);
    blocks.push(["listed", src.prepare("SELECT COALESCE(okey, name) k, MAX(name) name, COUNT(DISTINCT fid) n FROM tn_interest_item GROUP BY COALESCE(okey, name)").all().map((i) => ({ key: i.k, name: i.name, n: i.n })).sort((a, b) => b.n - a.n)]);
  }
  return blocks;
}

// =====================================================================================
//  Reading it
// =====================================================================================
export const SECTIONS = [["gave", "Gifts given"], ["got", "Raised and spent"], ["paid", "Payments received"], ["deal", "Contracts and grants"], ["filed", "Filings"], ["ran", "Elections"], ["votes", "Votes"], ["lobby", "Lobbying"], ["interest", "Interests disclosed"], ["enforce", "Penalties and cases"]];
const KIND = { donor: "Donor", localdonor: "County and city donor", state: "State account", cand: "Federal candidate", cmte: "Federal committee", local: "County or city account", company: "Company or organization", payee: "Paid by campaigns", lobbyist: "Lobbyist", legislator: "Legislator", result: "On the ballot", official: "Local official", listed: "Named in an official’s interests", penalized: "Before the Registry of Election Finance", fined: "Fined by the FEC", fedcase: "FEC enforcement case", usmember: "Member of Congress", lobbygiver: "Federal lobbyist or firm", addr: "Address" };
const CSV_HEAD = ["section", "date", "name", "with", "what", "amount", "source", "place", "matched_as"];
const csvCell = (v) => { let s = v == null ? "" : String(v); if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`; return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

export function registerProfile(app, { db, names, rollup = null, bills = null, cacheGet = () => null }) {
  const qstr = (v) => (typeof v === "string" ? v.trim() : ""), fail = (res, code, message) => res.status(code).json({ error: { message } });
  const has = (t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
  const json = (list) => JSON.stringify([...new Set(list)]);
  const ixAll = (sql, ...args) => { const ix = names.handle(); if (!ix) return []; try { return ix.prepare(sql).all(...args); } catch (e) { if (/no such table/.test(e.message)) return []; throw e; } };

  // names of accounts, looked up once per index
  let memo = { tag: null };
  const lookups = () => {
    const tag = names.state.builtAt;
    if (memo.tag === tag) return memo;
    const next = { tag, tn: new Map(), contracts: new Map(), grants: new Map(), employers: new Map() };
    if (has("tn_entity")) for (const e of db.prepare("SELECT tn_id id, name, kind, office FROM tn_entity GROUP BY tn_id").all()) next.tn.set(e.id, e);
    const put = (m, k, r) => { if (k) (m.get(k) || m.set(k, []).get(k)).push(r); };
    if (has("tn_contract")) for (const r of db.prepare("SELECT contract, supplier, type, descr, begin, expire, amount FROM tn_contract").all()) put(next.contracts, orgKey(r.supplier), r);
    if (has("tn_incentive")) for (const r of db.prepare("SELECT company, landed, capital, jobs_new jobs, type, county, total, status FROM tn_incentive").all()) put(next.grants, orgKey(r.company), r);
    if (has("tn_lobby_employer")) for (const r of db.prepare("SELECT employer_id id, name, city, state, year FROM tn_lobby_employer").all()) put(next.employers, orgKey(r.name), r);
    return (memo = next);
  };
  const committee = has("fec_committee") ? db.prepare("SELECT name FROM fec_committee WHERE cmte_id = ?") : null;

  // ---- which names on file fit what was typed ----
  function addresses(q, limit = 8) {
    const words = wordsOf([streetQuery(q)]).split(" ").filter(Boolean);
    if (!words.length) return [];
    return ixAll("SELECT s.id, s.line, s.city, s.state, s.zip, s.names, s.total, s.n FROM sfts JOIN spot s ON s.id = sfts.rowid WHERE sfts MATCH ? ORDER BY s.total DESC LIMIT ?", words.map((w) => `"${w}"*`).join(" "), limit);
  }
  function matched(q) {
    const f = (kind, n) => (names.find(kind, q, n) || []).map((x) => ({ ...x, kind, id: `${kind}:${x.key}` }));
    const m = { donor: f("donor", 60), localdonor: f("localdonor", 30), state: f("state", 12), cand: f("cand", 8), cmte: f("cmte", 8), local: f("local", 12), company: f("company", 12), payee: f("payee", 20), lobbyist: f("lobbyist", 10), legislator: f("legislator", 8), result: f("result", 10), official: f("official", 12), listed: f("listed", 12), penalized: f("penalized", 12), fined: f("fined", 8), fedcase: f("fedcase", 12), usmember: f("usmember", 6), lobbygiver: f("lobbygiver", 12),
      addr: looksLikeAddress(q) ? addresses(q).map((s) => ({ kind: "addr", id: `addr:${s.id}`, key: String(s.id), name: [s.line, s.city, s.state, s.zip].filter(Boolean).join(", ").replace(", " + s.zip, " " + s.zip), total: s.total, n: s.n, names: s.names })) : [] };
    return m;
  }
  const sub = (e) => ({ donor: [e.employer, e.state].filter(Boolean).join(" · "), localdonor: [e.employer, e.accounts && `${e.accounts} local account${e.accounts === 1 ? "" : "s"}`].filter(Boolean).join(" · "),
    state: [e.kind === "pac" ? "PAC" : e.office, e.district && `district ${Number(e.district) || e.district}`, e.party].filter(Boolean).join(" · "), cand: [e.office === "H" ? `U.S. House ${e.state}-${e.district}` : e.office === "S" ? `U.S. Senate, ${e.state}` : e.office === "P" ? "President" : e.state, e.party].filter(Boolean).join(" · "),
    cmte: [e.type, e.state].filter(Boolean).join(" · "), local: [e.office, e.county && `${e.county} County`].filter(Boolean).join(" · "),
    company: [e.paid > 0 && "paid by the state", e.contracts > 0 && `${e.contracts} contract${e.contracts === 1 ? "" : "s"}`, e.grants > 0 && "state grant", e.lobby && "employs lobbyists"].filter(Boolean).join(" · "), payee: `${e.n} payment${e.n === 1 ? "" : "s"} from campaigns`,
    lobbyist: [e.city, e.state].filter(Boolean).join(", "), legislator: [e.role, e.district, e.party].filter(Boolean).join(" · "), result: [e.party, `${e.n} race${e.n === 1 ? "" : "s"}`].filter(Boolean).join(" · "),
    official: [e.position, e.county && `${e.county} County`, e.year && `latest statement ${e.year}`].filter(Boolean).join(" · "), listed: `named in ${e.n} statement${e.n === 1 ? "" : "s"} of interests`,
    penalized: `${e.n} line${e.n === 1 ? "" : "s"} in the Registry’s minutes`, fined: `${e.n} fine${e.n === 1 ? "" : "s"} for late or missing reports`, fedcase: e.type === "adr" ? `dispute resolution ${e.no}` : `matter under review ${e.no}`,
    usmember: [e.chamber === "S" ? "U.S. Senate" : `U.S. House, TN-${e.district}`, e.party].filter(Boolean).join(" · "), lobbygiver: [e.registrant && e.registrant !== e.name ? e.registrant : "", `${e.n} gift${e.n === 1 ? "" : "s"} reported to Tennessee members and committees`].filter(Boolean).join(" · "), addr: `${e.names} name${e.names === 1 ? "" : "s"} gave from here` }[e.kind] || "");

  // ---- everything on file under those names ----
  // opts: cycle (the app's period), cap (rows per section), only (Set of matched ids to keep), sections (Set of section ids)
  function gather(m, { cycle = "", cap = 400, only = null, sections = null } = {}) {
    const L = lookups(), out = new Map(SECTIONS.map(([id, title]) => [id, { id, title, count: 0, total: 0, rows: [] }]));
    const keep = (list) => (only ? list.filter((e) => only.has(e.id)) : list), want = (s) => !sections || sections.has(s);
    const push = (s, rows, count, total) => { const sec = out.get(s); sec.rows.push(...rows); sec.count += count ?? rows.length; sec.total += total || 0; };
    const inCycle = (day, year) => !cycle || cycleOf(day || "", year) === cycle;

    if (want("gave")) {
      // federal and state gifts by the matched donors
      const donors = keep(m.donor);
      if (donors.length) {
        const keys = json(donors.map((d) => d.key)), where = `donor_key IN (SELECT value FROM json_each(?)) AND kind = 'contribution' AND memo = 0${cycle ? ` AND ${giftCycleSql()} = '${cycle}'` : ""}`;
        const agg = db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(amount), 0) total FROM contributions WHERE ${where}`).get(keys);
        push("gave", db.prepare(`SELECT source, donor_key dk, donor_name name, recipient_id rid, recipient_name rname, date, amount, employer, city, state FROM contributions WHERE ${where} ORDER BY date DESC LIMIT ?`).all(keys, cap).map((r) => ({
          s: "gave", ent: `donor:${r.dk}`, date: r.date || "", who: r.name, other: tidy((r.source === "tn" ? L.tn.get(r.rid)?.name : committee?.get(r.rid)?.name) || r.rname || r.rid || ""), what: [r.source === "fec" ? "gift to a federal committee" : "gift to a state account", r.employer && `employer: ${tidy(r.employer)}`].filter(Boolean).join(" · "),
          amount: r.amount, src: r.source === "fec" ? "federal" : "state", place: [r.city, r.state].filter(Boolean).join(", "), open: { kind: r.source === "fec" ? "cmte" : "state", id: r.rid } })), agg.n, agg.total);
      }
      // county and city gifts
      const local = keep(m.localdonor);
      if (local.length && has("local_item")) {
        const keys = json(local.map((d) => d.key)), where = `i.norm IN (SELECT value FROM json_each(?)) AND i.kind IN ('contribution','inkind') AND i.review IN ${COUNTED}${cycle ? ` AND ${localCycleSql("i", "d")} = '${cycle}'` : ""}`, from = "local_item i JOIN local_source s ON s.sub = i.sub LEFT JOIN local_filer f ON f.filer_id = i.filer_id LEFT JOIN local_doc d ON d.doc_id = i.doc_id";
        const agg = db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(i.amount), 0) total FROM ${from} WHERE ${where}`).get(keys);
        push("gave", db.prepare(`SELECT i.name, i.norm, i.kind, i.date, i.amount, i.city, i.state, i.employer, i.filer_id rid, COALESCE(f.display, i.recipient) rname, f.office, COALESCE(f.county, s.county) county FROM ${from} WHERE ${where} ORDER BY i.date DESC LIMIT ?`).all(keys, cap).map((r) => ({
          s: "gave", ent: `localdonor:${r.norm}`, date: DAY.test(r.date || "") ? r.date : "", who: r.name, other: tidy(r.rname || ""), what: [r.kind === "inkind" ? "in-kind gift to a county or city account" : "gift to a county or city account", r.office, r.county && `${r.county} County`].filter(Boolean).join(" · "),
          amount: r.amount, src: "local", place: [r.city, r.state].filter(Boolean).join(", "), open: r.rid ? { kind: "local", id: r.rid } : null })), agg.n, agg.total);
      }
      // gifts by people who list a matched company as their employer (state candidates; the company's own gifts are above, under its name)
      const companies = keep(m.company);
      if (companies.length) {
        const rows = ixAll(`SELECT g.rid, g.date, g.amount, g.dk, g.name, g.okey, g.employer FROM gift g WHERE g.okey IN (SELECT value FROM json_each(?)) AND g.self = 0 ORDER BY g.date DESC`, json(companies.map((c) => c.key))).filter((g) => inCycle(g.date));
        push("gave", rows.slice(0, cap).map((g) => ({ s: "gave", ent: `company:${g.okey}`, date: g.date || "", who: g.name, other: tidy(L.tn.get(g.rid)?.name || g.rid), what: `gift to a state candidate by someone who lists ${tidy(g.employer || "it")} as employer`, amount: g.amount, src: "state", place: "", open: { kind: "state", id: g.rid } })), rows.length, rows.reduce((a, g) => a + g.amount, 0));
      }
      // gifts that came from a matched street address
      const spots = keep(m.addr);
      if (spots.length) {
        const rows = ixAll(`SELECT g.spot, g.src, g.dk, g.name, g.unit, g.rid, g.date, g.cyc, g.amount, s.line, s.city, s.state, s.zip FROM sgift g JOIN spot s ON s.id = g.spot WHERE g.spot IN (SELECT value FROM json_each(?))${cycle ? " AND g.cyc = ?" : ""} ORDER BY g.date DESC`, ...[json(spots.map((s) => Number(s.key))), ...(cycle ? [cycle] : [])]);
        const filer = has("local_filer") ? db.prepare("SELECT display FROM local_filer WHERE filer_id = ?") : null;
        push("gave", rows.slice(0, cap).map((g) => ({ s: "gave", ent: `addr:${g.spot}`, date: g.date || "", who: g.name, other: tidy((g.src === "tn" ? L.tn.get(g.rid)?.name : filer?.get(g.rid)?.display) || g.rid || ""), what: `${g.src === "tn" ? "gift to a state account" : "gift to a county or city account"}, from this address${g.unit ? ` (unit ${g.unit})` : ""}`,
          amount: g.amount, src: g.src === "tn" ? "state" : "local", place: `${g.line}, ${g.city}, ${g.state} ${g.zip}`, open: g.src === "tn" ? { kind: "state", id: g.rid } : g.rid ? { kind: "local", id: g.rid } : null })), rows.length, rows.reduce((a, g) => a + g.amount, 0));
      }
    }

    // what the matched accounts raised and spent: the stored figures every page shows (server/rollup.js)
    if (want("got") && rollup) {
      const line = (e, kind, id, label) => {
        for (const r of rollup.cyclesOf(kind, id) || []) {
          if ((cycle && r.cycle !== cycle) || !(r.gifts || r.payments || r.reports)) continue;
          const when = r.cycle ? `${Number(r.cycle) - 1}–${r.cycle}` : "no date", said = (v) => (v == null ? "" : ` · reports say $${Math.round(v).toLocaleString("en-US")}, ${r.reports} of ${r.listed} read`);
          const rows = [];
          if (r.gifts || r.reportedIn != null) rows.push({ s: "got", ent: e.id, date: r.last || "", who: e.name, other: label, what: `raised in ${when}, listed by name${said(r.reportedIn)}`, amount: r.itemizedIn, src: kind === "fec" ? "federal" : kind === "tn" ? "state" : "local", place: "", open: { kind: e.kind, id: e.key } });
          if (r.payments || r.reportedOut != null) rows.push({ s: "got", ent: e.id, date: r.last || "", who: e.name, other: label, what: `spent in ${when}, listed by name${said(r.reportedOut)}`, amount: r.itemizedOut, src: kind === "fec" ? "federal" : kind === "tn" ? "state" : "local", place: "", open: { kind: e.kind, id: e.key } });
          push("got", rows, rows.length, 0);
        }
      };
      for (const e of keep(m.state)) line(e, "tn", e.key, e.kind === "pac" ? "state PAC" : "state account");
      for (const e of keep(m.cmte)) line(e, "fec", e.key, "federal committee");
      for (const e of keep(m.cand)) { line(e, "fec", e.key, "federal candidate, as the FEC totals it"); if (e.pcc) line(e, "fec", e.pcc, "the candidate’s own committee"); }
      for (const e of keep(m.local)) line(e, "local", e.key, "county or city account");
    }

    if (want("paid")) {
      const payees = keep(m.payee);
      if (payees.length) {
        const who = names.handle() ? names.handle().prepare("SELECT name FROM who WHERE src = ? AND id = ?") : null;
        const rows = ixAll(`SELECT src, fid, cyc, date, amount, pkey, payee, purpose, cat FROM pay WHERE pkey IN (SELECT value FROM json_each(?))${cycle ? " AND cyc = ?" : ""} ORDER BY date DESC`, ...[json(payees.map((p) => p.key)), ...(cycle ? [cycle] : [])]);
        push("paid", rows.slice(0, cap).map((p) => ({ s: "paid", ent: `payee:${p.pkey}`, date: p.date || "", who: p.payee, other: tidy(who?.get(p.src, p.fid)?.name || p.fid), what: [p.purpose || "payment from a campaign", p.cat].filter(Boolean).join(" · "), amount: p.amount, src: p.src === "fec" ? "federal" : "state", place: "", open: p.src === "tn" ? { kind: "state", id: p.fid } : { kind: "cmte", id: p.fid } })),
          rows.length, rows.reduce((a, p) => a + p.amount, 0));
      }
      // the state checkbook: what the state paid a matched company, by fiscal year (July to June, named by the year it ends)
      const companies = keep(m.company);
      if (companies.length && has("tn_payment")) {
        const rows = db.prepare(`SELECT vendor, okey, fy, amount FROM tn_payment WHERE okey IN (SELECT value FROM json_each(?))${cycle ? " AND fy IN (?, ?)" : ""} ORDER BY fy DESC, amount DESC`).all(...[json(companies.map((c) => c.key)), ...(cycle ? [Number(cycle) - 1, Number(cycle)] : [])]);
        push("paid", rows.slice(0, cap).map((p) => ({ s: "paid", ent: `company:${p.okey}`, date: `${p.fy}-06-30`, who: p.vendor, other: "State of Tennessee", what: `state checkbook, fiscal year ${p.fy}`, amount: p.amount, src: "public", place: "", open: { kind: "company", id: p.okey } })), rows.length, rows.reduce((a, p) => a + p.amount, 0));
      }
    }

    if (want("deal")) for (const c of keep(m.company)) {
      const contracts = (L.contracts.get(c.key) || []).filter((r) => !cycle || (String(r.begin || "").slice(0, 4) <= cycle && String(r.expire || "9999").slice(0, 4) >= String(Number(cycle) - 1)));
      push("deal", contracts.map((r) => ({ s: "deal", ent: c.id, date: r.begin || "", who: r.supplier, other: "State of Tennessee", what: [`state contract ${r.contract}`, r.type, r.descr, r.expire && `to ${r.expire}`].filter(Boolean).join(" · "), amount: r.amount, src: "public", place: "", open: { kind: "company", id: c.key } })), contracts.length, contracts.reduce((a, r) => a + (r.amount || 0), 0));
      const grants = (L.grants.get(c.key) || []).filter((r) => inCycle(r.landed));
      push("deal", grants.map((r) => ({ s: "deal", ent: c.id, date: r.landed || "", who: r.company, other: "State of Tennessee", what: ["state incentive grant", r.type, r.county && `${r.county} County`, r.jobs && `${r.jobs} new jobs promised`, r.status].filter(Boolean).join(" · "), amount: r.total, src: "public", place: "", open: { kind: "company", id: c.key } })), grants.length, grants.reduce((a, r) => a + (r.total || 0), 0));
    }

    if (want("filed")) {
      const state = keep(m.state);
      if (state.length && has("tn_report_list")) {
        const rows = db.prepare("SELECT tn_id, report_id, election, report_name, amended, submitted FROM tn_report_list WHERE tn_id IN (SELECT value FROM json_each(?))").all(json(state.map((e) => e.key)))
          .map((r) => ({ ...r, day: isoDay(r.submitted) })).filter((r) => !cycle || cycleOf(reportYear(r)) === cycle).sort((a, b) => b.day.localeCompare(a.day));
        const nameOf = new Map(state.map((e) => [e.key, e]));
        push("filed", rows.slice(0, cap).map((r) => ({ s: "filed", ent: `state:${r.tn_id}`, date: r.day, who: nameOf.get(r.tn_id)?.name || r.tn_id, other: "Registry of Election Finance", what: [r.report_name || "report", r.amended === "Y" && "amended"].filter(Boolean).join(" · "), amount: null, src: "state", place: "", open: { kind: "state", id: r.tn_id } })), rows.length, 0);
      }
      const local = keep(m.local);
      if (local.length && has("local_doc")) {
        const rows = db.prepare(`SELECT d.doc_id, d.filer_id, d.name, d.doc_type, d.kind, d.submitted, d.extract_status status, f.display, COALESCE(f.county, s.county) county FROM local_doc d JOIN local_source s ON s.sub = d.sub LEFT JOIN local_filer f ON f.filer_id = d.filer_id
          WHERE d.filer_id IN (SELECT value FROM json_each(?)) ORDER BY d.submitted DESC`).all(json(local.map((e) => e.key))).filter((r) => inCycle(String(r.submitted || "").slice(0, 10)));
        push("filed", rows.slice(0, cap).map((r) => ({ s: "filed", ent: `local:${r.filer_id}`, date: String(r.submitted || "").slice(0, 10), who: r.display, other: `${r.county} County Election Commission`, what: [r.name || r.doc_type, r.kind === "interim" && "late contribution report", r.status === "done" ? "read" : r.kind === "cfd" || r.kind === "interim" ? "not read yet" : ""].filter(Boolean).join(" · "), amount: null, src: "local", place: "", open: { kind: "local", id: r.filer_id } })), rows.length, 0);
      }
      // late contribution reports typed in at the Registry, under the filer's name as written there
      if (state.length && has("tn_late_report")) {
        const all = db.prepare("SELECT id, name, submitted FROM tn_late_report").all(), wanted = new Set(state.map((e) => wordsOf([e.name])));
        const rows = all.filter((r) => wanted.has(wordsOf([r.name])) && inCycle(r.submitted)).sort((a, b) => String(b.submitted).localeCompare(String(a.submitted)));
        const idOf = new Map(state.map((e) => [wordsOf([e.name]), e]));
        push("filed", rows.slice(0, cap).map((r) => ({ s: "filed", ent: idOf.get(wordsOf([r.name]))?.id, date: r.submitted || "", who: r.name, other: "Registry of Election Finance", what: "late contribution report, typed in online", amount: null, src: "state", place: "", open: { kind: "localdoc", id: lateDocId(r.id) } })), rows.length, 0);
      }
    }

    if (want("ran")) {
      const ran = keep(m.result);
      if (ran.length && has("tn_result")) {
        const rows = db.prepare("SELECT election, etype, office, candidate, MAX(party) party, SUM(votes) votes, COUNT(*) counties FROM tn_result WHERE candidate IN (SELECT value FROM json_each(?)) GROUP BY election, etype, office, candidate ORDER BY election DESC").all(json(ran.map((e) => e.key))).filter((r) => inCycle(isoDay(r.election)));
        const all = db.prepare("SELECT SUM(votes) votes FROM tn_result WHERE election = ? AND etype = ? AND office = ?");
        push("ran", rows.map((r) => { const cast = all.get(r.election, r.etype, r.office)?.votes || 0; return { s: "ran", ent: `result:${r.candidate}`, date: isoDay(r.election), who: r.candidate, other: [r.office, r.etype].filter(Boolean).join(" · "), what: `${Number(r.votes).toLocaleString("en-US")} votes${cast ? `, ${Math.round((r.votes / cast) * 1000) / 10}% of those cast` : ""}${r.counties > 1 ? ` across ${r.counties} counties` : ""}`, amount: null, votes: r.votes, src: "state", place: "", open: { kind: "result", id: r.candidate } }; }), rows.length, 0);
      }
    }

    if (want("votes") && bills) for (const e of keep(m.legislator)) {
      if (!/^p\d+$/.test(e.key)) continue;
      const v = bills.votesOf?.(Number(e.key.slice(1)), { limit: cap, cycle });
      if (v) push("votes", v.rows.map((r) => ({ s: "votes", ent: e.id, date: r.date, who: e.name, other: [r.number, r.title].filter(Boolean).join(": ").slice(0, 220), what: `voted ${r.vote} · ${r.chamber === "S" ? "Senate" : "House"} floor, ${r.yeas}–${r.nays}${r.passed ? ", passed" : ", failed"}`, amount: null, src: "state", place: "", open: { kind: "bill", id: r.bill } })), v.n, 0);
    }

    if (want("lobby")) {
      const registered = (key) => { const c = cacheGet(key); return c?.years ? c.years.flatMap((y) => y.items.map((i) => ({ year: y.year, ...i }))) : null; };
      for (const e of keep(m.lobbyist)) {
        const clients = registered(`lobby:lob:v1:${e.key}`);
        push("lobby", [{ s: "lobby", ent: e.id, date: "", who: e.name, other: "Tennessee Ethics Commission", what: `registered lobbyist${e.city ? `, ${e.city}` : ""}${clients ? "" : " · open the lobbyist to load who they lobby for"}`, amount: null, src: "state", place: [e.city, e.state].filter(Boolean).join(", "), open: { kind: "lobbyist", id: e.key } },
          ...(clients || []).filter((c) => inCycle(`${c.year}-01-01`)).map((c) => ({ s: "lobby", ent: e.id, date: c.year ? `${c.year}-01-01` : "", who: e.name, other: tidy(c.name), what: `registered to lobby for this employer in ${c.year || "a year not given"}`, amount: null, src: "state", place: "", open: { kind: "lobbyist", id: e.key } }))]);
      }
      for (const c of keep(m.company)) for (const emp of L.employers.get(c.key) || []) {
        const people = registered(`lobby:emp:v1:${emp.id}`);
        push("lobby", [{ s: "lobby", ent: c.id, date: emp.year ? `${emp.year}-01-01` : "", who: emp.name, other: "Tennessee Ethics Commission", what: `employs lobbyists, registered ${emp.year || ""}${people ? "" : " · open the employer to load its lobbyists"}`.trim(), amount: null, src: "state", place: [emp.city, emp.state].filter(Boolean).join(", "), open: { kind: "employer", id: emp.id } },
          ...(people || []).filter((p) => inCycle(`${p.year}-01-01`)).map((p) => ({ s: "lobby", ent: c.id, date: p.year ? `${p.year}-01-01` : "", who: emp.name, other: tidy(p.name), what: `this lobbyist was registered for it in ${p.year || "a year not given"}`, amount: null, src: "state", place: "", open: { kind: "employer", id: emp.id } }))]);
      }
    }
    // statements of interests: the ones a matched local official filed, and the ones that name a matched company, bank or lender
    if (want("interest") && has("tn_interest")) {
      const inYear = (y) => !cycle || cycleOf(`${y}`) === cycle;
      const officials = keep(m.official);
      if (officials.length) {
        const rows = db.prepare("SELECT fid, pid, name, position, county, year, filed, items, read_at FROM tn_interest WHERE pid IN (SELECT value FROM json_each(?)) ORDER BY year DESC").all(json(officials.map((o) => o.key))).filter((r) => inYear(r.year));
        push("interest", rows.slice(0, cap).map((r) => ({ s: "interest", ent: `official:${r.pid}`, date: r.filed || "", who: r.name, other: "Tennessee Ethics Commission", what: [`statement of interests for ${r.year}`, r.position, r.county && `${r.county} County`, r.read_at ? (r.items ? `names ${r.items} source${r.items === 1 ? "" : "s"}` : "names nothing") : "not read yet"].filter(Boolean).join(" · "), amount: null, src: "local", place: "", open: { kind: "interest", id: r.fid } })), rows.length, 0);
      }
      const listed = keep(m.listed);
      if (listed.length) {
        const rows = db.prepare(`SELECT i.fid, i.section, i.name, i.detail, COALESCE(i.okey, i.name) k, t.name official, t.position, t.county, t.year, t.filed FROM tn_interest_item i JOIN tn_interest t ON t.fid = i.fid
          WHERE COALESCE(i.okey, i.name) IN (SELECT value FROM json_each(?)) ORDER BY t.year DESC, t.name`).all(json(listed.map((o) => o.key))).filter((r) => inYear(r.year));
        push("interest", rows.slice(0, cap).map((r) => ({ s: "interest", ent: `listed:${r.k}`, date: r.filed || "", who: r.name, other: r.official, what: [`${r.section}: named in the ${r.year} statement of this ${r.position || "official"}`, r.county && `${r.county} County`, r.detail].filter(Boolean).join(" · "), amount: null, src: "local", place: "", open: { kind: "interest", id: r.fid } })), rows.length, 0);
      }
    }
    // Congress: a matched member's votes and House disclosure reports, and a matched lobbyist's or firm's reported gifts
    const cy = cycle ? [String(Number(cycle) - 1), cycle] : null;
    if (has("us_vote_cast")) for (const e of keep(m.usmember)) {
      if (want("votes")) {
        const n = db.prepare(`SELECT COUNT(*) n FROM us_vote_cast WHERE member = ?${cy ? " AND year IN (?, ?)" : ""}`).get(...[e.key, ...(cy || [])]).n;
        const rows = db.prepare(`SELECT v.chamber, v.number, v.date, v.question, v.bill, v.title, v.result, v.yeas, v.nays, v.url, c.vote FROM us_vote_cast c JOIN us_vote v ON v.chamber = c.chamber AND v.year = c.year AND v.number = c.number WHERE c.member = ?${cy ? " AND c.year IN (?, ?)" : ""} ORDER BY v.date DESC, v.number DESC LIMIT ?`).all(...[e.key, ...(cy || []), cap]);
        push("votes", rows.map((r) => ({ s: "votes", ent: e.id, date: r.date || "", who: e.name, other: [r.bill, r.question, r.title].filter(Boolean).join(" · ").slice(0, 220), what: `voted ${/^(Yea|Aye)$/.test(r.vote) ? "yes" : /^(Nay|No)$/.test(r.vote) ? "no" : String(r.vote).toLowerCase()} · ${r.chamber === "S" ? "Senate" : "House"} vote ${r.number}, ${r.yeas}–${r.nays}, ${String(r.result).toLowerCase()}`, amount: null, src: "federal", place: "", open: { kind: "link", id: r.url } })), n, 0);
      }
      if (want("filed") && e.last && has("us_disclosure")) {
        const rows = db.prepare(`SELECT year, doc, kind, name, seat, filed, url FROM us_disclosure WHERE UPPER(last) = UPPER(?) AND member = 1${cy ? " AND year IN (?, ?)" : ""} ORDER BY filed DESC`).all(...[e.last, ...(cy || [])]);
        const what = { P: "report of a stock or other trade", O: "annual financial disclosure report", A: "amended financial disclosure report", X: "request for more time to file a financial disclosure", C: "candidate’s financial disclosure report" };
        push("filed", rows.slice(0, cap).map((r) => ({ s: "filed", ent: e.id, date: r.filed || "", who: r.name, other: "Clerk of the U.S. House", what: `${what[r.kind] || "financial disclosure report"} · report year ${r.year} · ${r.seat}`, amount: null, src: "federal", place: "", open: { kind: "link", id: r.url } })), rows.length, 0);
      }
    }
    if (want("gave") && has("us_ld203")) {
      const givers = keep(m.lobbygiver);
      if (givers.length) {
        const rows = db.prepare(`SELECT COALESCE(NULLIF(lobbyist, ''), registrant) giver, registrant, payee, honoree, amount, date, year, tn_name, how, src, fetched FROM us_ld203 WHERE COALESCE(counted, 1) = 1 AND COALESCE(NULLIF(lobbyist, ''), registrant) IN (SELECT value FROM json_each(?))${cy ? " AND year IN (?, ?)" : ""} ORDER BY date DESC`).all(...[json(givers.map((g) => g.key)), ...(cy || [])]);
        push("gave", rows.slice(0, cap).map((r) => ({ s: "gave", ent: `lobbygiver:${r.giver}`, date: r.date || "", who: r.giver, other: r.payee || r.tn_name, what: [`gift a federal lobbyist reported (form LD-203, ${r.year})`, r.registrant && r.registrant !== r.giver && `for ${r.registrant}`, r.honoree && `naming ${r.honoree}`, `counted for ${r.tn_name}`, r.src === "lda" ? `from LDA.gov, retrieved ${r.fetched || "on an unrecorded day"}: the Senate Office of Public Records cannot vouch for the data or analyses derived from these data after the data have been retrieved from LDA.gov` : "from the Clerk of the House’s file"].filter(Boolean).join(" · "), amount: r.amount, src: "federal", place: "", open: { kind: "congress", id: "lobbyists" } })), rows.length, rows.reduce((a, r) => a + (r.amount || 0), 0));
      }
    }
    // penalties and cases: the Registry's votes on a matched name, and the FEC's fines and enforcement cases
    if (want("enforce")) {
      const WORD = { assessed: "penalty assessed", reduced: "penalty reduced", rescinded: "penalty taken back", upheld: "penalty left standing", "no action": "no action taken", "show cause": "show-cause notice issued", referred: "referred elsewhere", continued: "put off to a later meeting" };
      const pen = keep(m.penalized);
      if (pen.length && has("tn_penalty")) {
        const rows = db.prepare("SELECT meeting, cases, name, kind, amount, total, violation, section, sure FROM tn_penalty WHERE name IN (SELECT value FROM json_each(?)) ORDER BY meeting DESC").all(json(pen.map((p) => p.key))).filter((r) => inCycle(r.meeting));
        push("enforce", rows.slice(0, cap).map((r) => ({ s: "enforce", ent: `penalized:${r.name}`, date: r.meeting || "", who: r.name, other: "Registry of Election Finance", what: [WORD[r.kind] || r.kind, r.cases && `case ${r.cases}`, r.violation ? `for ${r.violation}` : r.section, !r.sure && "the reader of the minutes was unsure"].filter(Boolean).join(" · "), amount: r.kind === "assessed" || r.kind === "reduced" || r.kind === "upheld" ? r.total ?? r.amount : null, src: "state", place: "", open: { kind: "penalty", id: r.name } })),
          rows.length, rows.reduce((a, r) => a + (r.kind === "assessed" ? r.total ?? r.amount ?? 0 : 0), 0));
      }
      const fined = keep(m.fined);
      if (fined.length && has("fec_fine")) {
        const rows = db.prepare("SELECT no, cmte_id, name, report, year, amount, late, paid FROM fec_fine WHERE cmte_id IN (SELECT value FROM json_each(?)) ORDER BY CAST(year AS INTEGER) DESC").all(json(fined.map((f) => f.key))).filter((r) => !cycle || cycleOf(`${r.year}`) === cycle);
        push("enforce", rows.slice(0, cap).map((r) => ({ s: "enforce", ent: `fined:${r.cmte_id}`, date: r.year ? `${r.year}-12-31` : "", who: r.name, other: "Federal Election Commission", what: `fine for a report ${r.late === "N" ? "not filed" : "filed late"} · ${r.report} ${r.year} · ${r.paid === "Y" ? "paid" : r.paid === "P" ? "partly paid" : "not paid"} · AF ${r.no}`, amount: r.amount, src: "federal", place: "", open: { kind: "link", id: `https://www.fec.gov/data/legal/administrative-fine/${r.no}/` } })), rows.length, rows.reduce((a, r) => a + (r.amount || 0), 0));
      }
      const cases = keep(m.fedcase);
      if (cases.length && has("fec_case")) {
        const get = db.prepare("SELECT * FROM fec_case WHERE type = ? AND no = ?"), rows = cases.map((c) => get.get(...c.key.split(":"))).filter((r) => r && inCycle(r.closed || r.opened));
        push("enforce", rows.slice(0, cap).map((r) => ({ s: "enforce", ent: `fedcase:${r.type}:${r.no}`, date: r.closed || r.opened || "", who: r.name, other: "Federal Election Commission", what: [`${r.type === "adr" ? "dispute resolution case" : "enforcement case"} ${r.no}`, ...(() => { try { return JSON.parse(r.outcomes || "[]").slice(0, 2); } catch { return []; } })(), r.closed ? "closed" : "open"].join(" · "), amount: r.penalty || null, src: "federal", place: "", open: { kind: "link", id: r.url } })), rows.length, rows.reduce((a, r) => a + (r.penalty || 0), 0));
      }
    }
    return [...out.values()].map((s) => ({ ...s, total: round(s.total), shown: Math.min(s.rows.length, s.count), rows: s.rows }));
  }

  const building = (res) => fail(res, 503, "The name index is being built. Try again in a minute.");
  const asked = (req) => {
    const q = qstr(req.query.q).slice(0, 120), cycle = isCycle(qstr(req.query.cycle)) ? qstr(req.query.cycle) : "";
    const only = qstr(req.query.only) ? new Set(qstr(req.query.only).split("|").filter(Boolean).slice(0, 60)) : null, sections = qstr(req.query.sections) ? new Set(qstr(req.query.sections).split(",")) : null;
    return { q, cycle, only, sections };
  };

  // the names that fit, by kind: what the search box offers
  app.get("/api/search", (req, res) => {
    const q = qstr(req.query.q).slice(0, 120);
    if (q.length < 2) return res.json({ q, groups: [] });
    if (!names.ready()) return building(res);
    const m = matched(q), n = Math.min(12, Math.max(1, Number(req.query.limit) || 5));
    res.json({ q, groups: Object.entries(m).filter(([, list]) => list.length).map(([kind, list]) => ({ kind, title: KIND[kind], total: list.length, items: list.slice(0, n).map((e) => ({ id: e.id, key: e.key, name: e.name, sub: sub(e), total: e.total ?? null })) })) });
  });

  // everything on file under what was typed
  app.get("/api/profile", (req, res) => {
    const a = asked(req);
    if (a.q.length < 2) return fail(res, 400, "Type a name, a company or a street address (at least two letters).");
    if (!names.ready()) return building(res);
    const m = matched(a.q), sections = gather(m, { cycle: a.cycle, only: a.only, sections: a.sections, cap: Math.min(1000, Math.max(50, Number(req.query.cap) || 400)) });
    res.json({ q: a.q, period: periodOf(a.cycle), builtAt: names.state.builtAt, address: looksLikeAddress(a.q),
      matched: Object.entries(m).filter(([, list]) => list.length).map(([kind, list]) => ({ kind, title: KIND[kind], items: list.map((e) => ({ id: e.id, key: e.key, name: e.name, sub: sub(e), total: e.total ?? null })) })),
      sections: sections.map((s) => ({ id: s.id, title: s.title, count: s.count, total: s.total, shown: s.rows.length, rows: s.rows })),
      note: "Federal gifts carry no street address, so an address finds state, county and city gifts only. A name can belong to more than one person: use the matched names to keep the ones you mean." });
  });

  // the same, whole, as a spreadsheet file
  app.get("/api/profile.csv", (req, res) => {
    const a = asked(req);
    if (a.q.length < 2) return fail(res, 400, "Type a name, a company or a street address (at least two letters).");
    if (!names.ready()) return building(res);
    const m = matched(a.q), sections = gather(m, { cycle: a.cycle, only: a.only, sections: a.sections, cap: 100_000 });
    const label = new Map(Object.values(m).flat().map((e) => [e.id, `${KIND[e.kind]}: ${e.name}`])), min = Number(req.query.min) || 0, text = qstr(req.query.text).toUpperCase(), src = qstr(req.query.src);
    const lines = [CSV_HEAD.join(",")];
    for (const s of sections) for (const r of s.rows) {
      if ((min && !(Math.abs(r.amount || 0) >= min)) || (src && r.src !== src) || (text && !`${r.who} ${r.other} ${r.what} ${r.place}`.toUpperCase().includes(text))) continue;
      lines.push([s.title, r.date, r.who, r.other, r.what, r.amount ?? "", r.src, r.place, label.get(r.ent) || ""].map(csvCell).join(","));
    }
    res.setHeader?.("content-type", "text/csv; charset=utf-8");
    res.setHeader?.("content-disposition", `attachment; filename="on-file-${a.q.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "search"}${a.cycle ? `-${a.cycle}` : ""}.csv"`);
    res.send(`\uFEFF${lines.join("\n")}\n`);
  });
  return { matched, gather };
}
