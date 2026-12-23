// Money on file twice, counted once (server/twice.js): a gift that the giver and the campaign both
// report, and rows of a report that was sent in again. Invented names, a throwaway database.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fec-twice-"));
process.env.DATA_DIR = dir;
const store = await import("../server/db.js");
const { giverCopies, copiesOf, giverRow, PAIR_DAYS } = await import("../server/twice.js");
const { buildRollup } = await import("../server/rollup.js");
const { registerCandidate } = await import("../server/candidate.js");
after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* temp */ } });

const db = store.rawDb();
const key = (name, st = "TN") => `${name.toUpperCase().replace(/[^A-Z0-9 ]/g, " ").replace(/\s+/g, " ").trim()}|${st}`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// a row as the campaign's own report gives it (an address), and as a giver's report gives it (none): the
// second is the shape scripts/import-fec-bulk.js writes for the FEC's files of committee gifts
const own = (id, name, amount, date, over = {}) => ({ source: "fec", subId: id, kind: "contribution", donorKey: key(name), donorName: name, city: "KNOXVILLE", state: "TN", zip: "37902",
  entityType: "PAC", recipientId: "C00000001", recipientName: "RIVERS FOR CONGRESS", cycle: "2026", date, amount, ...over });
const giver = (id, name, amount, date, over = {}) => ({ source: "fec", subId: id, kind: "contribution", donorKey: key(name, "DC"), donorName: name, state: "DC",
  entityType: "PAC", recipientId: "C00000001", recipientName: "RIVERS FOR CONGRESS", candidateId: "H6TN00001", cycle: "2026", date, amount, ...over });
const count = (where, ...args) => Number(db.prepare(`SELECT COUNT(*) n FROM contributions WHERE ${where}`).get(...args).n);

test("a giver's row is a copy when the campaign's own report lists the same gift", () => {
  const g = (id, k, amount, date) => ({ id, key: k, amount, date });
  const o = (k, amount, date, type = "PAC") => ({ key: k, amount, date, type });
  // the same name and amount, whatever the two dates
  assert.deepEqual([...giverCopies([o("PINE RIDGE PAC|TN", 5000, "2026-03-10")], [g("a", "PINE RIDGE PAC|DC", 5000, "2026-03-01")])], ["a"]);
  // two gifts from one committee, one listed so far: one copy, the other still counts
  assert.equal(giverCopies([o("PINE RIDGE PAC|TN", 5000, "2026-03-10")], [g("a", "PINE RIDGE PAC|DC", 5000, "2026-03-01"), g("b", "PINE RIDGE PAC|DC", 5000, "2026-08-01")]).size, 1);
  // the name written two ways
  assert.deepEqual([...giverCopies([o("LAKESIDE BUILDERS PAC|TN", 2500, "2026-04-02")], [g("a", "LAKESIDE BUILDERS POLITICAL ACTION COMMITTEE|DC", 2500, "2026-03-28")])], ["a"]);
  // nothing alike in the names: the amount, and a date within the window, for a row the campaign marked as a committee
  assert.deepEqual([...giverCopies([o("NHBA PAC|TN", 1000, "2026-05-20")], [g("a", "NATIONAL HOME BUILDERS ALLIANCE POLITICAL FUND|DC", 1000, "2026-05-02")])], ["a"]);
  assert.equal(giverCopies([o("NHBA PAC|TN", 1000, "2026-05-20")], [g("a", "NATIONAL HOME BUILDERS ALLIANCE POLITICAL FUND|DC", 1000, "2025-05-02")]).size, 0, `more than ${PAIR_DAYS} days apart`);
  assert.equal(giverCopies([o("FIRST VALLEY BANK|TN", 1000, "2026-05-20", "ORG")], [g("a", "NATIONAL HOME BUILDERS ALLIANCE POLITICAL FUND|DC", 1000, "2026-05-02")]).size, 0, "a bank's interest is not a committee's gift");
  // a person's gift is never the other half of a committee's
  assert.equal(giverCopies([o("PINE RIDGE PAC|TN", 5000, "2026-03-10", "IND")], [g("a", "PINE RIDGE PAC|DC", 5000, "2026-03-01")]).size, 0);
  // the FEC's files give whole dollars, the campaign's row the cents
  assert.deepEqual([...giverCopies([o("RIVERS VICTORY FUND|TN", 7354.99, "2025-12-31", "COM")], [g("a", "RIVERS VICTORY FUND|VA", 7354, "2025-12-31")])], ["a"]);
  // a different amount is a different gift
  assert.equal(giverCopies([o("PINE RIDGE PAC|TN", 2500, "2026-03-10")], [g("a", "PINE RIDGE PAC|DC", 5000, "2026-03-01")]).size, 0);
  // each own row answers for one giver's row: an own row is not used twice
  assert.equal(giverCopies([o("PINE RIDGE PAC|TN", 5000, "2026-03-10")], [g("a", "PINE RIDGE PAC|DC", 5000, "2026-03-01"), g("b", "OAK HOLLOW PAC|DC", 5000, "2026-03-05")]).size, 1);
});

