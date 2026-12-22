// Builds the name index (see server/names.js) from the stored records, in its own process: adding up
// every donor's giving takes several seconds and would freeze the app.
//
//   node server/names-build.js <database> <output file>
//
// Reads the database, never writes to it. Prints one line of JSON.
import { DatabaseSync } from "node:sqlite";
import { wordsOf } from "./names.js";
import { mergeDonorGroups } from "./identity.js";
import { buildGifts } from "./paid.js";
import { buildFlows, pacKinds } from "./flows.js";
import { buildAddresses } from "./address.js";
import { buildRollup } from "./rollup.js";
import { buildPlaces, profileBlocks } from "./profile.js";
import { parseLocal, nameKey, compatible, weigh, isPlaceholder } from "./merge.js";

const [from, to] = process.argv.slice(2), t0 = Date.now();
const src = new DatabaseSync(from, { readOnly: true }), out = new DatabaseSync(to);
src.exec("PRAGMA busy_timeout = 8000; PRAGMA temp_store = MEMORY;");
out.exec(`PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF;
  CREATE TABLE names (id INTEGER PRIMARY KEY, key TEXT NOT NULL, name TEXT, total REAL, n INTEGER, info TEXT, words TEXT);
  CREATE VIRTUAL TABLE fts USING fts5(words, content='', prefix='2 3 4', tokenize='unicode61 remove_diacritics 2');
  CREATE TABLE meta (kind TEXT PRIMARY KEY, lo INTEGER, hi INTEGER);
  BEGIN;`);
const insName = out.prepare("INSERT INTO names (id, key, name, total, n, info, words) VALUES (?, ?, ?, ?, ?, ?, ?)");
const insWord = out.prepare("INSERT INTO fts (rowid, words) VALUES (?, ?)");
const has = new Set(src.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name));
let id = 0;
const counts = {};
// Each kind is one block of ids, and within a block the most important comes first. A search reads
// matches in id order, so the first few it meets are the ones to show, however many there are.
function block(kind, rows) {
  const lo = id + 1;
  for (const r of rows) {
    const words = wordsOf(r.names || [r.name]);
    if (!words) continue;
    id++;
    insName.run(id, String(r.key), r.name || "", r.total ?? null, r.n ?? null, JSON.stringify(r.info || {}), words);
    insWord.run(id, words);
  }
  out.prepare("INSERT INTO meta VALUES (?, ?, ?)").run(kind, lo, id);
  counts[kind] = id - lo + 1;
}

// ---- one figure per account and cycle, which every page reads (server/rollup.js) ----
const rollup = buildRollup(src, out, has);
const received = new Map(); // itemized money on file over every year, by committee or state account
for (const r of out.prepare("SELECT src, id, SUM(in_item) total, SUM(n_in) n FROM roll WHERE src IN ('fec', 'tn') GROUP BY src, id HAVING SUM(n_in) > 0").iterate()) received.set(`${r.src}|${r.id}`, r);
const got = (source, key) => received.get(`${source}|${key}`);
const byMoney = (a, b) => (b.total || 0) - (a.total || 0);

block("cand", src.prepare("SELECT * FROM fec_candidate WHERE name IS NOT NULL").all()
  .map((c) => ({ key: c.cand_id, name: c.name, total: got("fec", c.pcc)?.total, n: got("fec", c.pcc)?.n, info: { party: c.party, office: c.office, state: c.state, district: c.district, pcc: c.pcc, lastCycle: c.last_cycle } }))
  .sort((a, b) => Number(b.info.state === "TN") - Number(a.info.state === "TN") || String(b.info.lastCycle).localeCompare(String(a.info.lastCycle)) || byMoney(a, b)));
block("cmte", src.prepare("SELECT * FROM fec_committee WHERE name IS NOT NULL").all()
  .map((c) => ({ key: c.cmte_id, name: c.name, total: got("fec", c.cmte_id)?.total, n: got("fec", c.cmte_id)?.n, info: { type: c.type, party: c.party, state: c.state, candId: c.cand_id } })).sort(byMoney));
