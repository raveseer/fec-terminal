import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createReview, cleanFix, reasonOf } from "../server/review.js";

// a small store shaped like the app's: two counties, three reports, six held rows and one that already counts
function store() {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE local_source (sub TEXT PRIMARY KEY, customer_id TEXT, county TEXT);
    CREATE TABLE local_filer (filer_id TEXT PRIMARY KEY, sub TEXT, county TEXT, display TEXT, office TEXT);
    CREATE TABLE local_doc (doc_id TEXT PRIMARY KEY, filer_id TEXT, sub TEXT, name TEXT, submitted TEXT, pages INTEGER, period_start TEXT, period_end TEXT);
    CREATE TABLE local_item (id INTEGER PRIMARY KEY, doc_id TEXT, sub TEXT NOT NULL, filer_id TEXT, kind TEXT NOT NULL, name TEXT, norm TEXT, date TEXT, amount REAL, source TEXT NOT NULL, address TEXT, city TEXT, state TEXT, zip TEXT,
      occupation TEXT, employer TEXT, purpose TEXT, page INTEGER, flags TEXT, review TEXT NOT NULL DEFAULT 'ok', original TEXT, reviewed_at INTEGER);
    INSERT INTO local_source VALUES ('picketttn', 'X', 'Pickett'), ('madeuptn', 'Y', 'Madeup'), ('state-late', '', 'State');
    INSERT INTO local_filer VALUES ('F1', 'picketttn', 'Pickett', 'Dana Rivers', 'County Commission'), ('F2', 'madeuptn', 'Madeup', 'Pat Fox', 'Sheriff');
    INSERT INTO local_doc VALUES ('D1', 'F1', 'picketttn', 'Pre-Primary', '2026-07-01', 4, '2026-04-01', '2026-06-30'), ('D2', 'F2', 'madeuptn', 'Year End', '2026-01-20', 2, NULL, NULL), ('LATE-9', NULL, 'state-late', 'Lee Orr', '2026-10-30', NULL, NULL, NULL);`);
  const put = db.prepare("INSERT INTO local_item (id, doc_id, sub, filer_id, kind, name, norm, date, amount, source, page, flags, review) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  put.run(1, "D1", "picketttn", "F1", "contribution", "CARLA STONE", "CARLA STONE", "2026-05-02", 500, "ocr", 2, '["amount_single_reader"]', "pending");
  put.run(2, "D1", "picketttn", "F1", "contribution", "KIM ASH", "KIM ASH", "2026-05-09", 250, "ocr", 2, '["name_not_confirmed","readers_disagree_on_name:KIM ASHE"]', "pending");
  put.run(3, "D1", "picketttn", "F1", "expenditure", "MADE UP PRINTING", "MADE UP PRINTING", "2026-05-11", 1200, "ocr", 3, '["no_page_total_to_check"]', "pending");
  put.run(4, "D2", "madeuptn", "F2", "contribution", "LOU PARK", "LOU PARK", "2025-12-01", 75, "pdf-text", 1, '["date_outside_period"]', "pending");
  put.run(5, "D2", "madeuptn", "F2", "contribution", "RORY VALE", "RORY VALE", "2025-11-03", 100, "portal", 1, "[]", "pending");
  put.run(6, "LATE-9", "state-late", null, "contribution", "ANN POE", "ANN POE", "2026-10-29", 2000, "typed", null, '["date_not_in_text"]', "pending");
  put.run(7, "D1", "picketttn", "F1", "contribution", "BO LARK", "BO LARK", "2026-04-15", 300, "ocr", 1, "[]", "ok");
  return db;
}
const normName = (v) => String(v || "").toUpperCase().trim();
const counted = (db) => db.prepare("SELECT COALESCE(SUM(amount), 0) n FROM local_item WHERE review IN ('ok','approved','edited') AND kind = 'contribution'").get().n;
const of = (db, id) => db.prepare("SELECT * FROM local_item WHERE id = ?").get(id);

test("the held list: what waits, filtered by county and by reason, a batch at a time", () => {
  const db = store(), r = createReview({ db, normName });
  const all = r.held();
  assert.deepEqual([all.all, all.total, all.rows.map((x) => x.id)], [5, 5, [6, 3, 1, 2, 4]], "largest first; the county's own structured row is not offered");
  assert.equal(all.allAmount, 4025);
  assert.deepEqual(all.counties.map((c) => [c.county, c.n]), [["Pickett", 3], ["Madeup", 1], ["State", 1]]);
  assert.ok(all.reasons.some((x) => x.reason === "readers_disagree_on_name" && x.n === 1), "one reason whatever the other reading was");
  assert.equal(reasonOf("readers_disagree_on_name:KIM ASHE"), "readers_disagree_on_name");
  const pickett = r.held({ county: "Pickett", sort: "report" });
  assert.deepEqual(pickett.rows.map((x) => [x.id, x.page, x.filer, x.office, x.report]), [[1, 2, "Dana Rivers", "County Commission", "Pre-Primary"], [2, 2, "Dana Rivers", "County Commission", "Pre-Primary"], [3, 3, "Dana Rivers", "County Commission", "Pre-Primary"]]);
  assert.deepEqual(r.held({ reason: "date_outside_period" }).rows.map((x) => x.id), [4]);
  assert.deepEqual(r.held({ limit: 2, offset: 2 }).rows.map((x) => x.id), [1, 2]);
  assert.deepEqual(r.held({ min: 1000 }).rows.map((x) => x.id), [6, 3]);
  assert.ok(r.held().rows.find((x) => x.id === 6).typed, "a state late report has typed boxes, not page pictures");
});

test("nothing counts until it is approved or fixed, and a batch can be put back exactly", () => {
  let clock = 1000;
  const db = store(), r = createReview({ db, normName, now: () => clock++ });
  assert.equal(counted(db), 300, "held rows are in no total");
  const a = r.decide([{ id: 1, action: "approve" }, { id: 2, action: "fix", fields: { name: "KIM ASHE", amount: "275" } }, { id: 4, action: "reject" }]);
  assert.deepEqual([a.done, a.skipped], [3, []]);
  assert.deepEqual([of(db, 1).review, of(db, 2).review, of(db, 2).name, of(db, 2).norm, of(db, 2).amount, of(db, 4).review], ["approved", "edited", "KIM ASHE", "KIM ASHE", 275, "rejected"]);
  assert.equal(JSON.parse(of(db, 2).original).name, "KIM ASH", "the reader's own reading is kept beside the fix");
  assert.equal(counted(db), 300 + 500 + 275);
  assert.deepEqual(r.recent().map((b) => [b.rows, b.approved, b.fixed, b.rejected]), [[3, 1, 1, 1]]);

  const b = r.decide([{ id: 3, action: "approve" }]);
  assert.equal(of(db, 3).review, "approved");
  const u = r.undo();
  assert.deepEqual([u.batch, u.restored, of(db, 3).review, of(db, 3).reviewed_at], [b.batch, 1, "pending", null], "the newest batch goes back first");
  const u2 = r.undo();
  assert.deepEqual([u2.batch, u2.restored, u2.skipped], [a.batch, 3, []]);
  assert.deepEqual([of(db, 1).review, of(db, 2).review, of(db, 2).name, of(db, 2).amount, of(db, 2).original, of(db, 4).review], ["pending", "pending", "KIM ASH", 250, null, "pending"]);
  assert.equal(counted(db), 300);
  assert.throws(() => r.undo(), /nothing to undo/);
});

test("rows that cannot be decided are left alone and said so", () => {
  const db = store(), r = createReview({ db, normName });
  const a = r.decide([{ id: 5, action: "approve" }, { id: 7, action: "reject" }, { id: 99, action: "approve" }, { id: 1, action: "fix", fields: { amount: "-4" } }, { id: 3, action: "fix", fields: { date: "5/11/2026" } }, { id: 4, action: "bless" }, { id: 6, action: "approve" }]);
  assert.equal(a.done, 1);
  assert.deepEqual(a.skipped.map((x) => x.id), [5, 7, 99, 1, 3, 4]);
  assert.match(a.skipped[0].why, /structured data/);
  assert.match(a.skipped[1].why, /no longer held/);
  assert.equal(of(db, 6).review, "repeat", "a state late row is right as read, and still counted only in the state's own reports");
  assert.deepEqual([of(db, 5).review, of(db, 7).review, of(db, 1).review], ["pending", "ok", "pending"]);
  assert.throws(() => r.decide([]), /Nothing was chosen/);
  assert.deepEqual(cleanFix({ kind: "gift" }), { error: "Unknown row type." });
  assert.deepEqual(cleanFix({ city: "" }).next, { city: null });
});

test("an undo leaves a row that was changed again after the batch", () => {
  const db = store(), r = createReview({ db, normName });
  r.decide([{ id: 1, action: "approve" }, { id: 3, action: "approve" }]);
  db.prepare("UPDATE local_item SET review = 'rejected', reviewed_at = 5 WHERE id = 1").run(); // decided again elsewhere
  const u = r.undo();
  assert.deepEqual([u.restored, u.skipped.map((x) => x.id)], [1, [1]]);
  assert.deepEqual([of(db, 1).review, of(db, 3).review], ["rejected", "pending"]);
});