test("a campaign's donor list and its stored total count the gift once; the giver's rows stay stored", () => {
  store.contribUpsertMany([
    own("o1", "RIVERS, DANA", 1000, "2026-02-01", { entityType: "IND", donorKey: key("RIVERS DANA"), employer: "SELF", occupation: "FARMER" }),
    own("o2", "PINE RIDGE PAC", 5000, "2026-03-10"),
    own("o3", "LAKESIDE BUILDERS PAC", 2500, "2026-04-02"),
    own("o4", "FIRST VALLEY BANK", 41.27, "2026-03-31", { entityType: "ORG" }),
    own("o5", "RIVERS VICTORY FUND", 3328.4, "2026-06-30", { entityType: "COM" }),
    own("o6", "PINE RIDGE PAC", 9999, "2026-03-10", { memo: true }),
    giver("g1", "PINE RIDGE PAC", 5000, "2026-03-01"),
    giver("g2", "LAKESIDE BUILDERS POLITICAL ACTION COMMITTEE", 2500, "2026-03-28"),
    giver("g3", "HARBOR DOCK WORKERS PAC", 1000, "2026-09-20"), // the campaign has not listed this one yet
    giver("g4", "RIVERS VICTORY FUND", 3328, "2026-06-30", { candidateId: null }), // a transfer, from the file of gifts between committees
    giver("g5", "PINE RIDGE PAC", 5000, "2024-03-01", { cycle: "2024" }), // another period, where the campaign's own rows are not on file
  ]);
  assert.deepEqual(copiesOf(db, "C00000001").map((c) => c.id).sort(), ["g1", "g2", "g4"]);
  const groups = store.contribRecipientDonorGroups(["C00000001"], { cycles: ["2026"] });
  const total = groups.reduce((a, g) => a + g.total, 0);
  assert.equal(Math.round(total * 100) / 100, 1000 + 5000 + 2500 + 41.27 + 3328.4 + 1000);
  assert.equal(groups.find((g) => g.name === "PINE RIDGE PAC").total, 5000, "once, not twice");
  assert.ok(groups.find((g) => g.name === "HARBOR DOCK WORKERS PAC"), "a gift only the giver has reported still counts");
  assert.equal(store.contribRecipientDonorGroups(["C00000001"], { cycles: ["2024"] })[0].total, 5000, "with no own rows on file the giver's rows are what there is");
  assert.equal(store.contribRecipientDonorGroups(["C00000001"]).reduce((a, g) => a + g.total, 0).toFixed(2), (12869.67 + 5000).toFixed(2), "over every year");
  assert.equal(store.contribRecipientRowCount("C00000001", "2026"), 6, "the campaign's own lines, memo line included; not the givers'");
  assert.equal(count(`recipient_id = 'C00000001' AND ${giverRow()}`), 5, "every giver's row is still stored for the PAC views");

  // the stored total every page reads, built the way the index builder builds it
  const out = new DatabaseSync(":memory:"), has = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name));
  buildRollup(db, out, has);
  const roll = out.prepare("SELECT cyc, in_item, n_in FROM roll WHERE src = 'fec' AND id = 'C00000001' ORDER BY cyc").all().map((r) => ({ ...r }));
  assert.deepEqual(roll, [{ cyc: "2024", in_item: 5000, n_in: 1 }, { cyc: "2026", in_item: 12869.67, n_in: 6 }]);
});

