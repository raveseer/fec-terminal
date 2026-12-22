import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createBrief, registerBrief, lastSlot, sameName, WEEKDAYS } from "../server/brief.js";

const DAY = 86_400_000, HOUR = 3_600_000;
// a Tuesday morning; the brief's day is Monday 7:00 Eastern (12:00 UTC in winter)
const TUE = Date.parse("2026-12-22T15:00:00Z"), MON7 = Date.parse("2026-12-28T12:00:00Z");
function make({ at = TUE, mail = { ready: true, to: ["x@example.org"], missing: [] }, follow = {}, fail = null } = {}) {
  const db = new DatabaseSync(":memory:"), set = new Map(), sent = [], alerts = [], routes = {};
  db.exec(`
    CREATE TABLE alert_feed (id INTEGER PRIMARY KEY, at INTEGER, kind TEXT, subject TEXT, detail TEXT, amount REAL, ref TEXT);
    CREATE TABLE local_filer (filer_id TEXT PRIMARY KEY, sub TEXT, county TEXT, display TEXT, office TEXT);
    CREATE TABLE local_doc (doc_id TEXT PRIMARY KEY, filer_id TEXT, sub TEXT, name TEXT, kind TEXT, submitted TEXT, totals TEXT, extract_status TEXT, first_seen INTEGER);
    CREATE TABLE local_item (id INTEGER PRIMARY KEY, doc_id TEXT, kind TEXT, amount REAL, review TEXT);
    CREATE TABLE tn_delinquent (kind TEXT, year TEXT, report TEXT, name TEXT, first_seen INTEGER);
    CREATE TABLE tn_minutes (url TEXT PRIMARY KEY, meeting TEXT, fetched_at INTEGER);
    CREATE TABLE tn_penalty (id INTEGER PRIMARY KEY, url TEXT, name TEXT, meeting TEXT, kind TEXT, amount REAL, cases TEXT);
    INSERT INTO local_filer VALUES ('F1', 'picketttn', 'Pickett', 'Dana Rivers', 'County Commission'), ('F2', 'madeuptn', 'Madeup', 'Pat Fox', 'Sheriff'), ('F3', 'madeuptn', 'Madeup', 'Kim Ash', 'Mayor'), ('F4', 'othertn', 'Other', 'Lou Park', 'Sheriff');`);
  let t = at;
  const week = (d) => at - d * DAY;
  db.prepare("INSERT INTO alert_feed (at, kind, subject, detail) VALUES (?, 'filing', 'Lee Orr', 'New report through 2026-12-01: raised $5,000 more'), (?, 'system', 'Backup', 'ok'), (?, 'filing', 'Old News', 'last month'), (?, 'tn', 'Made Up PAC', 'New Tennessee PAC registration')").run(week(2), week(1), week(30), week(1));
  const doc = db.prepare("INSERT INTO local_doc VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
  doc.run("D1", "F1", "picketttn", "Pre-General", "cfd", "2026-12-18", JSON.stringify({ receipts: 1200, disbursements: 300 }), "done", week(3)); // home county
  doc.run("D2", "F2", "madeuptn", "Year End", "cfd", "2026-12-19", null, "none", week(2)); // followed race: Madeup sheriff
  doc.run("D3", "F3", "madeuptn", "Year End", "cfd", "2026-12-19", null, "none", week(2)); // the mayor is not followed
  doc.run("D4", "F4", "othertn", "Year End", "cfd", "2026-12-19", null, "none", week(2)); // another county
  doc.run("D5", "F1", "picketttn", "Interim", "interim", "2026-12-20", null, "done", week(1));
  doc.run("LATE-1", null, "state-late", "RIVERS, DANA Q", "interim", "2026-12-20", null, "done", week(1));
  doc.run("LATE-2", null, "state-late", "SOMEONE ELSE", "interim", "2026-12-20", null, "done", week(1));
  doc.run("D0", "F1", "picketttn", "Old", "cfd", "2026-10-01", null, "done", week(40));
  db.exec("INSERT INTO local_item (doc_id, kind, amount, review) VALUES ('D5', 'contribution', 2500, 'ok'), ('D5', 'loan', 1000, 'pending'), ('D5', 'contribution', 99, 'rejected')");
  db.prepare("INSERT INTO tn_delinquent VALUES ('candidate', '2026', 'Pre-General', 'Rivers, Dana', ?), ('pac', '2026', 'Pre-General', 'Made Up PAC', ?)").run(week(2), week(2));
  db.prepare("INSERT INTO tn_minutes VALUES ('m1', '2026-12-10', ?)").run(week(2));
  db.exec("INSERT INTO tn_penalty (url, name, meeting, kind, amount, cases) VALUES ('m1', 'Dana Rivers', '2026-12-10', 'assessed', 500, '26-12'), ('m1', 'Carla Stone', '2026-12-10', 'assessed', 250, '26-13')");
  const following = () => ({ federal: [], state: [{ tnId: "9", name: "RIVERS, DANA" }], donors: [], localFilers: [], localRaces: [{ sub: "madeuptn", office: "SHERIFF", county: "Madeup" }], homeSubs: ["picketttn"], homeCounties: ["Pickett"], bills: [{ id: 300 }], ...follow });
  const bills = { movesSince: () => [{ id: 300, number: "HB0005", title: "Requires a yearly count of bridges.", date: "2026-12-17", action: "Placed on cal. Transportation Committee" }], newBillsSince: () => 12 };
  const deps = { db, settingGet: (k) => set.get(k) ?? null, settingSet: (k, v) => { set.set(k, v); return true; }, following, bills, mailConfig: () => mail, sendMail: async (cfg, m) => { if (fail) throw new Error(fail); sent.push(m); }, alertAdd: (a) => alerts.push(...a), appUrl: () => "http://app.test", now: () => t, background: false };
  const app = { get: (p, f) => { routes[`get ${p}`] = f; }, post: (p, f) => { routes[`post ${p}`] = f; } };
  const brief = registerBrief(app, deps);
  const call = async (r, body = {}) => { let code = 200, out; const res = { status: (c) => { code = c; return res; }, json: (x) => { out = x; return res; } }; await routes[r]({ body }, res); return { code, ...out }; };
  return { brief, sent, alerts, set, call, go: (to) => { t = to; }, deps };
}

test("the day and hour of the brief, in the app's own time zone", () => {
  assert.equal(lastSlot(TUE, 1, 7), Date.parse("2026-12-21T12:00:00Z"), "the Monday before, 7:00 Eastern");
  assert.equal(lastSlot(MON7, 1, 7), MON7, "the hour itself counts");
  assert.equal(lastSlot(MON7 - 1, 1, 7), Date.parse("2026-12-21T12:00:00Z"));
  assert.equal(lastSlot(Date.parse("2026-07-07T15:00:00Z"), 1, 7), Date.parse("2026-07-06T11:00:00Z"), "in summer the same hour is an hour earlier in UTC");
  assert.equal(WEEKDAYS[1], "Monday");
  assert.ok(sameName("RIVERS, DANA", "Dana Q. Rivers for Senate") && sameName("Dana Rivers", "RIVERS, DANA Q") && !sameName("Dana Rivers", "Dana Marsh") && !sameName("Rivers", "Dana Rivers"));
});

test("what the brief says: only the week, and only what is followed", () => {
  const { brief } = make();
  const b = brief.compose(), by = Object.fromEntries(b.sections.map((s) => [s.id, s]));
  assert.deepEqual(by.money.lines, ["Lee Orr: New report through 2026-12-01: raised $5,000 more", "Pat Fox (Sheriff, Madeup County): Year End filed 2026-12-19, not read yet", "Dana Rivers (County Commission, Pickett County): Pre-General filed 2026-12-18, receipts $1,200, spent $300"], "the bell's week, the followed race and the home county; not the mayor, another county, last month or the app's own notices");
  assert.equal(by.money.extra, "1 notice of candidates and PACs newly registered with the state is under the bell.");
  assert.deepEqual(by.late.lines, ["Dana Rivers, County Commission (Pickett County): late report filed 2026-12-20, $3,500 in 3 late gifts or loans", "RIVERS, DANA Q (state late report): late report filed 2026-12-20, not read yet", "Rivers, Dana: on the Registry’s list of candidates that have not filed the Pre-General (2026)"]);
  assert.deepEqual([by.penalties.lines, by.penalties.extra], [["Dana Rivers: assessed, $500 at the Registry’s 2026-12-10 meeting (case 26-12)"], "1 other matter was in the minutes read this week."]);
  assert.deepEqual([by.bills.lines, by.bills.extra], [["HB0005 (Requires a yearly count of bridges.):", "    2026-12-17  Placed on cal. Transportation Committee"], "12 bills were filed or moved in the session this week."]);
  assert.equal(b.count, 8);
  assert.match(b.subject, /^Records Terminal weekly brief: 8 items \(/);
  assert.match(b.text, /NEW MONEY\n- Lee Orr: New report/);
  assert.match(b.text, /Preview or switch off: http:\/\/app\.test\/#\/tennessee\/brief/);
  assert.match(b.follows, /You follow 1 candidate or committee, 1 county race, 2 counties \(Pickett, Madeup\), 1 bill\./);
  assert.ok(!/x@example\.org/.test(b.text), "the address is not in the text");
});

test("a quiet week and an empty follow list are said plainly", () => {
  const { brief } = make({ at: TUE + 400 * DAY, follow: { state: [], localRaces: [], homeSubs: [], homeCounties: [], bills: [] } });
  brief.deps = null;
  const b = createBrief({ ...make().deps, following: () => ({}), bills: { movesSince: () => [], newBillsSince: () => 0 }, now: () => TUE + 400 * DAY }).compose();
  assert.deepEqual([b.count, b.empty, /nothing new/.test(b.subject)], [0, true, true]);
  assert.match(b.text, /You follow no one yet/);
  assert.match(b.text, /- No new filing or gift for anyone you follow\./);
  assert.match(b.text, /- You follow no bill yet\./);
});

test("sent once a week at its hour, not for a week that passed before it was set up, and never when off", async () => {
  const m = make();
  assert.equal(await m.brief.tick(), false, "Monday 7:00 had already passed when the brief was set up on Tuesday");
  assert.deepEqual([m.sent.length, m.brief.status().nextAt, m.brief.status().day, m.brief.status().hour], [0, MON7, "Monday", 7]);
  m.go(MON7 - HOUR); assert.equal(await m.brief.tick(), false);
  m.go(MON7 + 5 * 60_000); assert.equal(await m.brief.tick(), true);
  assert.equal(m.sent.length, 1);
  assert.match(m.sent[0].subject, /^Records Terminal weekly brief/);
  m.go(MON7 + HOUR); assert.equal(await m.brief.tick(), false, "once for the week");
  m.go(MON7 + 7 * DAY + 60_000); assert.equal(await m.brief.tick(), true);
  assert.equal(m.sent.length, 2);
  assert.ok(m.brief.compose().from > MON7, "the next brief starts where the last one ended");

  await m.call("post /api/brief", { on: false });
  m.go(MON7 + 14 * DAY + 60_000); assert.equal(await m.brief.tick(), false, "switched off");
  assert.deepEqual([m.sent.length, m.brief.status().on, m.brief.status().nextAt], [2, false, null]);
  m.go(MON7 + 15 * DAY); await m.call("post /api/brief", { on: true });
  assert.equal(await m.brief.tick(), false, "switched back on a day late: that week is not made up for");
  m.go(MON7 + 21 * DAY + 60_000); assert.equal(await m.brief.tick(), true);
  assert.equal(m.sent.length, 3);
});

test("no mail set up, a refused message, the day and hour, and a send by hand", async () => {
  const off = make({ mail: { ready: false, missing: ["SMTP_USER"], to: [] } });
  off.go(MON7 + 60_000);
  assert.equal(await off.brief.tick(), false);
  assert.equal((await off.call("post /api/brief/send")).code, 502);
  assert.deepEqual([off.brief.status().ready, off.brief.status().nextAt], [false, null]);

  const bad = make({ fail: "the mail server rejected the sign-in" });
  bad.go(MON7 + 60_000);
  assert.equal(await bad.brief.tick(), false);
  assert.deepEqual(bad.alerts.map((a) => [a.kind, a.subject, a.detail]), [["system", "The weekly brief could not be sent", "the mail server rejected the sign-in"]]);
  bad.go(MON7 + 30 * 60_000); assert.equal(await bad.brief.tick(), false);
  assert.equal(bad.alerts.length, 1, "not tried again for two hours");

  const m = make();
  assert.equal((await m.call("post /api/brief", { weekday: 5, hour: 18 })).status.day, "Friday");
  assert.equal(m.brief.status().nextAt, Date.parse("2026-12-25T23:00:00Z"));
  assert.equal((await m.call("post /api/brief", { weekday: 9 })).code, 400);
  const page = await m.call("get /api/brief");
  assert.deepEqual([page.sections.map((s) => s.id), page.status.recipients, page.count], [["money", "late", "penalties", "bills"], 1, 8]);
  const now = await m.call("post /api/brief/send");
  assert.deepEqual([now.sent, m.sent.length, now.status.sentAt], [true, 1, TUE]);
});
