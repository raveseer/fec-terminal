// Money that is on file twice, counted once.
//
// 1. One gift, two reports. A committee that gives to a campaign reports the gift, and the campaign lists
//    it again in its own report. The FEC's files of committee gifts (scripts/import-fec-bulk.js) bring the
//    giver's rows; the campaign's own rows come from the FEC row by row. Both stay stored: the PAC views
//    read the giver's rows. A campaign's own sums count the row from its own report and leave the giver's
//    copy of the same gift out (giverCopies).
//
// 2. A report sent in again. When a report is amended the FEC issues its rows again under new ids, and the
//    rows of the version it replaced are no longer listed anywhere. They are removed here once a reload of
//    the whole file, or a pull of the whole account, has gone by without them (removeReplaced…).
//
// Every function takes the database handle, so the app, the importer and the index builder share them.

const DAY = /^(19|20)\d\d-\d\d-\d\d$/;

// A row from a giver's report is known by its shape: the importer stores no address and no job for it,
// only the giving committee's name, state and kind. (A campaign's own rows carry the address it wrote.)
// The plus signs keep SQLite from walking the index on employers or jobs to find them: a query that
// names a committee should go by the committee.
export const giverRow = (t = "") => {
  const c = t ? `${t}.` : "";
  return `(+${c}city IS NULL AND +${c}zip IS NULL AND +${c}employer IS NULL AND +${c}occupation IS NULL AND +${c}entity_type IN ('PAC','CCM','PTY'))`;
};
const FEC_GIFT = "source = 'fec' AND kind = 'contribution'";
// who a campaign's own row may be the other half of: committees and groups, never a person
const OWN_NAMED = new Set(["PAC", "PTY", "CCM", "COM", "ORG"]);
// a row that can be paired on the amount and the date alone: one the campaign itself marked as a committee
const OWN_COMMITTEE = new Set(["PAC", "PTY", "CCM", "COM"]);
// the two sides rarely write a committee's name the same way; these words carry none of it
const FILLER = new Set("PAC POLITICAL ACTION COMMITTEE COMM CMTE FUND INC INCORPORATED CORP CORPORATION COMPANY CO LLC LP LTD THE OF FOR AND A AN ASSOCIATION ASSN ASSOC FEDERAL EMPLOYEES EMPLOYEE".split(" "));
// a gift is dated when it was written by one side and when it arrived by the other
export const PAIR_DAYS = 120;