block("state", has.has("tn_entity") ? src.prepare("SELECT tn_id, MAX(year) year, kind, name, party, office, district FROM tn_entity GROUP BY tn_id").all()
  .map((e) => ({ key: e.tn_id, name: e.name, total: got("tn", e.tn_id)?.total, n: got("tn", e.tn_id)?.n, info: { kind: e.kind, party: e.party, office: e.office, district: e.district, year: e.year } })).sort(byMoney) : []);
const counted = "review IN ('ok','approved','edited')";
block("local", has.has("local_filer") ? src.prepare(`SELECT f.filer_id, f.display, f.first, f.last, f.committee, f.office, f.county, f.status, i.total, i.n FROM local_filer f
    LEFT JOIN (SELECT filer_id, SUM(amount) total, COUNT(*) n FROM local_item WHERE kind IN ('contribution','inkind') AND ${counted} GROUP BY filer_id) i ON i.filer_id = f.filer_id`).all()
  .map((f) => ({ key: f.filer_id, name: f.display, names: [f.display, f.committee, `${f.last || ""}, ${f.first || ""}`], total: f.total, n: f.n, info: { office: f.office, county: f.county, status: f.status } })).sort(byMoney) : []);

// every way a donor's name is written counts as that donor's name
const spellings = new Map();
for (const r of src.prepare("SELECT donor_key k, donor_name nm FROM donor_names").iterate()) { const l = spellings.get(r.k); if (l) l.push(r.nm); else spellings.set(r.k, [r.nm]); }
const donors = src.prepare(`SELECT donor_key k, MAX(donor_name) nm, SUM(amount) total, COUNT(*) n, MAX(employer) employer, MAX(state) state, MAX(city) city, MAX(zip) zip, MAX(source = 'fec') fec, MAX(source = 'tn') tn
    FROM contributions WHERE kind = 'contribution' AND memo = 0 GROUP BY donor_key`).all();
block("donor", donors
  .map((d) => ({ key: d.k, name: d.nm, names: [...(spellings.get(d.k) || []), d.nm, String(d.k).split("|")[0]], total: d.total, n: d.n, info: { employer: d.employer, state: d.state, src: [d.fec && "fec", d.tn && "tn"].filter(Boolean).join(",") } })).sort(byMoney));
block("localdonor", has.has("local_item") ? src.prepare(`SELECT norm k, MAX(name) nm, SUM(amount) total, COUNT(*) n, MAX(employer) employer, COUNT(DISTINCT filer_id) accounts
    FROM local_item WHERE kind IN ('contribution','inkind') AND ${counted} AND norm != '' GROUP BY norm`).all()
  .map((d) => ({ key: d.k, name: d.nm, total: d.total, n: d.n, info: { employer: d.employer, accounts: d.accounts } })).sort(byMoney) : []);

