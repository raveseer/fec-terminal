// The review workbench: the rows the reader held back, each beside the page it was read from, decided a
// batch at a time, with an undo.
//
// A held row counts toward no total. Approving it, or saving a fix, is what makes it count; rejecting it
// keeps it out for good. Nothing here decides anything by itself: every change comes from a request the
// reader sends, and each request is kept in local_review_log with the row as it stood before, so the last
// batch can be put back exactly. An undo only touches a row that still stands as that batch left it.
export const FIELDS = ["name", "date", "amount", "address", "city", "state", "zip", "occupation", "employer", "purpose", "kind"];
const KINDS = ["contribution", "inkind", "loan", "expenditure"];
const KEPT = [...FIELDS, "norm", "original", "review", "reviewed_at"];
const snap = (it) => Object.fromEntries(KEPT.map((k) => [k, it[k] ?? null]));
const same = (a, b) => KEPT.every((k) => (a[k] ?? null) === (b[k] ?? null));
const flagsOf = (s) => { try { const v = JSON.parse(s || "[]"); return Array.isArray(v) ? v : []; } catch { return []; } };
// "readers_disagree_on_name:SMITH" is one reason, whatever the other reading was
export const reasonOf = (flag) => String(flag).split(":")[0];

// what a fix may change, checked: { next } or { error }
export function cleanFix(fields) {
  const f = fields && typeof fields === "object" ? fields : {}, next = {};
  for (const k of FIELDS) if (k in f) next[k] = k === "amount" ? Number(f[k]) : (f[k] === "" || f[k] == null ? null : String(f[k]).slice(0, 200));
  if ("amount" in next && !(next.amount > 0)) return { error: "Amount must be a positive number." };
  if ("date" in next && next.date && !/^\d{4}-\d{2}-\d{2}$/.test(next.date)) return { error: "Date must be YYYY-MM-DD." };
  if ("kind" in next && !KINDS.includes(next.kind)) return { error: "Unknown row type." };
  if ("name" in next && !next.name) return { error: "A row needs a name." };
  return { next };
}