const nameOf = (key) => String(key || "").split("|")[0].toUpperCase().replace(/[^A-Z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
const looseOf = (name) => name.split(" ").filter((w) => w && !FILLER.has(w)).slice(0, 2).join(" ");
const dayNo = (d) => (DAY.test(d || "") ? Date.parse(`${d}T00:00:00Z`) / 86_400_000 : null);
// the FEC's files give whole dollars, a campaign's own row the cents
const dollars = (a) => Math.trunc(Number(a) || 0);

// Which of the giver's rows are copies of a gift the campaign's own report lists.
//   own    the campaign's own rows that are not from a person: [{ key, amount, date, type }]
//   giver  rows from the givers' reports:                     [{ id, key, amount, date }]
// A giver's row is a copy when an own row of the same whole-dollar amount stands for the same gift: first
// one under the same name, then one under a name that starts the same, then, for rows the campaign marked
// as a committee, the nearest in time within PAIR_DAYS. Each own row answers for one giver's row only, so a
// gift the campaign has not listed yet stays counted. Returns the ids of the copies.
export function giverCopies(own, giver) {
  const out = new Set(), buckets = new Map();
  const slot = (a) => { const k = dollars(a); let b = buckets.get(k); if (!b) buckets.set(k, b = { own: [], giver: [] }); return b; };
  for (const o of own || []) {
    if (!dollars(o.amount) || !OWN_NAMED.has(String(o.type || "").toUpperCase())) continue;
    const name = nameOf(o.key);
    slot(o.amount).own.push({ name, loose: looseOf(name), day: dayNo(o.date), committee: OWN_COMMITTEE.has(String(o.type || "").toUpperCase()), used: false });
  }
  for (const g of giver || []) {
    if (!dollars(g.amount)) continue;
    const name = nameOf(g.key);
    slot(g.amount).giver.push({ id: String(g.id), name, loose: looseOf(name), day: dayNo(g.date), hit: false });
  }
  const gap = (g, o) => (g.day == null || o.day == null ? null : Math.abs(g.day - o.day));
  const pass = (b, same, within) => {
    for (const g of b.giver) {
      if (g.hit) continue;
      let best = null, bestGap = Infinity;
      for (const o of b.own) {
        if (o.used || !same(g, o)) continue;
        const d = gap(g, o);
        if (within != null && (d == null || d > within)) continue;
        if ((d ?? 1e9) < bestGap) { best = o; bestGap = d ?? 1e9; }
      }
      if (best) { best.used = true; g.hit = true; }
    }
  };
  for (const b of buckets.values()) {
    if (!b.own.length || !b.giver.length) continue;
    b.giver.sort((x, y) => (x.day ?? 1e9) - (y.day ?? 1e9) || (x.id < y.id ? -1 : 1));
    if (b.own.length * b.giver.length > 4_000_000) { // an account with tens of thousands of equal rows: by count, oldest first
      b.giver.slice(0, b.own.filter((o) => o.committee).length).forEach((g) => { g.hit = true; });
    } else {
      pass(b, (g, o) => g.name && g.name === o.name, null);
      pass(b, (g, o) => g.loose && g.loose === o.loose, null);
      pass(b, (_g, o) => o.committee, PAIR_DAYS);
    }
    for (const g of b.giver) if (g.hit) out.add(g.id);
  }
  return out;
}

const stmts = new WeakMap();
const prep = (db, sql) => { let m = stmts.get(db); if (!m) stmts.set(db, m = new Map()); let s = m.get(sql); if (!s) m.set(sql, s = db.prepare(sql)); return s; };

// The giver's copies among one committee's stored receipts, over every period:
// [{ id, cycle, year, amount }], one per giver's row that its sums leave out.
export function copiesOf(db, committee) {
  if (!db || !committee) return [];
  const giver = prep(db, `SELECT sub_id id, donor_key key, amount, date, COALESCE(cycle, '') cycle FROM contributions WHERE recipient_id = ? AND ${FEC_GIFT} AND memo = 0 AND ${giverRow()}`).all(String(committee));
  if (!giver.length) return [];
  const own = prep(db, `SELECT donor_key key, amount, date, entity_type type, COALESCE(cycle, '') cycle FROM contributions WHERE recipient_id = ? AND ${FEC_GIFT} AND memo = 0 AND NOT ${giverRow()} AND entity_type IN ('PAC','PTY','CCM','COM','ORG')`).all(String(committee));
  if (!own.length) return [];
  const byCycle = new Map();
  const side = (cycle) => { let s = byCycle.get(cycle); if (!s) byCycle.set(cycle, s = { own: [], giver: [] }); return s; };
  for (const o of own) side(o.cycle).own.push(o);
  for (const g of giver) side(g.cycle).giver.push(g);
  const out = [];
  for (const [cycle, s] of byCycle) {
    if (!s.own.length || !s.giver.length) continue;
    const copies = giverCopies(s.own, s.giver);
    for (const g of s.giver) if (copies.has(String(g.id))) out.push({ id: String(g.id), cycle, year: String(g.date || "").slice(0, 4), amount: Number(g.amount) || 0 });
  }
  return out;
}

// Every committee that has both sides on file, for the index builder: yields { committee, id, cycle, year, amount }.
export function* allCopies(db) {
  const both = db.prepare(`SELECT recipient_id id FROM contributions WHERE ${FEC_GIFT} AND memo = 0 AND recipient_id IS NOT NULL AND recipient_id != ''
    GROUP BY recipient_id HAVING SUM(CASE WHEN ${giverRow()} THEN 1 ELSE 0 END) > 0 AND SUM(CASE WHEN NOT ${giverRow()} AND entity_type IN ('PAC','PTY','CCM','COM','ORG') THEN 1 ELSE 0 END) > 0`).all();
  for (const { id } of both) for (const c of copiesOf(db, id)) yield { committee: id, ...c };
}

// =====================================================================================
//  Rows a later version of a report replaced
// =====================================================================================
// Each takes `before`: the moment the reload or the pull began. A row it brought was written after that; a
// row of the same file or account that it did not bring is one the FEC no longer lists. `most` is the share
// of the stored rows a single pass may remove: past it nothing is removed, because a download that broke
// off looks the same as a file that lost most of its rows.
function remove(db, where, args, of, ofArgs, most) {
  const hit = db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(CASE WHEN memo = 0 THEN amount ELSE 0 END), 0) amount FROM contributions WHERE ${where}`).get(...args);
  const rows = Number(hit?.n) || 0, amount = Math.round((Number(hit?.amount) || 0) * 100) / 100;
  if (!rows) return { rows: 0, amount: 0 };
  const stored = Number(db.prepare(`SELECT COUNT(*) n FROM contributions WHERE ${of}`).get(...ofArgs)?.n) || 0;
  if (rows > stored * most) return { rows: 0, amount: 0, held: rows, stored };
  db.prepare(`DELETE FROM contributions WHERE ${where}`).run(...args);
  return { rows, amount };
}

// After a reload of both of the FEC's files of committee gifts for one cycle (gifts to candidates, and
// gifts between committees): the givers' rows of that cycle that neither file brought. Both files, because
// a gift can move from one to the other when a report is amended, and is then still listed.
export function removeReplacedGiver(db, { cycle, before, most = 0.2 }) {
  if (!db || !/^\d{4}$/.test(String(cycle)) || !(before > 0)) return { rows: 0, amount: 0 };
  const of = `${FEC_GIFT} AND cycle = ? AND ${giverRow()}`;
  return remove(db, `${of} AND fetched_at < ?`, [String(cycle), before], of, [String(cycle)], most);
}

// After a reload of the FEC's file of gifts from people for one cycle: rows that file brought before (they
// carry the candidate the committee belongs to) and did not bring this time. Only rows the file would hold
// if they were still listed: gifts to a committee in its scope, or from a resident of its state.
export function removeReplacedPeople(db, { cycle, before, committees = [], state = "", most = 0.2 }) {
  if (!db || !/^\d{4}$/.test(String(cycle)) || !(before > 0) || (!committees.length && !state)) return { rows: 0, amount: 0 };
  const of = `${FEC_GIFT} AND cycle = ? AND candidate_id IS NOT NULL AND NOT ${giverRow()} AND (state = ? OR recipient_id IN (SELECT value FROM json_each(?)))`;
  const scope = [String(cycle), String(state || "\u0000"), JSON.stringify([...committees].map(String))];
  return remove(db, `${of} AND fetched_at < ?`, [...scope, before], of, scope, most);
}

// After every line of a committee's own receipts for one cycle has been read from the FEC again: its own
// rows (memo lines too) that the pull did not bring. The givers' rows about it are another file's.
export function removeReplacedOwn(db, { committee, cycle, before }) {
  if (!db || !committee || !/^\d{4}$/.test(String(cycle)) || !(before > 0)) return { rows: 0, amount: 0 };
  const of = `${FEC_GIFT} AND recipient_id = ? AND cycle = ? AND NOT ${giverRow()}`;
  return remove(db, `${of} AND fetched_at < ?`, [String(committee), String(cycle), before], of, [String(committee), String(cycle)], 1);
}

// how many of a committee's own rows a pull has touched since it began
export function ownRowsSince(db, { committee, cycle, since }) {
  if (!db) return 0;
  return Number(db.prepare(`SELECT COUNT(*) n FROM contributions WHERE ${FEC_GIFT} AND recipient_id = ? AND cycle = ? AND NOT ${giverRow()} AND fetched_at >= ?`).get(String(committee), String(cycle), since)?.n) || 0;
}