// ---- possible matches: county and city donors who share a name with a state or federal donor ----
// Worked out here because it compares every local donor with every other one; the queue
// (server/merge.js) reads the result and leaves out what has been decided since.
out.exec("CREATE TABLE pairs (local TEXT PRIMARY KEY, sub TEXT, name TEXT, county TEXT, total REAL, n INTEGER, employer TEXT, city TEXT, zip TEXT, rivals INTEGER, matches TEXT) WITHOUT ROWID");
let pairs = 0;
if (has.has("local_item")) {
  const zipCounty = (() => { try { return JSON.parse(src.prepare("SELECT value FROM settings WHERE key = 'tnZipCounty'").get()?.value || "{}"); } catch { return {}; } })();
  // the county most donors of each Tennessee city live in
  const tally = new Map();
  for (const d of donors) { const c = String(d.city || "").toUpperCase().trim(), f = d.state === "TN" && zipCounty[d.zip]; if (!c || !f) continue; const t = tally.get(c) || tally.set(c, {}).get(c); t[f] = (t[f] || 0) + 1; }
  const cityCounty = Object.fromEntries([...tally].map(([c, t]) => { const [f, n] = Object.entries(t).sort((a, b) => b[1] - a[1])[0]; return [c, n >= 5 ? f : null]; }).filter(([, f]) => f));
  out.exec("CREATE TABLE facts (k TEXT PRIMARY KEY, v TEXT)");
  out.prepare("INSERT INTO facts VALUES ('cityCounty', ?)").run(JSON.stringify(cityCounty));
  const local = src.prepare(`SELECT i.sub, i.norm, MAX(i.name) name, SUM(i.amount) total, COUNT(*) n, MAX(i.employer) employer, MAX(i.city) city, MAX(i.zip) zip, MAX(COALESCE(f.county, s.county)) county
      FROM local_item i LEFT JOIN local_filer f ON f.filer_id = i.filer_id JOIN local_source s ON s.sub = i.sub
      WHERE i.kind IN ('contribution','inkind') AND i.review IN ('ok','approved','edited') AND i.norm != '' GROUP BY i.sub, i.norm`).all()
    .filter((l) => !isPlaceholder(l.name)).map((l) => ({ ...l, p: parseLocal(l.name) }));
  const wanted = new Set(local.map((l) => nameKey(l.p)).filter(Boolean)), byName = new Map();
  for (const d of donors) { const p = parseLocal(d.nm), k = nameKey(p); if (k && wanted.has(k)) (byName.get(k) || byName.set(k, []).get(k)).push({ ...d, p, name: d.nm, st: d.state, refs: [d.k] }); }
  const people = new Map(); // the same person written several ways is one match, not several
  const peopleOf = (k) => {
    if (!people.has(k)) people.set(k, mergeDonorGroups(byName.get(k) || [], { combine: (a, b) => { a.total += b.total; a.n += b.n; a.fec ||= b.fec; a.tn ||= b.tn; a.refs.push(...b.refs); for (const f of ["employer", "city", "zip", "state"]) a[f] ||= b[f]; } }));
    return people.get(k);
  };
  const put = out.prepare("INSERT INTO pairs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  for (const l of local) {
    const k = nameKey(l.p);
    if (!k || !byName.has(k)) continue;
    const all = peopleOf(k), hits = all.filter((d) => compatible(l.p, d.p));
    if (!hits.length || (l.zip && hits.some((d) => d.zip === l.zip))) continue; // same name and ZIP: merged without asking
    const matches = hits.map((d) => ({ donorKey: d.k, name: d.name, city: d.city, state: d.state, zip: d.zip, employer: d.employer, total: Math.round(d.total * 100) / 100, n: d.n, src: [d.fec && "fec", d.tn && "tn"].filter(Boolean).join(","),
      ...weigh(l, { p: d.p, zip: d.zip, city: d.city, state: d.state, employer: d.employer }, { zipCounty, cityCounty, rivals: hits.length }) })).sort((a, b) => b.strength - a.strength || b.total - a.total).slice(0, 8);
    put.run(`${l.sub}|${l.norm}`, l.sub, l.name, l.county, Math.round(l.total * 100) / 100, l.n, l.employer, l.city, l.zip, hits.length, JSON.stringify(matches));
    pairs++;
  }
}
// ---- gifts to state candidates by company and by date, for State money (server/paid.js, server/bills.js) ----
// politicians' own PACs, parties and caucuses: a gift to one of them is a gift to a politician by another door
const passOn = (() => {
  if (!has.has("tn_entity")) return new Set();
  const ents = src.prepare("SELECT tn_id id, kind, name, officers, MAX(year) year FROM tn_entity GROUP BY tn_id").all(), kinds = pacKinds(ents.filter((e) => e.kind === "pac"), ents.filter((e) => e.kind === "candidate"));
  return new Set([...kinds].filter(([, k]) => k.kind === "politician" || k.kind === "party").map(([id]) => id));
})();
const { gifts } = buildGifts(src, out, has, { passOn });
// ---- industries, PAC tracing, spending and lobbyists (server/flows.js) ----
const flows = buildFlows(src, out, has);
// ---- organizations that give from the same street address (server/address.js) ----
const addresses = buildAddresses(src, out, has);
// ---- the one search (server/profile.js): more kinds of names, and every gift filed under the street it came from ----
for (const [kind, rows] of profileBlocks(src, out, has)) block(kind, rows);
const places = buildPlaces(src, out, has);
out.exec("COMMIT; INSERT INTO fts(fts) VALUES ('optimize');");
out.close(); src.close();
console.log(JSON.stringify({ names: id, pairs, gifts, flows, addresses, rollup, places, counts, seconds: Math.round((Date.now() - t0) / 100) / 10 }));