export function createReview({ db, normName, stateLate = "state-late", now = Date.now }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS local_review_log (id INTEGER PRIMARY KEY, batch TEXT NOT NULL, at INTEGER NOT NULL, item_id INTEGER NOT NULL, action TEXT NOT NULL, before TEXT NOT NULL, after TEXT NOT NULL, undone_at INTEGER);
    CREATE INDEX IF NOT EXISTS idx_local_review_log_batch ON local_review_log(batch);`);
  const tx = (fn) => { db.exec("BEGIN"); try { const r = fn(); db.exec("COMMIT"); return r; } catch (e) { try { db.exec("ROLLBACK"); } catch { /* closed */ } throw e; } };
  const FROM = `FROM local_item i JOIN local_doc d ON d.doc_id = i.doc_id LEFT JOIN local_filer f ON f.filer_id = i.filer_id JOIN local_source s ON s.sub = i.sub
    WHERE i.review = 'pending' AND i.source != 'portal'`;
  const PLACE = "COALESCE(f.county, s.county)";

  // the held rows, a batch at a time: { rows, total, amount, counties, reasons }
  function held({ county = "", several = [], reason = "", doc = "", q = "", min = 0, sort = "amount", offset = 0, limit = 25 } = {}) {
    const where = [], args = [];
    if (county) { where.push(`${PLACE} = ?`); args.push(county); }
    else if (several.length) { where.push(`${PLACE} IN (SELECT value FROM json_each(?))`); args.push(JSON.stringify(several)); } // the counties picked on the map
    if (reason) { where.push("i.flags LIKE ?"); args.push(`%"${String(reason).replace(/[%"]/g, "")}%`); }
    if (doc) { where.push("i.doc_id = ?"); args.push(doc); }
    if (q) { where.push("(i.name LIKE ? OR f.display LIKE ?)"); const w = `%${String(q).replace(/[%_]/g, " ").trim()}%`; args.push(w, w); }
    if (Number(min) > 0) { where.push("i.amount >= ?"); args.push(Number(min)); }
    const cond = where.length ? ` AND ${where.join(" AND ")}` : "";
    const order = sort === "report" ? "d.submitted DESC, i.doc_id, i.page, i.id" : sort === "small" ? "i.amount, i.id" : "i.amount DESC, i.id";
    const size = Math.max(1, Math.min(100, Number(limit) || 25)), off = Math.max(0, Number(offset) || 0);
    const rows = db.prepare(`SELECT i.id, i.doc_id docId, i.sub, i.filer_id filerId, i.kind, i.name, i.date, i.amount, i.address, i.city, i.state, i.zip, i.occupation, i.employer, i.purpose, i.page, i.source, i.flags, i.original,
        d.name report, d.submitted, d.pages, d.period_start periodStart, d.period_end periodEnd, COALESCE(f.display, CASE WHEN i.sub = '${stateLate}' THEN d.name END) filer, f.office, ${PLACE} county
      ${FROM}${cond} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...args, size, off)
      .map((r) => ({ ...r, flags: flagsOf(r.flags), typed: r.sub === stateLate, original: r.original ? JSON.parse(r.original) : null }));
    const t = db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(i.amount), 0) amount ${FROM}${cond}`).get(...args);
    const all = db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(i.amount), 0) amount ${FROM}`).get();
    const counties = db.prepare(`SELECT ${PLACE} county, COUNT(*) n, COALESCE(SUM(i.amount), 0) amount ${FROM} GROUP BY 1 ORDER BY n DESC, 1`).all();
    const tally = new Map();
    for (const r of db.prepare(`SELECT i.flags, COUNT(*) n ${FROM} GROUP BY i.flags`).all()) for (const k of new Set(flagsOf(r.flags).map(reasonOf))) tally.set(k, (tally.get(k) || 0) + r.n);
    return { rows, total: t.n, amount: t.amount, all: all.n, allAmount: all.amount, offset: off, size, counties, reasons: [...tally].map(([reason, n]) => ({ reason, n })).sort((a, b) => b.n - a.n) };
  }

  // one request, one batch: [{ id, action: "approve" | "reject" | "fix", fields? }] → { batch, done, skipped }
  function decide(list) {
    const items = (Array.isArray(list) ? list : []).slice(0, 200);
    if (!items.length) throw new Error("Nothing was chosen.");
    const at = now(), batch = `${at.toString(36)}-${Math.floor(performance.now() * 1000).toString(36)}`, skipped = [];
    const get = db.prepare("SELECT * FROM local_item WHERE id = ?"), log = db.prepare("INSERT INTO local_review_log (batch, at, item_id, action, before, after) VALUES (?, ?, ?, ?, ?, ?)");
    let done = 0;
    tx(() => {
      for (const x of items) {
        const id = Number(x?.id), action = String(x?.action || ""), it = get.get(id);
        if (!it) { skipped.push({ id, why: "no such row" }); continue; }
        if (it.source === "portal") { skipped.push({ id, why: "it came from the county’s own structured data" }); continue; }
        if (it.review !== "pending") { skipped.push({ id, why: "it is no longer held" }); continue; }
        const late = it.sub === stateLate; // right as read, and still counted only in the state's own reports
        if (action === "approve") db.prepare("UPDATE local_item SET review = ?, reviewed_at = ? WHERE id = ?").run(late ? "repeat" : "approved", at, id);
        else if (action === "reject") db.prepare("UPDATE local_item SET review = 'rejected', reviewed_at = ? WHERE id = ?").run(at, id);
        else if (action === "fix") {
          const { next, error } = cleanFix(x.fields);
          if (error) { skipped.push({ id, why: error }); continue; }
          if (!Object.keys(next).length) { skipped.push({ id, why: "nothing was changed" }); continue; }
          const original = it.original || JSON.stringify(Object.fromEntries(FIELDS.map((k) => [k, it[k]]))); // what the machine read, kept
          db.prepare(`UPDATE local_item SET ${Object.keys(next).map((k) => `${k} = ?`).join(", ")}, norm = ?, original = ?, review = ?, reviewed_at = ? WHERE id = ?`)
            .run(...Object.values(next), normName({ ...it, ...next }.name), original, late ? "repeat" : "edited", at, id);
        } else { skipped.push({ id, why: "the choice must be approve, fix or reject" }); continue; }
        log.run(batch, at, id, action, JSON.stringify(snap(it)), JSON.stringify(snap(get.get(id))));
        done++;
      }
    });
    return { batch: done ? batch : null, done, skipped };
  }

  // the batches that can still be put back, newest first
  const recent = (limit = 8) => db.prepare(`SELECT batch, MIN(at) at, COUNT(*) rows, SUM(action = 'approve') approved, SUM(action = 'fix') fixed, SUM(action = 'reject') rejected
    FROM local_review_log WHERE undone_at IS NULL GROUP BY batch ORDER BY at DESC, batch DESC LIMIT ?`).all(Math.max(1, Math.min(50, Number(limit) || 8)));

  // put one batch back (the newest, unless one is named): { batch, restored, skipped }
  function undo(batch = "") {
    const which = batch ? db.prepare("SELECT batch FROM local_review_log WHERE batch = ? AND undone_at IS NULL LIMIT 1").get(String(batch))?.batch : recent(1)[0]?.batch;
    if (!which) throw new Error("There is nothing to undo.");
    const rows = db.prepare("SELECT * FROM local_review_log WHERE batch = ? AND undone_at IS NULL ORDER BY id DESC").all(which), skipped = [], at = now();
    let restored = 0;
    tx(() => {
      for (const r of rows) {
        const it = db.prepare("SELECT * FROM local_item WHERE id = ?").get(r.item_id), before = JSON.parse(r.before);
        if (!it || !same(snap(it), JSON.parse(r.after))) { skipped.push({ id: r.item_id, why: it ? "it was changed again after this batch" : "the row is gone" }); continue; }
        db.prepare(`UPDATE local_item SET ${KEPT.map((k) => `${k} = ?`).join(", ")} WHERE id = ?`).run(...KEPT.map((k) => before[k]), r.item_id);
        restored++;
      }
      db.prepare("UPDATE local_review_log SET undone_at = ? WHERE batch = ?").run(at, which);
    });
    return { batch: which, restored, skipped };
  }
  return { held, decide, undo, recent };
}