test("after a reload of the files of committee gifts, the rows they did not bring are removed, and only those", async () => {
  const rows = [];
  // (a reload is of one file and one cycle, whoever the rows are about: this test has a cycle to itself)
  for (let i = 0; i < 20; i++) rows.push(giver(`p${i}`, `PAC NUMBER ${i}`, 1000, "2020-01-05", { recipientId: "C00000002", candidateId: "H6TN00002", cycle: "2020" }));
  for (let i = 0; i < 5; i++) rows.push(giver(`t${i}`, `FUND NUMBER ${i}`, 500, "2020-01-06", { recipientId: "C00000002", candidateId: null, cycle: "2020" }));
  rows.push(own("w1", "PAC NUMBER 1", 1000, "2020-01-09", { recipientId: "C00000002", cycle: "2020" }));
  rows.push(giver("y1", "PAC NUMBER 1", 1000, "2018-01-05", { recipientId: "C00000002", candidateId: "H6TN00002", cycle: "2018" }));
  store.contribUpsertMany(rows);
  await wait(5);
  const began = Date.now();
  await wait(5);
  // the reload of both files: two gifts to the candidate and one between committees are gone from them; one
  // gift has moved from the first file to the second, and is still listed
  store.contribUpsertMany(rows.filter((r) => /^[pt]/.test(r.subId) && !["p3", "p7", "t2"].includes(r.subId)).map((r) => (r.subId === "p9" ? { ...r, candidateId: null } : r)));
  const gone = store.contribRemoveReplaced("giver", { cycle: "2020", before: began });
  assert.deepEqual(gone, { rows: 3, amount: 2500 });
  assert.equal(count("sub_id IN ('p3','p7','t2')"), 0);
  assert.equal(count("recipient_id = 'C00000002'"), 18 + 4 + 1 + 1, "the gift that moved, the campaign's own row and the other cycle are left alone");
  assert.equal(store.contribReplacedLog().filter((l) => l.what === "giver").at(-1).rows, 3, "what went is written down");
});

test("a reload that would take away most of a file removes nothing", async () => {
  const rows = [];
  for (let i = 0; i < 10; i++) rows.push(giver(`q${i}`, `GROUP NUMBER ${i}`, 250, "2026-02-05", { recipientId: "C00000003", candidateId: "H6TN00003", cycle: "2022" }));
  store.contribUpsertMany(rows);
  await wait(5);
  const began = Date.now();
  await wait(5);
  store.contribUpsertMany(rows.slice(0, 4)); // a download that broke off
  const r = store.contribRemoveReplaced("giver", { cycle: "2022", before: began });
  assert.equal(r.rows, 0);
  assert.equal(r.held, 6);
  assert.equal(count("recipient_id = 'C00000003'"), 10);
});

test("after a reload of the file of people's gifts, only rows that file would still hold are removed", async () => {
  const person = (id, name, over = {}) => own(id, name, 300, "2026-03-03", { entityType: "IND", donorKey: key(name), recipientId: "C00000004", candidateId: "H6TN00004", ...over });
  const rows = [person("i1", "FOX, PAT"), person("i2", "ORR, LEE"), person("i3", "STONE, CARLA"), person("i4", "ASH, KIM"), person("i5", "RIVERS, DANA"), person("i6", "FOX, PAT", { amount: 50 }),
    person("i7", "ORR, LEE", { recipientId: "C00000099", state: "GA", candidateId: "H6GA00001" }), // out of state, to a committee outside the file's scope
    own("i8", "STONE, CARLA", 300, "2026-03-03", { entityType: "IND", donorKey: key("STONE CARLA"), recipientId: "C00000004" })]; // read from the FEC row by row: no candidate on it
  store.contribUpsertMany(rows);
  await wait(5);
  const began = Date.now();
  await wait(5);
  store.contribUpsertMany(rows.filter((r) => !["i2", "i7", "i8"].includes(r.subId)));
  assert.deepEqual(store.contribRemoveReplaced("people", { cycle: "2026", before: began, committees: ["C00000004"], state: "TN" }), { rows: 1, amount: 300 });
  assert.equal(count("sub_id = 'i2'"), 0);
  assert.equal(count("sub_id IN ('i7','i8')"), 2);
});

// ---- a pull of every line of a committee's own receipts ----
// a stand-in for the FEC: the committee's lines, largest first or newest first, 100 to a page
const fec = { lines: [], calls: 0 };
const line = (id, name, amount, date, type = "PAC") => ({ sub_id: id, contributor_name: name, contributor_state: "TN", contributor_city: "KNOXVILLE", contributor_zip: "37902", entity_type: type,
  committee_id: "C00000005", committee: { name: "FOX FOR CONGRESS" }, two_year_transaction_period: 2026, contribution_receipt_date: date, contribution_receipt_amount: amount });
async function fecFetch(pathname, params) {
  assert.equal(pathname, "schedules/schedule_a/");
  fec.calls++;
  const sorted = [...fec.lines].sort(params.sort === "-contribution_receipt_date" ? (a, b) => b.contribution_receipt_date.localeCompare(a.contribution_receipt_date) || a.sub_id.localeCompare(b.sub_id) : (a, b) => b.contribution_receipt_amount - a.contribution_receipt_amount || a.sub_id.localeCompare(b.sub_id));
  const from = Number(params.last_index || 0), page = sorted.slice(from, from + 100);
  return { results: page, pagination: { count: sorted.length, last_indexes: page.length ? { last_index: String(from + page.length) } : null } };
}
let writes = true; // a pull whose rows could not be written
const ingestScheduleA = (results) => { if (!writes) return; store.contribUpsertMany((results || []).map((r) => ({ source: "fec", subId: String(r.sub_id), kind: "contribution", donorKey: key(r.contributor_name), donorName: r.contributor_name,
  city: r.contributor_city ?? "", state: r.contributor_state, zip: r.contributor_zip, entityType: r.entity_type, recipientId: r.committee_id, recipientName: r.committee?.name, cycle: r.two_year_transaction_period, date: r.contribution_receipt_date, amount: r.contribution_receipt_amount }))); };
