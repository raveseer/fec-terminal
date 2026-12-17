// Builds the name index (see server/names.js) from the stored records, in its own process: adding up
// every donor's giving takes several seconds and would freeze the app.
//
//   node server/names-build.js <database> <output file>
//
// Reads the database, never writes to it. Prints one line of JSON.
import { DatabaseSync } from "node:sqlite";
import { wordsOf } from "./names.js";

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

const received = new Map(); // itemized money on file, by committee or state account
for (const r of src.prepare("SELECT source, recipient_id id, SUM(amount) total, COUNT(*) n FROM contributions WHERE kind = 'contribution' AND memo = 0 AND recipient_id IS NOT NULL GROUP BY source, recipient_id").iterate()) received.set(`${r.source}|${r.id}`, r);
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
block("local", has.has("local_filer") ? src.prepare(`SELECT f.filer_id, f.display, f.committee, f.office, f.county, f.status, i.total, i.n FROM local_filer f
    LEFT JOIN (SELECT filer_id, SUM(amount) total, COUNT(*) n FROM local_item WHERE kind IN ('contribution','inkind') AND ${counted} GROUP BY filer_id) i ON i.filer_id = f.filer_id`).all()
  .map((f) => ({ key: f.filer_id, name: f.display, names: [f.display, f.committee], total: f.total, n: f.n, info: { office: f.office, county: f.county, status: f.status } })).sort(byMoney) : []);

// every way a donor's name is written counts as that donor's name
const spellings = new Map();
for (const r of src.prepare("SELECT donor_key k, donor_name nm FROM donor_names").iterate()) { const l = spellings.get(r.k); if (l) l.push(r.nm); else spellings.set(r.k, [r.nm]); }
block("donor", src.prepare(`SELECT donor_key k, MAX(donor_name) nm, SUM(amount) total, COUNT(*) n, MAX(employer) employer, MAX(state) state, MAX(source = 'fec') fec, MAX(source = 'tn') tn
    FROM contributions WHERE kind = 'contribution' AND memo = 0 GROUP BY donor_key`).all()
  .map((d) => ({ key: d.k, name: d.nm, names: [...(spellings.get(d.k) || []), d.nm, String(d.k).split("|")[0]], total: d.total, n: d.n, info: { employer: d.employer, state: d.state, src: [d.fec && "fec", d.tn && "tn"].filter(Boolean).join(",") } })).sort(byMoney));
block("localdonor", has.has("local_item") ? src.prepare(`SELECT norm k, MAX(name) nm, SUM(amount) total, COUNT(*) n, MAX(employer) employer, COUNT(DISTINCT filer_id) accounts
    FROM local_item WHERE kind IN ('contribution','inkind') AND ${counted} AND norm != '' GROUP BY norm`).all()
  .map((d) => ({ key: d.k, name: d.nm, total: d.total, n: d.n, info: { employer: d.employer, accounts: d.accounts } })).sort(byMoney) : []);
out.exec("COMMIT; INSERT INTO fts(fts) VALUES ('optimize');");
out.close(); src.close();
console.log(JSON.stringify({ names: id, counts, seconds: Math.round((Date.now() - t0) / 100) / 10 }));
