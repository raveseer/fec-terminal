// Reads a database file from end to end in its own process, so the server keeps answering while it
// runs (the full check takes well over half a minute on a 2 GB store). Never writes.
//
//   node server/verify.js integrity <file>   SQLite's full integrity check: every table, every index
//   node server/verify.js totals <file>      row counts and dollar totals of the stored records
//
// Prints one line of JSON. Started by server/upkeep.js.
import { DatabaseSync } from "node:sqlite";

const [mode, file] = process.argv.slice(2);
const t0 = Date.now();
const out = { mode };
const db = new DatabaseSync(file, { readOnly: true });
db.exec("PRAGMA busy_timeout = 8000;");
if (mode === "integrity") {
  try {
    const lines = db.prepare("PRAGMA integrity_check(20)").all().map((r) => String(Object.values(r)[0]));
    out.ok = lines.length === 1 && lines[0] === "ok";
    if (!out.ok) out.problems = lines.map((l) => l.slice(0, 200));
  } catch (e) {
    if (!/malformed|corrupt|not a database/i.test(e.message)) throw e; // could not run ≠ damaged
    out.ok = false; out.problems = [e.message];
  }
} else if (mode === "totals") {
  // what a person would miss if it were gone; the cache and settings tables change by the minute
  const tables = ["contributions", "donor_names", "tn_report_detail", "tn_report_list", "tn_entity", "fec_candidate", "fec_committee", "local_filer", "local_doc", "local_item"];
  const have = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name));
  out.rows = Object.fromEntries(tables.filter((t) => have.has(t)).map((t) => [t, db.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n]));
  const sum = (t) => (have.has(t) ? Math.round(db.prepare(`SELECT TOTAL(amount) a FROM ${t}`).get().a * 100) / 100 : 0);
  out.dollars = { contributions: sum("contributions"), local_item: sum("local_item") };
} else throw new Error(`unknown mode ${mode}`);
out.seconds = Math.round((Date.now() - t0) / 1000);
db.close();
console.log(JSON.stringify(out));