const routes = {}, app = new Proxy({}, { get: (_t, m) => (p, ...h) => { routes[`${m} ${p}`] = h[h.length - 1]; } });
registerCandidate(app, { fecFetch, ingestScheduleA, wantsRefresh: () => false, TTL: {}, normalizeDonorKey: key, normDate: (s) => s });
const call = async (r, body = {}) => { let out; const res = { status: () => res, json: (x) => { out = x; return res; } }; await routes[r]({ query: {}, body, params: {} }, res); return out; };
async function pullAll(body) {
  const started = await call("post /api/tn/candidate/pull", { committees: ["C00000005"], cycles: ["2026"], ...body });
  assert.ok(started.started, JSON.stringify(started));
  for (let i = 0; i < 200; i++) { const s = await call("get /api/tn/candidate/pull"); if (!s.running) return s.items[0]; await wait(25); }
  throw new Error("the pull did not finish");
}
const mine = () => count(`recipient_id = 'C00000005' AND NOT ${giverRow()}`);

test("a pull of every line removes the committee's own rows it did not bring, and nothing else", async () => {
  fec.lines = Array.from({ length: 130 }, (_x, i) => line(`n${String(i).padStart(3, "0")}`, `GIVER NUMBER ${i}`, 2000 - i, `2026-0${1 + (i % 9)}-15`, i % 3 ? "IND" : "PAC"));
  // already on file: three lines of a report that has since been sent in again, and two rows from givers' reports
  store.contribUpsertMany([own("old1", "GIVER NUMBER 1", 1999, "2026-02-15", { recipientId: "C00000005" }), own("old2", "GIVER NUMBER 2", 1998, "2026-03-15", { recipientId: "C00000005", entityType: "IND" }),
    own("old3", "GIVER NUMBER 3", 1997, "2026-04-15", { recipientId: "C00000005", memo: true }), giver("gv1", "GIVER NUMBER 0", 2000, "2026-01-10", { recipientId: "C00000005" }), giver("gv2", "SOMEONE ELSE PAC", 700, "2026-01-11", { recipientId: "C00000005" })]);
  await wait(5);
  const first = await pullAll({});
  assert.equal(first.complete, true);
  assert.equal(first.removed, 3, "the three lines of the replaced report");
  assert.equal(mine(), 130);
  assert.equal(count(`recipient_id = 'C00000005' AND ${giverRow()}`), 2, "rows from the givers' reports are not this pull's to remove");

  // the campaign sends a report in again: five lines come back under new ids
  fec.lines = [...fec.lines.slice(5), ...Array.from({ length: 5 }, (_x, i) => line(`r${i}`, `GIVER NUMBER ${i}`, 2000 - i, "2026-01-15", i % 3 ? "IND" : "PAC"))];
  // the same day, nothing is read again unless it is asked for by name
  assert.equal((await pullAll({})).skipped, true);
  assert.equal(mine(), 130);
  const again = await pullAll({ restart: true });
  assert.equal(again.removed, 5);
  assert.equal(mine(), 130);
  assert.equal(count("sub_id IN ('n000','n001','n002','n003','n004')"), 0);
});

test("a pull finds by itself that the FEC lists fewer lines than are on file, and reads them all again", async () => {
  // two days on: another report sent in again, and the last full read was over a week ago
  fec.lines = [...fec.lines.filter((l) => !/^r[01]$/.test(l.sub_id)), line("s0", "GIVER NUMBER 0", 2000, "2026-09-20"), line("s1", "GIVER NUMBER 1", 1999, "2026-09-21", "IND")];
  const st = store.probeGet("fec:pullall:C00000005:2026");
  store.probeSet("fec:pullall:C00000005:2026", st.signature, { ...st.payload, at: Date.now() - 2 * 86_400_000, fullAt: Date.now() - 8 * 86_400_000 });
  const item = await pullAll({});
  assert.equal(item.removed, 2, "r0 and r1, which the FEC no longer lists");
  assert.equal(mine(), 130);
});

test("a pull whose rows could not be written removes nothing", async () => {
  fec.lines = fec.lines.slice(0, 120); // ten lines fewer at the FEC
  writes = false;
  const item = await pullAll({ restart: true });
  writes = true;
  assert.equal(item.complete, true);
  assert.equal(item.removed, undefined);
  assert.equal(mine(), 130);
});
